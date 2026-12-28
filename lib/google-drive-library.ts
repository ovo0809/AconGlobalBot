import { createHash, randomUUID } from 'node:crypto';
import { audit, db, docs, now, pack, transaction, unpack } from './db';
import type { Case, User } from './domain';
import type { DriveDocument, DriveKnowledgeDocument, DriveSnapshot } from './google-drive-types';
import { driveAccessToken } from './google-drive-auth';
import { GoogleDriveClient, type DriveFile, type GoogleDriveContentReader } from './google-drive-client';
import { selectKnowledgeSources } from './knowledge';

export class DriveLibraryError extends Error {constructor(public status:number,message:string){super(message);}}
export interface DriveReadOptions {client?:GoogleDriveContentReader;accessToken?:string;onNotice?:(message:string)=>void;query?:string}
const MAX_TEXT=64_000,MAX_DOCUMENTS=60;
const TEXT_TYPES=new Set(['text/plain','text/markdown','text/csv','application/vnd.google-apps.document','application/vnd.google-apps.presentation']);
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function ensureTables(){
  db().exec(`CREATE TABLE IF NOT EXISTS drive_documents (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE, doc TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS drive_versions (document_id TEXT NOT NULL REFERENCES drive_documents(id) ON DELETE CASCADE, revision TEXT NOT NULL, doc TEXT NOT NULL, PRIMARY KEY(document_id,revision));`);
}
function requireThat(value:unknown,status:number,message:string):asserts value{if(!value)throw new DriveLibraryError(status,message);}
function reviewer(user:User){
  const fresh=docs<User>('SELECT doc FROM users WHERE id=?',user.id)[0];
  requireThat(user.role==='reviewer'&&user.accessScope!=='public_tester'&&fresh&&fresh.role==='reviewer'&&fresh.accessScope!=='public_tester'&&fresh.orgId===user.orgId,403,'仅复核账号可管理本组织 Drive 资料。');return fresh;
}
function caseIdentity(caseId:string){
  const row=db().prepare('SELECT c.doc,u.doc owner,c.reviewer_id FROM cases c JOIN users u ON u.id=c.owner_id WHERE c.id=?').get(caseId);
  if(!row)return null;
  return {record:unpack<Case>(row.doc),owner:unpack<User>(row.owner),reviewerId:row.reviewer_id};
}
function assignedCase(user:User,caseId:string){
  const identity=caseIdentity(caseId);requireThat(identity&&!identity.record.deletedAt,404,'案例不存在。');
  requireThat(identity.reviewerId===user.id&&identity.owner.orgId===user.orgId&&identity.owner.accessScope!=='public_tester',403,'案例未分配给当前复核账号。');return identity;
}
function read(id:string){return db().prepare('SELECT org_id,doc FROM drive_documents WHERE id=?').get(id);}
function documentFor(user:User,id:string){
  reviewer(user);const row=read(id);requireThat(row&&row.org_id===user.orgId,404,'Drive 资料不存在。');
  const document=unpack<DriveDocument>(row.doc);assignedCase(user,document.caseId);return document;
}
function save(document:DriveDocument){db().prepare('UPDATE drive_documents SET doc=? WHERE id=?').run(pack(document),document.id);}
function event(document:DriveDocument,actorId:string,action:string,note:string){document.events.push({at:now(),actorId,action,note});}
function text(value:string){
  requireThat(typeof value==='string'&&value.trim(),400,'资料正文不能为空。');
  requireThat(Buffer.byteLength(value,'utf8')<=MAX_TEXT,413,'Drive 资料正文超过 64 KB，请拆分后导入。');
  requireThat(!/-----BEGIN .*PRIVATE KEY-----|\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}|\bgh[pousr]_[A-Za-z0-9]{20,}/.test(value),400,'资料正文疑似包含密钥，不能作为参考资料。');return value;
}
function sameFile(a:DriveFile,b:DriveFile){return a.id===b.id&&a.version===b.version&&a.modifiedTime===b.modifiedTime&&a.mimeType===b.mimeType&&a.size===b.size&&a.trashed===b.trashed&&a.canDownload===b.canDownload;}

