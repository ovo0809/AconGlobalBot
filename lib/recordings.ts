import { createHash, randomBytes } from 'node:crypto';
import { audit, db, id, now, pack, transaction, unpack } from './db';
import type { Case, Message, User } from './domain';
import { RECORDING_MAX_CHUNK_BYTES, RECORDING_MAX_SECONDS, type RecordingControlResult, type RecordingDetail, type RecordingSegment, type RecordingSpeaker, type RecordingState } from './recording-types';
import { audibleGaps } from './audio-gaps';
import { validateRecordingWav } from './recording-audio';
import { recordingProviderConfig, transcribeRecordingChunk } from './recording-transcription';

type SessionRow={id:string;case_id:string;owner_id:string;auth_id:string;state:string;provider:'mock'|'openai';lease_hash:string|null;consented_at:string;duration_seconds:number;chunk_count:number;transcribed_chunks:number;incomplete:number;error:string|null;expected_chunks:number|null;created_at:string;updated_at:string};
type ChunkRow={session_id:string;chunk_index:number;sha256:string;duration_seconds:number;offset_seconds:number;status:string;audio:Uint8Array|null;error:string|null};
type SegmentRow={id:string;session_id:string;chunk_index:number;start_seconds:number;end_seconds:number;original_text:string;reviewed_text:string;speaker:RecordingSpeaker;actor_id:string|null};
export class RecordingError extends Error {constructor(public status:number,message:string,public code?:string){super(message);}}
const fail:(condition:unknown,status:number,message:string,code?:string)=>asserts condition=(condition,status,message,code)=>{if(!condition)throw new RecordingError(status,message,code);};
const digest=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
const speakers=new Set<RecordingSpeaker>(['customer','advisor','unclear']);

function sessionForCase(caseId:string){return db().prepare('SELECT * FROM recording_sessions WHERE case_id=?').get(caseId) as SessionRow|undefined;}
function setCaseStatus(caseId:string,status:string){const stored=db().prepare('SELECT doc FROM cases WHERE id=?').get(caseId) as {doc:string}|undefined;if(!stored)return;const record=unpack<Case>(stored.doc);record.status=status;record.updatedAt=now();db().prepare('UPDATE cases SET doc=? WHERE id=?').run(pack(record),caseId);}
function ownedSession(caseId:string,user:User,sessionId?:string){const row=sessionForCase(caseId);fail(row,404,'录音会话不存在。');fail(row.owner_id===user.id,403,'您无权访问此录音。');if(sessionId)fail(row.id===sessionId,409,'录音会话已经变化，请刷新后重试。');return row;}
function detail(row:SessionRow|undefined,progressOnly=false):RecordingDetail{
  const config=recordingProviderConfig();
  if(!row)return {session:null,chunks:[],segments:[],provider:config.provider,configured:config.configured};
  // The panel only needs the full transcript for review or a failed job.
  // Default callers still get the complete detail at every stage.
  const summary=progressOnly&&row.state!=='review'&&row.state!=='failed';
  const chunks=summary?[]:(db().prepare('SELECT session_id,chunk_index,duration_seconds,offset_seconds,status,error,audio IS NOT NULL audio_available FROM recording_chunks WHERE session_id=? ORDER BY chunk_index').all(row.id) as (Omit<ChunkRow,'sha256'|'audio'>&{audio_available:number})[]).map(item=>({index:item.chunk_index,durationSeconds:item.duration_seconds,offsetSeconds:item.offset_seconds,status:item.status as 'saved'|'transcribing'|'transcribed'|'failed',audioAvailable:!!item.audio_available}));
  const segments=summary?[]:(db().prepare('SELECT * FROM recording_segments WHERE session_id=? ORDER BY chunk_index,start_seconds,id').all(row.id) as SegmentRow[]).map(item=>({id:item.id,chunkIndex:item.chunk_index,startSeconds:item.start_seconds,endSeconds:item.end_seconds,originalText:item.original_text,text:item.reviewed_text,speaker:item.speaker}));
  return {session:{id:row.id,caseId:row.case_id,state:row.state as RecordingState,provider:row.provider,createdAt:row.created_at,updatedAt:row.updated_at,durationSeconds:row.duration_seconds,chunkCount:row.chunk_count,transcribedChunks:row.transcribed_chunks,incomplete:!!row.incomplete,error:row.error},chunks,segments,provider:config.provider,configured:config.configured};
}
function rotateLease(row:SessionRow){const token=randomBytes(32).toString('hex');db().prepare('UPDATE recording_sessions SET lease_hash=?,updated_at=? WHERE id=?').run(digest(token),now(),row.id);return token;}
function nextIndex(sessionId:string){const row=db().prepare('SELECT COALESCE(MAX(chunk_index),-1)+1 next FROM recording_chunks WHERE session_id=?').get(sessionId) as {next:number};return Number(row.next);}

