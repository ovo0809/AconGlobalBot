import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Bootstrap, ReportRecord } from '../lib/domain';

const root=mkdtempSync(join(tmpdir(),'aeconn-review-flow-'));
Object.assign(process.env,{
  DATABASE_PATH:join(root,'review.sqlite'),DEMO_PASSWORD:'AeconnDemo!2026',LLM_PROVIDER:'mock',VOICE_PROVIDER:'mock',RECORDING_PROVIDER:'mock',
  MAIL_MODE:'dry_run',REVIEW_MAIL_MODE:'resend',REVIEW_APP_ORIGIN:'https://review.example.org',MAIL_RESEND_API_KEY:'test-only',
  MAIL_FROM:'reports@aeconn.example',CHARLES_REVIEW_EMAIL:'reviewer@fixture.localhost',KNOWLEDGE_REMOTE:'off',GOOGLE_DRIVE_ENABLED:'off',
});
delete process.env.OPENAI_API_KEY;delete process.env.GEMINI_API_KEY;

const servicePromise=import('../lib/service');
const deliveryPromise=import('../lib/review-delivery');
const origin='http://localhost';
const json=<T>(response:Response)=>response.json() as Promise<T>;

async function safeAction(request:Request){const service=await servicePromise;try{return await service.action(request)}catch(error){return service.errorResponse(error)}}
async function safeBootstrap(request:Request){const service=await servicePromise;try{return service.bootstrap(request)}catch(error){return service.errorResponse(error)}}
async function safeReport(request:Request){const service=await servicePromise;try{return service.reportDownload(request)}catch(error){return service.errorResponse(error)}}
class Session{
  cookie='';csrf='';
  async bootstrap(caseId?:string){const response=await safeBootstrap(new Request(origin+'/api/bootstrap'+(caseId?'?caseId='+encodeURIComponent(caseId):''),{headers:this.cookie?{cookie:this.cookie}:undefined}));this.capture(response);const data=await json<Bootstrap|{error:string}>(response);if('csrf'in data)this.csrf=data.csrf;return {response,data}}
  async action(input:Record<string,unknown>){const response=await safeAction(new Request(origin+'/api/action',{method:'POST',headers:{'content-type':'application/json',cookie:this.cookie,'x-csrf-token':this.csrf,origin},body:JSON.stringify(input)}));this.capture(response);return {response,data:await json<Record<string,unknown>>(response)}}
  async login(email:string){await this.bootstrap();const result=await this.action({action:'login',email,password:'AeconnDemo!2026'});assert.equal(result.response.status,200,JSON.stringify(result.data));return (await this.bootstrap()).data as Bootstrap}
  report(caseId:string,version:number){return safeReport(new Request(`${origin}/api/report?caseId=${encodeURIComponent(caseId)}&version=${version}&format=pdf`,{headers:{cookie:this.cookie}}))}
  private capture(response:Response){const value=response.headers.get('set-cookie')?.split(';',1)[0];if(value)this.cookie=value}
}
async function latest(session:Session,caseId:string){const data=(await session.bootstrap(caseId)).data as Bootstrap;const report=data.reports.find(item=>item.version===data.activeCase?.reportVersion);assert.ok(report);return {data,report}}
function submitInput(caseId:string,report:ReportRecord){return {action:'submitReview',caseId,version:report.version,snapshotId:report.snapshotId}}
function jobs(data:Bootstrap,type='review_request'){return data.notifications.filter(item=>item.type===type)}