export function listDriveDocuments(user:User):DriveDocument[]{
  ensureTables();reviewer(user);
  return docs<DriveDocument>('SELECT doc FROM drive_documents WHERE org_id=? ORDER BY rowid DESC',user.orgId).filter(document=>{
    const identity=caseIdentity(document.caseId);
    return document.state!=='deleted'&&identity&&!identity.record.deletedAt&&identity.reviewerId===user.id&&identity.owner.orgId===user.orgId&&identity.owner.accessScope!=='public_tester';
  }).slice(0,MAX_DOCUMENTS);
}
export function getDriveDocument(user:User,id:string,revision?:string):DriveDocument|DriveSnapshot{
  ensureTables();const document=documentFor(user,id);
  // Immutable approved versions remain auditable after withdrawing/deleting the active entry.
  if(revision){const row=db().prepare('SELECT doc FROM drive_versions WHERE document_id=? AND revision=?').get(id,revision);requireThat(row,404,'Drive 资料版本不存在。');return unpack<DriveSnapshot>(row.doc);}
  requireThat(document.state!=='deleted',404,'Drive 资料不存在。');return document;
}
export async function importDriveDocument(user:User,caseId:string,fileId:string,sourceNote='',options:DriveReadOptions={}):Promise<DriveDocument>{
  ensureTables();reviewer(user);assignedCase(user,caseId);
  requireThat(/^[A-Za-z0-9_-]{1,200}$/.test(fileId),400,'Drive 文件编号无效。');requireThat(sourceNote.length<=1000,400,'来源说明过长。');
  const token=options.accessToken??await driveAccessToken(user.orgId),client=options.client??new GoogleDriveClient();
  const file=await client.getFile(token,fileId);
  requireThat(file.id===fileId&&!file.trashed&&file.canDownload,403,'Drive 文件当前不可读取。');requireThat(TEXT_TYPES.has(file.mimeType),415,'当前仅支持 Google 文档、幻灯片、TXT、Markdown 或 CSV。');
  const result=await client.readText(token,file),content=text(result.text),latest=await client.getFile(token,fileId);
  requireThat(result.version===file.version&&sameFile(file,latest),409,'Drive 文件在导入期间发生变化，请重新导入。');
  return transaction(()=>{
    reviewer(user);assignedCase(user,caseId);
    const entries=docs<DriveDocument>('SELECT doc FROM drive_documents WHERE org_id=?',user.orgId);
    const previous=entries.find(document=>document.caseId===caseId&&document.file.id===fileId&&document.state!=='deleted'&&document.state!=='withdrawn');
    if(previous&&sameFile(previous.file,file))return previous;
    requireThat(entries.length<MAX_DOCUMENTS,409,'Drive 历史资料已达 60 份上限，暂不能继续导入。');
    // A changed source gets a new pending entry; old originals/approval snapshots are retained.
    if(previous){previous.state='withdrawn';previous.version++;event(previous,user.id,'source_reimported','原文件已重新导入，新版本需要复核。');save(previous);}
    const document:DriveDocument={id:randomUUID(),caseId,title:file.name.slice(0,120),file,state:'needs_review',version:1,originalText:content,reviewedText:content,sourceNote:sourceNote.trim(),scope:'case',checkedAt:now(),events:[]};
    event(document,user.id,'imported','从 Google Drive 导入纯文本；图片、嵌入媒体与版面不在提取范围。');
    db().prepare('INSERT INTO drive_documents VALUES(?,?,?,?)').run(document.id,user.orgId,caseId,pack(document));audit(user.id,caseId,'drive.document_imported',{documentId:document.id,fileId});return document;
  });
}
/** Store a previously extracted text selection for review only. Client-supplied
 * metadata never authorizes retrieval. Approval verifies the live Drive file. */
export function stageDriveResearch(user:User,caseId:string,input:Record<string,unknown>):DriveDocument {
  ensureTables();
  return transaction(()=>{
    reviewer(user);assignedCase(user,caseId);
    const field=(key:string,max:number)=>{
      const value=input[key];
      requireThat(typeof value==='string'&&value.trim()&&value.length<=max,400,'研究来源信息不完整或过长。');
      return value.trim();
    };
    const file:DriveFile={id:field('id',200),name:field('name',512),mimeType:field('mimeType',128),
      modifiedTime:field('modifiedTime',40),version:field('version',30),size:input.size===null?null:field('size',24),
      webViewLink:null,canDownload:false,trashed:false};
    requireThat(/^[A-Za-z0-9_-]+$/.test(file.id)&&TEXT_TYPES.has(file.mimeType)&&/^\d+$/.test(file.version)
      &&(file.size===null||/^\d+$/.test(file.size))&&Number.isFinite(Date.parse(file.modifiedTime)),400,'研究文件格式或版本无效。');
    const originalText=text(field('originalText',16000)),reviewedText=text(field('reviewedText',16000)),sourceNote=text(field('sourceNote',1000));
    const entries=docs<DriveDocument>('SELECT doc FROM drive_documents WHERE org_id=?',user.orgId);
    const prior=entries.find(d=>d.caseId===caseId&&d.file.id===file.id&&d.state!=='deleted');
    if(prior){
      requireThat(prior.researchExcerpt&&prior.file.version===file.version&&prior.originalText===originalText,409,'已有其他版本，请在资料库核对，未覆盖现有记录。');
      return prior;
    }
    requireThat(entries.length<MAX_DOCUMENTS,409,'Drive 资料数量达到上限。');
    const doc:DriveDocument={id:randomUUID(),caseId,title:file.name.slice(0,120),file,state:'needs_review',version:1,
      originalText,reviewedText,sourceNote,scope:'case',researchExcerpt:true,events:[]};
    event(doc,user.id,'research_staged','已导入研究摘录和待核稿。原件及版本需在人工批准时在线核对。');
    db().prepare('INSERT INTO drive_documents VALUES(?,?,?,?)').run(doc.id,user.orgId,caseId,pack(doc));
    audit(user.id,caseId,'drive.research_staged',{documentId:doc.id,version:file.version});
    return doc;
  });
}