export function getRecording(caseId:string,user:User,progressOnly=false){const row=sessionForCase(caseId);if(row)fail(row.owner_id===user.id,403,'您无权访问此录音。');return detail(row,progressOnly);}
export function getRecordingAudio(caseId:string,user:User,index:number){fail(Number.isSafeInteger(index)&&index>=0,400,'录音分段编号无效。');const row=ownedSession(caseId,user);const chunk=db().prepare('SELECT audio FROM recording_chunks WHERE session_id=? AND chunk_index=?').get(row.id,index) as {audio:Uint8Array|null}|undefined;fail(chunk?.audio,404,'录音分段不存在或已按隐私规则清除。');return new Uint8Array(chunk.audio);}
async function boundedBody(request:Request,limit:number){const reader=request.body?.getReader();fail(reader,400,'录音分段为空。');const chunks:Uint8Array[]=[];let length=0;while(true){const next=await reader.read();if(next.done)break;length+=next.value.byteLength;if(length>limit){await reader.cancel();throw new RecordingError(413,'录音分段过大。');}chunks.push(next.value);}const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}return bytes;}

export function startRecording(caseRecord:Case,user:User,authId:string,consent:boolean):RecordingControlResult{
  fail(user.role==='advisor'&&caseRecord.ownerAgentId===user.id,403,'仅归属顾问可以开始录音。');fail(consent,400,'开始前需确认客户已同意录音与云端转写。');
  const existing=sessionForCase(caseRecord.id);fail(!existing,409,'本案例已建立录音会话，请继续或查看转写。');
  fail(caseRecord.reportVersion===0&&!db().prepare('SELECT id FROM interviews WHERE case_id=?').get(caseRecord.id)&&!db().prepare('SELECT id FROM messages WHERE case_id=?').get(caseRecord.id)&&!db().prepare('SELECT field_key FROM profile_fields WHERE case_id=?').get(caseRecord.id),409,'录音转写模式仅适用于尚未开始访谈的新案例，请新建案例后使用。');
  const config=recordingProviderConfig(),created=now(),sessionId=id();
  fail(config.configured,409,'录音转写服务尚未完整配置，请先检查服务配置。');
  const leaseToken=transaction(()=>{db().prepare("INSERT INTO recording_sessions(id,case_id,owner_id,auth_id,state,provider,consented_at,created_at,updated_at) VALUES(?,?,?,?,? ,?,?,?,?)").run(sessionId,caseRecord.id,user.id,authId,'recording',config.provider,created,created,created);setCaseStatus(caseRecord.id,'recording');const token=rotateLease(ownedSession(caseRecord.id,user,sessionId));audit(user.id,caseRecord.id,'recording.started',{sessionId,provider:config.provider,maxSeconds:RECORDING_MAX_SECONDS});return token;});
  return {...detail(ownedSession(caseRecord.id,user,sessionId)),leaseToken,nextIndex:0,ok:true};
}