test('advisor to Charles review flow is version-bound, idempotent, retryable, and attachment-exact',async()=>{
  const advisor=new Session(),admin=new Session(),charles=new Session();
  await advisor.login('advisor1@aeconn.example');await admin.login('admin@aeconn.example');await charles.login('charles@aeconn.example');
  let settings=await admin.action({action:'updateSettings',companyEmail:process.env.CHARLES_REVIEW_EMAIL,companyVerified:true,unreviewedSendPolicy:'pending'});
  assert.equal(settings.response.status,200,JSON.stringify(settings.data));

  const captures:{headers:Headers;body:Record<string,unknown>}[]=[];let responseStatus=200;
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async(input,init)=>{
    assert.equal(String(input),'https://api.resend.com/emails');
    const headers=new Headers(init?.headers),body=JSON.parse(String(init?.body));captures.push({headers,body});
    return new Response(responseStatus===200?JSON.stringify({id:'captured-'+captures.length}):JSON.stringify({message:'rejected'}),{status:responseStatus,headers:{'content-type':'application/json'}});
  };
  try{
    assert.equal((await advisor.action({action:'generateReport',caseId:'case-1'})).response.status,200);
    const first=await latest(advisor,'case-1'),pdfV1=new Uint8Array(await (await advisor.report('case-1',first.report.version)).arrayBuffer());
    const input=submitInput('case-1',first.report);
    assert.equal((await advisor.action(input)).response.status,200);
    assert.equal((await advisor.action(input)).response.status,200);
    let state=(await latest(advisor,'case-1')).data;
    assert.equal(jobs(state).length,1,'双击送审只能登记一份交接');
    assert.equal(jobs(state)[0].status,'pending');
    await (await deliveryPromise).processReviewMail();
    state=(await latest(advisor,'case-1')).data;const delivered=jobs(state)[0];
    assert.equal(delivered.status,'accepted');assert.equal(captures.length,1);
    const sent=captures[0],attachment=(sent.body.attachments as {content:string;filename:string}[])[0];
    assert.equal(sent.headers.get('Idempotency-Key'),'review-'+delivered.id);
    assert.deepEqual(new Uint8Array(Buffer.from(attachment.content,'base64')),pdfV1);
    assert.equal(sent.body.subject,'有一份报告等您批准');
    assert.deepEqual(Object.keys(sent.body).sort(),['attachments','from','html','subject','text','to']);
    assert.match(String(sent.body.text),/^案例编号：case-1\n报告版本：v1\n\n查看并审批：https:\/\/review\.example\.org\//);

    const fromMail=new URL(delivered.reviewUrl!);assert.equal(fromMail.searchParams.get('caseId'),'case-1');assert.equal(fromMail.searchParams.get('review'),delivered.id);
    const decision={action:'review',caseId:'case-1',version:first.report.version,snapshotId:first.report.snapshotId,decision:'approved'};
    assert.equal((await charles.action(decision)).response.status,200);
    const advisorView=(await latest(advisor,'case-1')).data;
    assert.equal(advisorView.activeCase?.status,'reviewed');assert.equal(advisorView.reviews.at(-1)?.reason,'我已核对这份报告，同意批准');

    const changed=await advisor.action({action:'updateFact',caseId:'case-1',key:'care',value:'希望优先居家照护',factStatus:'confirmed',reason:'合成版本变化测试'});
    assert.equal(changed.response.status,200,JSON.stringify(changed.data));
    const second=await latest(advisor,'case-1');assert.ok(second.report.version>first.report.version);
    assert.equal(jobs(second.data).length,1,'新报告未重新提交前不产生新送审单');
    assert.equal((await charles.action(decision)).response.status,409,'旧邮件不能批准新版本');
    const oldPdf=new Uint8Array(await (await charles.report('case-1',first.report.version)).arrayBuffer());assert.deepEqual(oldPdf,pdfV1);
    assert.equal((await advisor.action(submitInput('case-1',second.report))).response.status,200);
    assert.equal(jobs((await latest(advisor,'case-1')).data).length,2,'新版必须单独提交');

    assert.equal((await advisor.action({action:'generateReport',caseId:'case-2'})).response.status,200);
    const returnReport=await latest(advisor,'case-2');assert.equal((await advisor.action(submitInput('case-2',returnReport.report))).response.status,200);
    responseStatus=422;await (await deliveryPromise).processReviewMail();await (await deliveryPromise).processReviewMail();
    let returnState=(await latest(advisor,'case-2')).data;const failed=jobs(returnState)[0];assert.equal(failed.status,'failed');
    responseStatus=200;assert.equal((await advisor.action({action:'retryReviewMail',caseId:'case-2',version:returnReport.report.version,snapshotId:returnReport.report.snapshotId})).response.status,200);
    await (await deliveryPromise).processReviewMail();returnState=(await latest(advisor,'case-2')).data;assert.equal(jobs(returnState)[0].status,'accepted');
    const missing=await charles.action({action:'review',caseId:'case-2',version:returnReport.report.version,snapshotId:returnReport.report.snapshotId,decision:'returned',reason:''});assert.equal(missing.response.status,400);
    const returned=await charles.action({action:'review',caseId:'case-2',version:returnReport.report.version,snapshotId:returnReport.report.snapshotId,decision:'returned',reason:'请补充护理预算的周期'});assert.equal(returned.response.status,200);
    const returnedView=(await latest(advisor,'case-2')).data;assert.equal(returnedView.activeCase?.status,'returned');assert.equal(returnedView.reviews.at(-1)?.reason,'请补充护理预算的周期');

    settings=await admin.action({action:'updateSettings',companyEmail:process.env.CHARLES_REVIEW_EMAIL,companyVerified:false,unreviewedSendPolicy:'pending'});assert.equal(settings.response.status,200);
    assert.equal((await advisor.action({action:'generateReport',caseId:'case-3'})).response.status,200);const unverified=await latest(advisor,'case-3');
    const before=captures.length;assert.equal((await advisor.action(submitInput('case-3',unverified.report))).response.status,200);await (await deliveryPromise).processReviewMail();
    const unverifiedState=(await latest(advisor,'case-3')).data;assert.equal(jobs(unverifiedState)[0].status,'failed');assert.equal(captures.length,before,'未核验地址不得调用邮件服务');
  }finally{globalThis.fetch=originalFetch}
});