type DriveEdit={action:'save'|'approve'|'withdraw'|'delete';id:string;version:number;reviewedText?:string;note?:string;confirmed?:boolean;allowAcrossCases?:boolean};

// A staged excerpt carries no download grant. Only the current Google response
// supplies that permission, independently of the recorded research version.
function matchesResearchSource(archived:DriveFile,live:DriveFile){
  return live.canDownload&&!live.trashed&&live.name===archived.name&&live.id===archived.id
    &&live.version===archived.version&&live.modifiedTime===archived.modifiedTime
    &&live.mimeType===archived.mimeType&&live.size===archived.size;
}
export async function verifyAndApproveDriveResearch(user:User,input:DriveEdit,options:DriveReadOptions={}):Promise<DriveDocument>{
  ensureTables();
  requireThat(input.action==='approve'&&input.confirmed===true,400,'请先人工确认复核稿与范围。');
  const doc=documentFor(user,input.id);
  if(!doc.researchExcerpt)return editDriveDocument(user,input);
  requireThat(doc.version===input.version&&doc.state!=='deleted',409,'研究摘录已更新，请刷新。');
  const token=options.accessToken??await driveAccessToken(user.orgId);
  const client=options.client??new GoogleDriveClient();
  const file=await client.getFile(token,doc.file.id);
  requireThat(matchesResearchSource(doc.file,file),409,'Drive 原件已变化或失权，未批准。请重新核对原件。');
  const body=await client.readText(token,file);
  const normalize=(s:string)=>s.normalize('NFKC').replace(/\s+/gu,'');
  const raw=normalize(body.text);
  requireThat(body.version===file.version&&doc.originalText.split(/\r?\n/).filter(s=>s.trim()).every(s=>raw.includes(normalize(s))),409,'研究摘录与 Drive 正文不一致，未批准。');
  const latest=await client.getFile(token,file.id);
  requireThat(sameFile(file,latest)&&latest.name===file.name&&latest.canDownload&&!latest.trashed,409,'核对期间 Drive 文件已变化，未批准。');
  return applyDriveEdit(user,input,latest);
}