export function pauseRecording(caseId:string,user:User,sessionId:string,leaseToken?:string,incomplete=false){const row=ownedSession(caseId,user,sessionId);fail(row.state==='recording',409,'当前录音无法暂停。');fail(leaseToken&&row.lease_hash&&digest(leaseToken)===row.lease_hash,409,'录音控制权已更新，请刷新后继续。','STALE_RECORDING_LEASE');transaction(()=>{db().prepare("UPDATE recording_sessions SET state='paused',lease_hash=NULL,incomplete=CASE WHEN ? THEN 1 ELSE incomplete END,updated_at=? WHERE id=?").run(incomplete?1:0,now(),row.id);setCaseStatus(caseId,'recording_paused');audit(user.id,caseId,'recording.paused',{sessionId,incomplete});});return {...detail(ownedSession(caseId,user,sessionId)),nextIndex:nextIndex(row.id),ok:true};}
export function resumeRecording(caseId:string,user:User,sessionId:string){const row=ownedSession(caseId,user,sessionId);fail(['paused','recording'].includes(row.state),409,'当前录音无法继续。');fail(row.duration_seconds<RECORDING_MAX_SECONDS,409,'录音已达到两小时上限。');const reclaimed=row.state==='recording';const leaseToken=transaction(()=>{db().prepare("UPDATE recording_sessions SET state='recording',incomplete=CASE WHEN ? THEN 1 ELSE incomplete END,error=NULL,updated_at=? WHERE id=?").run(reclaimed?1:0,now(),row.id);setCaseStatus(caseId,'recording');const token=rotateLease(ownedSession(caseId,user,sessionId));audit(user.id,caseId,reclaimed?'recording.reclaimed':'recording.resumed',{sessionId});return token;});return {...detail(ownedSession(caseId,user,sessionId)),leaseToken,nextIndex:nextIndex(row.id),ok:true};}

export async function uploadRecordingChunk(request:Request,caseId:string,user:User,sessionId:string,index:number){
  fail(Number.isSafeInteger(index)&&index>=0&&index<RECORDING_MAX_SECONDS,400,'录音分段编号无效。');ownedSession(caseId,user,sessionId);
  const lease=request.headers.get('x-recording-lease')??'';
  const declared=Number(request.headers.get('content-length')??0);fail(!declared||declared<=RECORDING_MAX_CHUNK_BYTES,413,'录音分段过大。');const bytes=await boundedBody(request,RECORDING_MAX_CHUNK_BYTES);
  let parsed;try{parsed=validateRecordingWav(bytes);}catch{throw new RecordingError(400,'录音分段必须是单声道 16kHz PCM WAV。');}
  fail(parsed.durationSeconds>0&&parsed.durationSeconds<=60.02,400,'单个录音分段最长为 60 秒。');const sha=digest(bytes);
  const result=transaction(()=>{const row=ownedSession(caseId,user,sessionId);fail(row.state==='recording',409,'录音未处于采集中。');fail(lease&&row.lease_hash&&digest(lease)===row.lease_hash,409,'录音控制权已更新，请刷新后继续。','STALE_RECORDING_LEASE');const expected=nextIndex(row.id),prior=db().prepare('SELECT sha256 FROM recording_chunks WHERE session_id=? AND chunk_index=?').get(row.id,index) as {sha256:string}|undefined;if(prior){fail(prior.sha256===sha,409,'相同分段编号已保存了不同录音。');return expected;}fail(index===expected,409,'录音分段必须按顺序保存。');fail(row.duration_seconds+parsed.durationSeconds<=RECORDING_MAX_SECONDS+0.02,413,'录音已达到两小时上限。');db().prepare("INSERT INTO recording_chunks VALUES(?,?,?,?,?,'saved',?,NULL)").run(row.id,index,sha,parsed.durationSeconds,row.duration_seconds,bytes);db().prepare('UPDATE recording_sessions SET duration_seconds=duration_seconds+?,chunk_count=chunk_count+1,updated_at=? WHERE id=?').run(parsed.durationSeconds,now(),row.id);return index+1;});
  return {...detail(ownedSession(caseId,user,sessionId),new URL(request.url).searchParams.get('progress')==='1'),nextIndex:result,ok:true};
}

