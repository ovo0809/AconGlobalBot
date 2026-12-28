import { createHash } from 'node:crypto';
import { db, docs, id, now, pack, transaction, unpack, audit } from './db';
import type { Case, NotificationJob, User, Settings, ReportContent } from './domain';
import { ResendReviewMailProvider, buildReviewMail, type ReviewMailSnapshot } from './mail';

const hash=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
export function reviewCopy(record:Case){
  const row=db().prepare('SELECT doc,pdf,snapshot_id FROM reports WHERE case_id=? AND version=?').get(record.id,record.reportVersion);
  if(!row||!(row.pdf instanceof Uint8Array)||row.pdf.length<500||Buffer.from(row.pdf).subarray(0,5).toString()!=='%PDF-')return;
  const content=unpack<ReportContent>(row.doc);
  if(content.snapshotId!==row.snapshot_id||content.version!==record.reportVersion||content.caseId!==record.id)return;
  return {snapshotId:content.snapshotId,pdf:row.pdf,pdfHash:hash(row.pdf),contentHash:hash(String(row.doc))};
}
type Copy=NonNullable<ReturnType<typeof reviewCopy>>;
export function matchesCopy(job:NotificationJob,copy:Copy){
  return job.snapshotId===copy.snapshotId&&job.contentHash===copy.contentHash&&job.pdfHash===copy.pdfHash;
}
export function reviewRequest(record:Case){
  return docs<NotificationJob>("SELECT doc FROM notification_jobs WHERE case_id=? AND report_version=? AND notification_type='review_request'",record.id,record.reportVersion)[0];
}
export function assignedCharles(owner:User){
  const charles=docs<User>("SELECT doc FROM users WHERE id='charles' AND org_id=?",owner.orgId)[0];
  return charles?.role==='reviewer'&&charles.id==='charles'&&charles.orgId===owner.orgId&&charles.accessScope!=='public_tester'?charles:undefined;
}
function destination(owner:User){
  const org=db().prepare('SELECT settings FROM organizations WHERE id=?').get(owner.orgId);
  const settings=unpack<Settings>(org!.settings);
  const email=settings.companyEmail.trim().toLowerCase();
  return settings.companyVerified&&email&&email===process.env.CHARLES_REVIEW_EMAIL?.trim().toLowerCase()?email:'';
}
function prepare(job:NotificationJob,owner:User,copy:Copy){
  const live=process.env.REVIEW_MAIL_MODE==='resend';
  const target=destination(owner);
  job.error=null;
  job.status=live?'pending':'dry_run';
  if(!job.recipient&&target)job.recipient=target;
  try{
    const origin=live?process.env.REVIEW_APP_ORIGIN||'':'http://127.0.0.1:3000';
    const base=new URL(origin);
    if(base.origin!==origin.replace(/\/$/,'')||live&&base.protocol!=='https:')throw Error();
    job.reviewUrl=base.origin+'/?'+new URLSearchParams({caseId:job.caseId,review:job.id});
    if(live&&(!target||target!==job.recipient))throw Error();
    const message:ReviewMailSnapshot={recipient:target,recipientVerified:!!target,
      caseNumber:job.caseId,reportVersion:job.reportVersion,snapshotId:copy.snapshotId,pdf:copy.pdf,
      idempotencyKey:'review-'+job.id,reviewUrl:job.reviewUrl};
    job.body=buildReviewMail(message).text;
    return message;
  }catch{job.status='failed';job.error='请核对 Charles 审批邮箱和系统地址。';}
}
function update(job:NotificationJob){
  db().prepare('UPDATE notification_jobs SET doc=?, recipient=? WHERE id=?').run(pack(job),job.recipient,job.id);
}
// Called inside the same transaction that assigns the pending case. No network here.
export function enqueueReview(record:Case,owner:User,copy:Copy,retry?:NotificationJob){
  const version=record.reportVersion;
  if(retry){
    prepare(retry,owner,copy);
    update(retry);
    audit(owner.id,record.id,'review.mail_retry',{version});
    return;
  }
  const submittedAt=now(),approvalId=id();
  db().prepare('INSERT INTO approvals VALUES(?,?,?,?,?,?,?)').run(approvalId,record.id,version,copy.snapshotId,'review_request:charles',owner.id,submittedAt);
  const job:NotificationJob={id:id(),caseId:record.id,reportVersion:version,type:'review_request',approvalId,
    submittedAt,recipient:'',body:'',attachmentUrl:'/api/report?caseId='+encodeURIComponent(record.id)+'&version='+version+'&format=pdf',
    status:'pending',attempts:0,error:null,snapshotId:copy.snapshotId,pdfHash:copy.pdfHash,contentHash:copy.contentHash};
  prepare(job,owner,copy);
  db().prepare('INSERT INTO notification_jobs VALUES(?,?,?,?,?,?,?)').run(job.id,record.id,version,job.recipient,job.type!,approvalId,pack(job));
}

// A crash after the claim leaves "unknown". Never replay an uncertain delivery.
export async function processReviewMail(){
  const pending=db().prepare("SELECT id FROM notification_jobs WHERE notification_type='review_request' AND json_extract(doc,'$.status')='pending' ORDER BY rowid LIMIT 1").get();
  if(!pending)return;
  const claim=transaction(()=>{
    const job=docs<NotificationJob>("SELECT doc FROM notification_jobs WHERE id=? AND notification_type='review_request'",String(pending.id))[0];
    if(!job||job.status!=='pending')return;
    const record=docs<Case>('SELECT doc FROM cases WHERE id=?',job.caseId)[0];
    const owner=record&&docs<User>('SELECT doc FROM users WHERE id=?',record.ownerAgentId)[0];
    const copy=record&&reviewCopy(record);
    if(!owner||owner.accessScope==='public_tester'||!assignedCharles(owner)||record.deletedAt||record.assignedReviewerId!=='charles'||
       record.status!=='pending_review'||record.reportVersion!==job.reportVersion||!copy||!matchesCopy(job,copy)){
      job.status='cancelled';update(job);return;
    }
    const priorUrl=job.reviewUrl;
    const snapshot=prepare(job,owner,copy);
    if(!snapshot||process.env.REVIEW_MAIL_MODE!=='resend'||priorUrl!==job.reviewUrl){
      job.status='failed';job.error='请核对审批邮件配置。';update(job);return;
    }
    job.status='unknown';job.attempts++;update(job);
    return {job,snapshot};
  });
  if(!claim)return;
  const {job,snapshot}=claim;
  try{
    const provider=new ResendReviewMailProvider({apiKey:process.env.MAIL_RESEND_API_KEY||'',from:process.env.MAIL_FROM||''});
    const result=await provider.send(snapshot);
    job.status=result.status;
    job.error=result.status==='failed'?'邮件服务未接受本次投递。':result.status==='unknown'?'投递状态待核实，请勿重复发送。':null;
  }catch{job.status='failed';job.error='请核对审批邮件服务与发件地址。';}
  update(job);
}