export function editDriveDocument(user:User,input:DriveEdit):DriveDocument{
  return applyDriveEdit(user,input);
}
function applyDriveEdit(user:User,input:DriveEdit,verifiedFile?:DriveFile):DriveDocument{
  ensureTables();return transaction(()=>{
    const document=documentFor(user,input.id);requireThat(document.state!=='deleted',404,'Drive 资料不存在。');requireThat(document.version===input.version,409,'Drive 资料已更新，请刷新后重试。');
    const note=(input.note??'').trim();requireThat(note.length<=1000,400,'复核说明过长。');
    requireThat(['save','approve','withdraw','delete'].includes(input.action),400,'资料操作无效。');
    if(input.action==='delete'||input.action==='withdraw'){
      requireThat(input.action==='delete'?input.confirmed===true:document.state==='approved',400,'请确认删除，或仅撤回已批准资料。');
      document.state=input.action==='delete'?'deleted':'withdrawn';document.version++;event(document,user.id,input.action,note||'停止后续检索，保留原文、历史快照及记录。');
    }else{
      const content=text(input.reviewedText??document.reviewedText);
      if(input.action==='approve')requireThat(input.confirmed===true,400,'请确认已核对原资料。');
      document.reviewedText=content;document.version++;document.state='needs_review';
      if(input.action==='approve'){
        if(document.researchExcerpt){
          requireThat(verifiedFile&&matchesResearchSource(document.file,verifiedFile),409,'研究摘录必须通过在线原件核验。');
          document.file=verifiedFile;
          document.checkedAt=now();
          event(document,user.id,'research_checked','Drive 原件、版本和摘录已核对。');
        }
        document.scope=input.allowAcrossCases===true?'organization':'case';document.state='approved';
        document.revision=hash({file:document.file,content,scope:document.scope,version:document.version,actorId:user.id});
        event(document,user.id,'approved',note||'复核者已确认原资料与参考范围。');
        const snapshot:DriveSnapshot={...structuredClone(document),state:'approved',revision:document.revision,approvedBy:user.id,approvedAt:now()};
        db().prepare('INSERT INTO drive_versions VALUES(?,?,?)').run(document.id,document.revision,pack(snapshot));
      }else event(document,user.id,'saved',note||'保存复核稿，等待再次批准。');
    }
    save(document);audit(user.id,document.caseId,`drive.document_${input.action}`,{documentId:document.id,version:document.version});return document;
  });
}
function inScope(document:DriveDocument,orgId:string,targetId:string){
  const target=caseIdentity(targetId),source=caseIdentity(document.caseId);
  return target&&source&&!target.record.deletedAt&&!source.record.deletedAt&&target.owner.orgId===orgId&&source.owner.orgId===orgId
    &&target.owner.accessScope!=='public_tester'&&source.owner.accessScope!=='public_tester'&&(document.caseId===targetId||document.scope==='organization');
}
export async function approvedDriveDocuments(caseId:string,options:DriveReadOptions={}):Promise<DriveKnowledgeDocument[]>{
  ensureTables();const identity=caseIdentity(caseId);if(!identity||identity.record.deletedAt||identity.owner.accessScope==='public_tester')return [];
  const orgId=identity.owner.orgId;
  let candidates=docs<DriveDocument>("SELECT doc FROM drive_documents WHERE org_id=? AND json_extract(doc,'$.state')='approved'",orgId).filter(document=>inScope(document,orgId,caseId));
  // Rank saved approved text first. Customer questions stay local; only relevant file IDs go to Google.
  if(options.query!==undefined){
    const selected=selectKnowledgeSources(candidates.flatMap(document=>{
      const row=db().prepare('SELECT doc FROM drive_versions WHERE document_id=? AND revision=?').get(document.id,document.revision!);
      if(!row){options.onNotice?.('Google Drive 批准快照缺失，本次跳过该资料。');return [];}
      const snapshot=unpack<DriveSnapshot>(row.doc);
      return [{title:document.title,path:`drive/${document.id}/${document.title}.txt`,url:'',revision:snapshot.revision,content:snapshot.reviewedText,reviewStatus:'reference_only' as const}];
    }),options.query);
    const ids=new Set(selected.map(source=>source.path.split('/')[1]));candidates=candidates.filter(document=>ids.has(document.id));
  }
  if(!candidates.length)return [];
  let token:string;
  try{token=options.accessToken??await driveAccessToken(orgId);}catch{options.onNotice?.('Google Drive 授权当前不可用，本次未使用 Drive 资料。');return [];}
  const client=options.client??new GoogleDriveClient(),output:DriveKnowledgeDocument[]=[];
  const checked=await Promise.allSettled(candidates.map(initial=>client.getFile(token,initial.file.id)));
  for(let index=0;index<candidates.length;index++){
    const initial=candidates[index],check=checked[index];
    if(check.status==='rejected'){options.onNotice?.('Google Drive 资料校验未完成，本次跳过未核实的资料。');continue;}
    const latest=check.value;
    const row=read(initial.id),document=row?unpack<DriveDocument>(row.doc):null;
    // A concurrent approval/withdrawal/reassignment wins over this in-flight metadata request.
    if(!document||row?.org_id!==orgId||document.state!=='approved'||document.version!==initial.version||document.revision!==initial.revision||!inScope(document,orgId,caseId))continue;
    if(!sameFile(initial.file,latest)||latest.trashed||!latest.canDownload){
      transaction(()=>{document.state='needs_review';document.version++;event(document,'system','drive_changed','原文件变化或不可读取，停止引用；请重新导入并复核。');save(document);});
      options.onNotice?.('Google Drive 原资料已变化或失权，本次停止引用，需重新导入复核。');continue;
    }
    const snapshotRow=db().prepare('SELECT doc FROM drive_versions WHERE document_id=? AND revision=?').get(document.id,document.revision!);
    if(!snapshotRow){options.onNotice?.('Google Drive 批准快照缺失，本次跳过该资料。');continue;}
    const snapshot=unpack<DriveSnapshot>(snapshotRow.doc);
    output.push({title:document.title,path:`drive/${document.id}/${document.title}.txt`,url:`/api/google-drive?id=${document.id}&revision=${snapshot.revision}`,revision:snapshot.revision,
      content:snapshot.reviewedText,reviewStatus:'reference_only'});
  }
  return output;
}