export function finishRecording(caseId:string,user:User,sessionId:string,expectedChunks:number,leaseToken?:string){const row=ownedSession(caseId,user,sessionId);fail(['recording','paused'].includes(row.state),409,'当前录音无法结束。');if(leaseToken)fail(row.lease_hash&&digest(leaseToken)===row.lease_hash,409,'录音控制权已更新，请刷新后继续。','STALE_RECORDING_LEASE');fail(Number.isSafeInteger(expectedChunks)&&expectedChunks>0&&expectedChunks===row.chunk_count,409,'仍有录音分段尚未保存，请稍后重试。');fail(nextIndex(row.id)===expectedChunks,409,'录音分段不连续，不能开始转写。');const remoteFinish=row.state==='recording'&&!leaseToken;transaction(()=>{db().prepare("UPDATE recording_sessions SET state='queued',lease_hash=NULL,expected_chunks=?,incomplete=CASE WHEN ? THEN 1 ELSE incomplete END,error=NULL,updated_at=? WHERE id=?").run(expectedChunks,remoteFinish?1:0,now(),row.id);setCaseStatus(caseId,'transcribing');audit(user.id,caseId,'recording.finished',{sessionId,expectedChunks,durationSeconds:row.duration_seconds,incomplete:remoteFinish});});return {...detail(ownedSession(caseId,user,sessionId)),nextIndex:expectedChunks,ok:true};}
export function retryRecording(caseId:string,user:User,sessionId:string){const row=ownedSession(caseId,user,sessionId);fail(row.state==='failed',409,'当前录音不需要重试。');fail(!db().prepare("SELECT 1 FROM recording_chunks WHERE session_id=? AND status='transcribing'").get(row.id),409,'仍有转写调用状态待核对，不能重试。');db().prepare("UPDATE recording_chunks SET status='saved',error=NULL WHERE session_id=? AND status='failed'").run(row.id);db().prepare("UPDATE recording_sessions SET state='queued',error=NULL,updated_at=? WHERE id=?").run(now(),row.id);setCaseStatus(caseId,'transcribing');audit(user.id,caseId,'recording.retry_requested',{sessionId});return {...detail(ownedSession(caseId,user,sessionId)),ok:true};}

function compactCustomerMessages(session:SessionRow,segments:SegmentRow[],user:User){
  const chosen=segments.filter(item=>item.speaker==='customer'&&item.reviewed_text.trim());fail(chosen.length>0,400,'请至少确认一段客户原话后再生成报告。');
  const parts:{text:string;segmentId:string}[]=[];
  for(const item of chosen){const text=item.reviewed_text.trim();for(let offset=0;offset<text.length;offset+=1900)parts.push({text:text.slice(offset,offset+1900),segmentId:item.id});}
  const messages:Message[]=[];const sessions:{id:string;messages:Message[]}[]=[];
  for(let offset=0;offset<parts.length;offset+=50){const messageSessionId=`recording:${session.id}:${sessions.length}`,batch=parts.slice(offset,offset+50),batchMessages=batch.map((part,index)=>{const eventId=`${messageSessionId}:${index}`;return {id:id(),caseId:session.case_id,sessionId:messageSessionId,eventId,turnId:eventId,role:'user' as const,text:part.text,final:true,interrupted:false,createdAt:now(),playbackStatus:'unknown',correctionOf:null,source:'customer' as const,actorId:user.id,recordingSegmentIds:[part.segmentId],sourceKind:'advisor_reviewed_recording' as const};});messages.push(...batchMessages);sessions.push({id:messageSessionId,messages:batchMessages});}
  return {messageSessionId:pack(sessions.map(item=>item.id)),messages,sessions};
}

export function confirmRecording(caseRecord:Case,user:User,sessionId:string,reviewed:RecordingSegment[],progressOnly=false){
  const row=ownedSession(caseRecord.id,user,sessionId);fail(row.state==='review',409,'转写尚未完成，不能确认。');const stored=db().prepare('SELECT * FROM recording_segments WHERE session_id=? ORDER BY chunk_index,start_seconds,id').all(row.id) as SegmentRow[];
  fail(reviewed.length===stored.length,400,'请逐段核对完整转写。');const byId=new Map(reviewed.map(item=>[item.id,item]));fail(byId.size===stored.length&&stored.every(item=>byId.has(item.id)),400,'转写核对内容不完整。');
  for(const item of reviewed){fail(speakers.has(item.speaker),400,'说话人标记无效。');fail(typeof item.text==='string'&&item.text.trim().length<=8000,400,'转写文本无效或过长。');}
  const reviewedRows=stored.map(item=>({...item,speaker:byId.get(item.id)!.speaker,reviewed_text:byId.get(item.id)!.text.trim(),actor_id:user.id}));const transcriptHash=digest(pack(reviewedRows.map(item=>({id:item.id,speaker:item.speaker,text:item.reviewed_text}))));const compact=compactCustomerMessages(row,reviewedRows,user);
  transaction(()=>{
    const updateSegment=db().prepare('UPDATE recording_segments SET reviewed_text=?,speaker=?,actor_id=? WHERE id=?');
    const insertMessage=db().prepare('INSERT INTO messages VALUES(?,?,?,?,?,?,?)');
    for(const item of reviewedRows)updateSegment.run(item.reviewed_text,item.speaker,user.id,item.id);
    for(const session of compact.sessions)db().prepare("INSERT INTO interviews(id,case_id,auth_id,state,entry,current_question,voice_state,incomplete,created_at,ended_at,epoch) VALUES(?,?,?,'ended',?,NULL,'ended',0,?,?,0)").run(session.id,row.case_id,row.auth_id,caseRecord.entry??'life',row.created_at,now());
    for(const message of compact.messages)insertMessage.run(message.id,message.caseId,message.sessionId,message.eventId,message.turnId,message.role,pack(message));
    db().prepare('INSERT INTO recording_extractions VALUES(?,?,?,?)').run(row.id,transcriptHash,compact.messageSessionId,now());
    db().prepare("UPDATE recording_sessions SET state='confirmed',lease_hash=NULL,error=NULL,updated_at=? WHERE id=?").run(now(),row.id);db().prepare('UPDATE recording_chunks SET audio=NULL WHERE session_id=?').run(row.id);audit(user.id,row.case_id,'recording.transcript_confirmed',{sessionId:row.id,customerSegments:reviewedRows.filter(item=>item.speaker==='customer').length,advisorSegments:reviewedRows.filter(item=>item.speaker==='advisor').length,unclearSegments:reviewedRows.filter(item=>item.speaker==='unclear').length});
    setCaseStatus(row.case_id,'needs_report');
  });
  return {...detail(ownedSession(caseRecord.id,user,sessionId),progressOnly),ok:true};
}

let workerBusy=false;
export async function processRecordingJobs(){
  if(workerBusy)return;
  workerBusy=true;
  try{
    const session=db().prepare("SELECT * FROM recording_sessions WHERE state IN ('queued','transcribing') ORDER BY created_at LIMIT 1").get() as SessionRow|undefined;
    if(!session)return;
    // One request at a time. Yield between chunks, never wait for the next 500 ms tick.
    // Bound each wake in case a recording contains many short pause/resume fragments.
    for(let step=0;step<128;step++){
      if(!await transcribeNext(session))break;
      await new Promise<void>(resolve=>setImmediate(resolve));
    }
  }finally{workerBusy=false;}
}

async function transcribeNext(session:SessionRow){
  const chunk=db().prepare("SELECT * FROM recording_chunks WHERE session_id=? AND status='saved' ORDER BY chunk_index LIMIT 1").get(session.id) as ChunkRow|undefined;
  if(!chunk){
    const failed=db().prepare("SELECT 1 FROM recording_chunks WHERE session_id=? AND status='failed'").get(session.id);
    db().prepare('UPDATE recording_sessions SET state=?,error=?,updated_at=? WHERE id=?').run(failed?'failed':'review',failed?'部分录音转写失败，请核对用量后手动重试。':null,now(),session.id);
    setCaseStatus(session.case_id,failed?'recording_paused':'transcript_review');
    return false;
  }
  const stop=(chunkError:string,sessionError:string,reason:string)=>{
    transaction(()=>{
      db().prepare("UPDATE recording_chunks SET status='failed',error=? WHERE session_id=? AND chunk_index=?").run(chunkError,session.id,chunk.chunk_index);
      db().prepare("UPDATE recording_sessions SET state='failed',error=?,updated_at=? WHERE id=?").run(sessionError,now(),session.id);
      setCaseStatus(session.case_id,'recording_paused');
      audit(null,session.case_id,'recording.transcription_failed',{sessionId:session.id,chunkIndex:chunk.chunk_index,reason});
    });
    return false;
  };
  if(!chunk.audio)return stop('待转写录音已丢失。','待转写录音已丢失，无法继续。','missing_audio');
  if(session.state==='queued'){
    db().prepare("UPDATE recording_sessions SET state='transcribing',updated_at=? WHERE id=?").run(now(),session.id);
    session.state='transcribing';
  }
  db().prepare("UPDATE recording_chunks SET status='transcribing',error=NULL WHERE session_id=? AND chunk_index=?").run(session.id,chunk.chunk_index);
  try{
    const audio=chunk.audio;
    const result=await transcribeRecordingChunk({audio,context:{caseId:session.case_id,sessionId:session.id},provider:session.provider});
    // A blank row is an invitation to listen, never transcript text or a claim of speech.
    const gaps=audibleGaps(audio,result.segments).map(range=>({...range,text:''}));
    transaction(()=>{
      const insert=db().prepare("INSERT INTO recording_segments VALUES(?,?,?,?,?,?,?,'unclear',NULL)");
      for(const segment of [...result.segments,...gaps]){
        const text=segment.text.trim();
        insert.run(id(),session.id,chunk.chunk_index,chunk.offset_seconds+segment.startSeconds,chunk.offset_seconds+segment.endSeconds,text,text);
      }
      db().prepare("UPDATE recording_chunks SET status='transcribed',error=NULL WHERE session_id=? AND chunk_index=?").run(session.id,chunk.chunk_index);
      db().prepare('UPDATE recording_sessions SET transcribed_chunks=transcribed_chunks+1,updated_at=? WHERE id=?').run(now(),session.id);
    });
    return true;
  }catch(error){
    return stop('转写未完成。','录音转写未完成；原录音仍已保存，请核对费用用量后手动重试。',error instanceof Error?error.name:'unknown');
  }
}

export function recoverRecordingJobs(){transaction(()=>{const capturing=db().prepare("SELECT case_id FROM recording_sessions WHERE state='recording'").all() as {case_id:string}[];const transcribing=db().prepare("SELECT case_id FROM recording_sessions WHERE state='transcribing'").all() as {case_id:string}[];db().prepare("UPDATE recording_sessions SET state='paused',lease_hash=NULL,incomplete=1,error='服务重启后录音已暂停，请顾问检查已保存分段并继续。',updated_at=? WHERE state='recording'").run(now());db().prepare("UPDATE recording_chunks SET status='failed',error='上次调用状态无法确认，费用预留仍保留。' WHERE status='transcribing' AND session_id IN (SELECT id FROM recording_sessions WHERE state='transcribing')").run();db().prepare("UPDATE recording_sessions SET state='failed',error='上次转写调用状态无法确认，请核对用量后手动重试。',updated_at=? WHERE state='transcribing'").run(now());for(const item of capturing)setCaseStatus(item.case_id,'recording_paused');for(const item of transcribing)setCaseStatus(item.case_id,'recording_paused');});}
export function recordingBlocksCaseMutation(caseId:string){return !!db().prepare("SELECT 1 FROM recording_sessions WHERE case_id=? AND state<>'confirmed'").get(caseId);}
export function recordingBlocksCaseDeletion(caseId:string){return !!db().prepare("SELECT 1 FROM recording_sessions WHERE case_id=? AND state IN ('recording','queued','transcribing')").get(caseId);}
