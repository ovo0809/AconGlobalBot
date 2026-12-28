import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Bootstrap } from '../lib/domain';
import type { RecordingControlResult, RecordingDetail } from '../lib/recording-types';
import { encodeRecordingWav } from '../lib/recording-audio';

const root=mkdtempSync(join(tmpdir(),'aeconn-recordings-test-'));
process.env.DATABASE_PATH=join(root,'recordings.sqlite');process.env.DEMO_PASSWORD='AeconnDemo!2026';process.env.LLM_PROVIDER='mock';process.env.RECORDING_PROVIDER='mock';
const servicePromise=import('../lib/service');const ORIGIN='http://localhost';
async function json<T>(response:Response){return await response.json() as T;}
async function safeRecording(request:Request){const service=await servicePromise;try{return await service.recordingRequest(request);}catch(error){return service.errorResponse(error);}}
async function safeAction(request:Request){const service=await servicePromise;try{return await service.action(request);}catch(error){return service.errorResponse(error);}}
async function safeBootstrap(request:Request){const service=await servicePromise;try{return service.bootstrap(request);}catch(error){return service.errorResponse(error);}}

class Session{
  cookie='';csrf='';
  async bootstrap(caseId?:string){const response=await safeBootstrap(new Request(`${ORIGIN}/api/bootstrap${caseId?`?caseId=${caseId}`:''}`,{headers:this.cookie?{cookie:this.cookie}:undefined}));const set=response.headers.get('set-cookie');if(set)this.cookie=set.split(';',1)[0];const data=await json<Bootstrap>(response);this.csrf=data.csrf;return {response,data};}
  async action(input:Record<string,unknown>){const response=await safeAction(new Request(`${ORIGIN}/api/action`,{method:'POST',headers:{cookie:this.cookie,origin:ORIGIN,'x-csrf-token':this.csrf,'content-type':'application/json'},body:JSON.stringify(input)}));const set=response.headers.get('set-cookie');if(set)this.cookie=set.split(';',1)[0];return {response,data:await json<Record<string,unknown>>(response)};}
  async login(email:string){await this.bootstrap();assert.equal((await this.action({action:'login',email,password:'AeconnDemo!2026'})).response.status,200);return (await this.bootstrap()).data;}
  async recording(caseId:string,input?:Record<string,unknown>){const response=await safeRecording(new Request(`${ORIGIN}/api/recording${input?'':`?caseId=${caseId}`}`,input?{method:'POST',headers:{cookie:this.cookie,origin:ORIGIN,'x-csrf-token':this.csrf,'content-type':'application/json'},body:JSON.stringify({...input,caseId})}:{headers:{cookie:this.cookie}}));return {response,data:await json<RecordingControlResult&{error?:string}>(response)};}
  async progress(caseId:string){
    return safeRecording(new Request(ORIGIN+'/api/recording?caseId='+caseId+'&progress=1',{headers:{cookie:this.cookie}}));
  }
  async upload(caseId:string,sessionId:string,index:number,lease:string,audio:Uint8Array){const body=audio.slice().buffer;const response=await safeRecording(new Request(`${ORIGIN}/api/recording?caseId=${caseId}&sessionId=${sessionId}&index=${index}`,{method:'POST',headers:{cookie:this.cookie,origin:ORIGIN,'x-csrf-token':this.csrf,'x-recording-lease':lease,'content-type':'audio/wav'},body}));return {response,data:await json<RecordingControlResult&{error?:string}>(response)};}
}
let counter=0;
async function createCase(session:Session){counter+=1;const created=await session.action({action:'createClient',name:`录音合成客户 ${counter}`,birthday:'1985-01-02',gender:'不指定',phone:`+1202555${String(1000+counter)}`,email:`recording-${counter}@example.invalid`,maritalStatus:'已婚',state:'CA',language:'普通话'});assert.equal(created.response.status,200,JSON.stringify(created.data));return String(created.data.caseId);}

test('recording mode enforces ownership, consent, leases, ordered chunks and reviewed customer sources',async()=>{
  const advisor=new Session();await advisor.login('advisor1@aeconn.example');const caseId=await createCase(advisor);
  assert.equal((await advisor.recording(caseId,{action:'start',consent:false})).response.status,400);
  const started=await advisor.recording(caseId,{action:'start',consent:true});assert.equal(started.response.status,200,JSON.stringify(started.data));const sessionId=started.data.session!.id,firstLease=String(started.data.leaseToken);
  const other=new Session();await other.login('advisor2@aeconn.example');assert.equal((await other.recording(caseId)).response.status,403);
  const reviewer=new Session();await reviewer.login('charles@aeconn.example');assert.equal((await reviewer.recording(caseId)).response.status,403);
  assert.equal((await other.progress(caseId)).status,403);
  assert.equal((await reviewer.progress(caseId)).status,403);
  const pcm=new Int16Array(16_000);pcm[0]=123;const wav=encodeRecordingWav(pcm);
  assert.equal((await advisor.upload(caseId,sessionId,0,'stale',wav)).response.status,409);
  assert.equal((await advisor.upload(caseId,sessionId,1,firstLease,wav)).response.status,409,'chunks must be contiguous');
  assert.equal((await advisor.upload(caseId,sessionId,0,firstLease,wav)).response.status,200);
  assert.equal((await advisor.upload(caseId,sessionId,0,firstLease,wav)).response.status,200,'same bytes retry is idempotent');
  const changed=wav.slice();changed[44]^=1;assert.equal((await advisor.upload(caseId,sessionId,0,firstLease,changed)).response.status,409,'same index cannot change content');
  const paused=await advisor.recording(caseId,{action:'pause',sessionId,leaseToken:firstLease});assert.equal(paused.response.status,200);const resumed=await advisor.recording(caseId,{action:'resume',sessionId});assert.equal(resumed.response.status,200);const secondLease=String(resumed.data.leaseToken);assert.notEqual(secondLease,firstLease);
  assert.equal((await advisor.upload(caseId,sessionId,1,firstLease,wav)).response.status,409,'resume revokes old browser lease');
  assert.equal((await advisor.upload(caseId,sessionId,1,secondLease,wav)).response.status,200);
  assert.equal((await advisor.recording(caseId,{action:'finish',sessionId,expectedChunks:2,leaseToken:firstLease})).response.status,409,'a stale tab cannot finish a reclaimed recording');
  assert.equal((await advisor.recording(caseId,{action:'finish',sessionId,expectedChunks:3,leaseToken:secondLease})).response.status,409);
  assert.equal((await advisor.recording(caseId,{action:'finish',sessionId,expectedChunks:2,leaseToken:secondLease})).response.status,200);
  const queued=await json<RecordingDetail>(await advisor.progress(caseId));
  assert.equal(queued.session?.state,'queued');
  assert.equal(queued.session.chunkCount,2);
  assert.deepEqual(queued.chunks,[]);
  assert.equal((await advisor.recording(caseId)).data.chunks.length,2);
  const {processRecordingJobs}=await import('../lib/recordings');
  await Promise.all([processRecordingJobs(),processRecordingJobs()]);
  const ready=await json<RecordingDetail>(await advisor.progress(caseId));
  assert.equal(ready.session?.state,'review','one worker wake drains saved chunks');
  assert.equal(ready.session.transcribedChunks,2);
  assert.deepEqual(ready.segments.map(s=>s.chunkIndex),[0,1]);
  const review=await advisor.recording(caseId);assert.equal(review.data.session?.state,'review');assert.equal(review.data.segments.length,2);assert.ok(review.data.segments.every(segment=>segment.speaker==='unclear'&&segment.originalText.includes('模拟转写')));
  assert.deepEqual(ready,review.data);
  const advisorOnly=review.data.segments.map(segment=>({id:segment.id,speaker:'advisor',text:segment.text}));assert.equal((await advisor.recording(caseId,{action:'confirm',sessionId,segments:advisorOnly})).response.status,400,'advisor speech cannot become customer facts');
  const reviewed=review.data.segments.map((segment,index)=>({id:segment.id,speaker:index===0?'customer':'advisor',text:index===0?'我计划明年开始准备家庭保障。':'顾问追问。'}));const confirmed=await advisor.recording(caseId,{action:'confirm',sessionId,segments:reviewed});assert.equal(confirmed.response.status,200,JSON.stringify(confirmed.data));assert.equal(confirmed.data.session?.state,'confirmed');assert.ok(confirmed.data.chunks.every(chunk=>!chunk.audioAvailable),'raw audio is cleared after review');
  const complete=await json<RecordingDetail>(await advisor.progress(caseId));
  assert.equal(complete.session?.state,'confirmed');
  assert.deepEqual(complete.segments,[]);
  assert.equal((await advisor.recording(caseId)).data.segments.length,2);
  const {db,unpack}=await import('../lib/db');const messages=db().prepare('SELECT doc FROM messages WHERE case_id=?').all(caseId).map(row=>unpack<import('../lib/domain').Message>(row.doc));assert.equal(messages.length,1);assert.equal(messages[0].text,'我计划明年开始准备家庭保障。');assert.equal(messages[0].sourceKind,'advisor_reviewed_recording');assert.equal(messages[0].source,'customer');assert.equal(messages[0].actorId,'advisor-1');assert.equal(messages[0].recordingSegmentIds?.length,1);
  assert.equal((db().prepare('SELECT status FROM report_jobs WHERE case_id=?').get(caseId) as {status:string}).status,'queued');
  await (await servicePromise).processReportJobs();assert.equal((db().prepare('SELECT status FROM report_jobs WHERE case_id=?').get(caseId) as {status:string}).status,'ready');const report=db().prepare('SELECT pdf FROM reports WHERE case_id=?').get(caseId) as {pdf:Uint8Array};assert.equal(Buffer.from(report.pdf).subarray(0,4).toString(),'%PDF');
  assert.equal((await advisor.action({action:'deleteCase',caseId})).response.status,200);assert.equal((await advisor.action({action:'purgeCase',caseId,confirmation:'永久删除'})).response.status,200);assert.equal(db().prepare('SELECT id FROM recording_sessions WHERE case_id=?').get(caseId),undefined);assert.equal(db().prepare('SELECT id FROM recording_segments WHERE session_id=?').get(sessionId),undefined);
});

test('accelerated synthetic audio persists more than one hour as independently validated chunks',async()=>{
  const advisor=new Session();await advisor.login('advisor1@aeconn.example');const caseId=await createCase(advisor);const started=await advisor.recording(caseId,{action:'start',consent:true});const sessionId=started.data.session!.id,lease=String(started.data.leaseToken),wav=encodeRecordingWav(new Int16Array(16_000*60));
  for(let index=0;index<61;index+=1){const uploaded=await advisor.upload(caseId,sessionId,index,lease,wav);assert.equal(uploaded.response.status,200,`chunk ${index}: ${JSON.stringify(uploaded.data)}`);}
  const state=(await advisor.recording(caseId)).data as RecordingDetail;assert.equal(state.session?.durationSeconds,3_660);assert.equal(state.session?.chunkCount,61);assert.equal(state.chunks.length,61);
});

test('page-hide pause persists an incomplete marker and later controls cannot clear it',async()=>{
  const advisor=new Session();await advisor.login('advisor1@aeconn.example');const caseId=await createCase(advisor);
  const started=await advisor.recording(caseId,{action:'start',consent:true});const sessionId=started.data.session!.id,lease=String(started.data.leaseToken),wav=encodeRecordingWav(new Int16Array(16_000));
  assert.equal((await advisor.upload(caseId,sessionId,0,lease,wav)).response.status,200);
  const interrupted=await advisor.recording(caseId,{action:'pause',sessionId,leaseToken:lease,incomplete:true});assert.equal(interrupted.response.status,200);assert.equal(interrupted.data.session?.incomplete,true);
  const resumed=await advisor.recording(caseId,{action:'resume',sessionId});assert.equal(resumed.response.status,200);assert.equal(resumed.data.session?.incomplete,true);
  const resumedLease=String(resumed.data.leaseToken);const normalPause=await advisor.recording(caseId,{action:'pause',sessionId,leaseToken:resumedLease,incomplete:false});assert.equal(normalPause.response.status,200);assert.equal(normalPause.data.session?.incomplete,true);
  const finished=await advisor.recording(caseId,{action:'finish',sessionId,expectedChunks:1});assert.equal(finished.response.status,200);assert.equal(finished.data.session?.incomplete,true);
  const {db,unpack}=await import('../lib/db'),{processRecordingJobs}=await import('../lib/recordings');await processRecordingJobs();await processRecordingJobs();await processRecordingJobs();
  const review=await advisor.recording(caseId);assert.equal(review.data.session?.state,'review');const reviewed=review.data.segments.map(segment=>({id:segment.id,speaker:'customer',text:segment.text}));assert.equal((await advisor.recording(caseId,{action:'confirm',sessionId,segments:reviewed})).response.status,200);
  await (await servicePromise).processReportJobs();const reportRow=db().prepare('SELECT doc FROM reports WHERE case_id=?').get(caseId) as {doc:string};const report=unpack<import('../lib/domain').ReportContent>(reportRow.doc);assert.match(report.fullText,/部分语音转写未完成或收尾超时/,'the generated report must expose the sticky incomplete transcript warning');

  const otherCase=await createCase(advisor),otherStart=await advisor.recording(otherCase,{action:'start',consent:true}),otherSession=otherStart.data.session!.id,otherLease=String(otherStart.data.leaseToken);
  assert.equal((await advisor.upload(otherCase,otherSession,0,otherLease,wav)).response.status,200);
  const stringFlag=await advisor.recording(otherCase,{action:'pause',sessionId:otherSession,leaseToken:otherLease,incomplete:'true'});assert.equal(stringFlag.response.status,200);assert.equal(stringFlag.data.session?.incomplete,false,'only a strict boolean true may mark the recording incomplete');
});

test('restart recovery requires explicit retry and long reviewed transcripts persist in bounded extraction batches',async()=>{
  const advisor=new Session();await advisor.login('advisor1@aeconn.example');const recoveryCase=await createCase(advisor);const started=await advisor.recording(recoveryCase,{action:'start',consent:true});const sessionId=started.data.session!.id,lease=String(started.data.leaseToken),wav=encodeRecordingWav(new Int16Array(16_000));assert.equal((await advisor.upload(recoveryCase,sessionId,0,lease,wav)).response.status,200);assert.equal((await advisor.recording(recoveryCase,{action:'finish',sessionId,expectedChunks:1,leaseToken:lease})).response.status,200);
  const {db,id}=await import('../lib/db'),{recoverRecordingJobs}=await import('../lib/recordings');db().prepare("UPDATE recording_sessions SET state='transcribing' WHERE id=?").run(sessionId);db().prepare("UPDATE recording_chunks SET status='transcribing' WHERE session_id=?").run(sessionId);recoverRecordingJobs();let recovered=(await advisor.recording(recoveryCase)).data;assert.equal(recovered.session?.state,'failed');assert.equal(recovered.chunks[0].status,'failed');assert.match(recovered.session?.error??'',/核对用量/);assert.equal((await advisor.recording(recoveryCase,{action:'retry',sessionId})).response.status,200);recovered=(await advisor.recording(recoveryCase)).data;assert.equal(recovered.session?.state,'queued');
  const {processRecordingJobs}=await import('../lib/recordings');
  await processRecordingJobs();await processRecordingJobs();
  assert.equal((await advisor.recording(recoveryCase)).data.session?.state,'review');

  const longCase=await createCase(advisor),longStarted=await advisor.recording(longCase,{action:'start',consent:true}),longSession=longStarted.data.session!.id;db().prepare("UPDATE recording_sessions SET state='review' WHERE id=?").run(longSession);const reviewed=[] as {id:string;speaker:string;text:string}[];for(let index=0;index<101;index+=1){const segmentId=id(),text=`第 ${index+1} 段客户原话`;db().prepare("INSERT INTO recording_segments VALUES(?,?,?,?,?,?,?,'unclear',NULL)").run(segmentId,longSession,0,index,index+0.5,text,text);reviewed.push({id:segmentId,speaker:'customer',text});}
  const confirmed=await advisor.recording(longCase,{action:'confirm',sessionId:longSession,segments:reviewed});assert.equal(confirmed.response.status,200,JSON.stringify(confirmed.data));const batchRows=db().prepare("SELECT interviews.id,COUNT(messages.id) count FROM interviews JOIN messages ON messages.session_id=interviews.id WHERE interviews.case_id=? AND interviews.id LIKE 'recording:%' GROUP BY interviews.id ORDER BY interviews.id").all(longCase) as {id:string;count:number}[];assert.equal(batchRows.length,3);assert.equal(batchRows.reduce((sum,row)=>sum+Number(row.count),0),101);assert.ok(batchRows.every(row=>Number(row.count)<=50));assert.equal((db().prepare('SELECT COUNT(*) count FROM interview_extractions WHERE session_id IN (SELECT id FROM interviews WHERE case_id=?)').get(longCase) as {count:number}).count,0,'each batch remains independently pending before report worker extraction');await (await servicePromise).processReportJobs();const job=db().prepare('SELECT status,doc FROM report_jobs WHERE case_id=?').get(longCase) as {status:string;doc:string};assert.equal(job.status,'ready',job.doc);assert.equal((db().prepare('SELECT COUNT(*) count FROM interview_extractions WHERE session_id IN (SELECT id FROM interviews WHERE case_id=?)').get(longCase) as {count:number}).count,3);assert.equal((db().prepare('SELECT COUNT(*) count FROM reports WHERE case_id=?').get(longCase) as {count:number}).count,1);
  // Only the modified batch should receive a new receipt on a subsequent report.
  const receipts=()=>db().prepare('SELECT session_id,transcript_hash FROM interview_extractions WHERE session_id IN (SELECT id FROM interviews WHERE case_id=?) ORDER BY session_id').all(longCase);
  const before=receipts();
  const middle=batchRows[1].id;
  db().prepare("UPDATE messages SET doc=json_set(doc,'$.text','合成更正') WHERE session_id=?").run(middle);
  assert.equal((await advisor.action({action:'generateReport',caseId:longCase})).response.status,200);
  const after=receipts();
  assert.deepEqual(after.filter((row,i)=>row.transcript_hash!==before[i].transcript_hash).map(row=>row.session_id),[middle]);
  assert.equal((await advisor.action({action:'generateReport',caseId:longCase})).response.status,200);
  assert.deepEqual(receipts(),after);
  assert.equal(db().prepare('SELECT COUNT(*) n FROM reports WHERE case_id=?').get(longCase)?.n,2);
});

test('recording duration uses validated audio and enforces a two-hour ceiling',async()=>{
  const advisor=new Session();await advisor.login('advisor1@aeconn.example');const caseId=await createCase(advisor);const started=await advisor.recording(caseId,{action:'start',consent:true});const sessionId=started.data.session!.id,lease=String(started.data.leaseToken);
  const {db}=await import('../lib/db');const wav=encodeRecordingWav(new Int16Array(16_000));db().prepare('UPDATE recording_sessions SET duration_seconds=? WHERE id=?').run(3_600,sessionId);assert.equal((await advisor.upload(caseId,sessionId,0,lease,wav)).response.status,200,'validated audio can extend a meeting beyond one hour');assert.equal(((await advisor.recording(caseId)).data as RecordingDetail).session?.durationSeconds,3_601);
  db().prepare('UPDATE recording_sessions SET duration_seconds=? WHERE id=?').run(7_199,sessionId);assert.equal((await advisor.upload(caseId,sessionId,1,lease,wav)).response.status,200);assert.equal((await advisor.upload(caseId,sessionId,2,lease,wav)).response.status,413);
  const state=(await advisor.recording(caseId)).data as RecordingDetail;assert.equal(state.session?.durationSeconds,7_200);
});

test('paused accidental recordings can use recycle-bin restore or explicit permanent deletion',async()=>{
  const advisor=new Session();await advisor.login('advisor1@aeconn.example');const caseId=await createCase(advisor),started=await advisor.recording(caseId,{action:'start',consent:true}),sessionId=started.data.session!.id,lease=String(started.data.leaseToken);assert.equal((await advisor.recording(caseId,{action:'pause',sessionId,leaseToken:lease})).response.status,200);assert.equal((await advisor.action({action:'deleteCase',caseId})).response.status,200);assert.equal((await advisor.action({action:'restoreCase',caseId})).response.status,200);const resumed=await advisor.recording(caseId,{action:'resume',sessionId});assert.equal(resumed.response.status,200);assert.equal((await advisor.recording(caseId,{action:'pause',sessionId,leaseToken:String(resumed.data.leaseToken)})).response.status,200);assert.equal((await advisor.action({action:'deleteCase',caseId})).response.status,200);assert.equal((await advisor.action({action:'purgeCase',caseId,confirmation:'永久删除'})).response.status,200);const {db}=await import('../lib/db');assert.equal(db().prepare('SELECT id FROM recording_sessions WHERE id=?').get(sessionId),undefined);
});

test('fake OpenAI extraction resumes at the failed long-transcript batch without repeating completed batches',async t=>{
  const advisor=new Session();await advisor.login('advisor1@aeconn.example');const caseId=await createCase(advisor),started=await advisor.recording(caseId,{action:'start',consent:true}),sessionId=started.data.session!.id;const {db,id,docs}=await import('../lib/db');db().prepare("UPDATE recording_sessions SET state='review' WHERE id=?").run(sessionId);const reviewed=[] as {id:string;speaker:string;text:string}[];for(let index=0;index<101;index+=1){const segmentId=id(),text=index===0?'家庭保障':index===100?'5000 USD 每月':`批次原话-${String(index).padStart(3,'0')}`;db().prepare("INSERT INTO recording_segments VALUES(?,?,?,?,?,?,?,'unclear',NULL)").run(segmentId,sessionId,0,index,index+0.5,text,text);reviewed.push({id:segmentId,speaker:'customer',text});}assert.equal((await advisor.recording(caseId,{action:'confirm',sessionId,segments:reviewed})).response.status,200);
  const keys=['LLM_PROVIDER','OPENAI_API_KEY','OPENAI_MODEL'],before=Object.fromEntries(keys.map(key=>[key,process.env[key]]));t.after(()=>{for(const key of keys){if(before[key]===undefined)delete process.env[key];else process.env[key]=before[key];}});process.env.LLM_PROVIDER='openai';process.env.OPENAI_API_KEY='synthetic-key';process.env.OPENAI_MODEL='gpt-6-luna';let extractionCalls=0,failLast=true;const prompts:string[]=[];
  t.mock.method(globalThis,'fetch',async(_url:unknown,options:RequestInit)=>{const request=JSON.parse(String(options.body)),prompt=String(request.input[0].content),name=String(request.text.format.name);if(name==='aeconn_extraction'){extractionCalls+=1;prompts.push(prompt);if(extractionCalls===3&&failLast)return new Response('{}',{status:503});const messages=docs<import('../lib/domain').Message>('SELECT doc FROM messages WHERE case_id=? ORDER BY rowid',caseId),facts=extractionCalls===1?[{key:'goal',value:'家庭保障',currency:null,period:null,factStatus:'reported_unverified',sourceMessageIds:[messages[0].id]}]:extractionCalls>=4?[{key:'income',value:5000,currency:'USD',period:'month',factStatus:'reported_unverified',sourceMessageIds:[messages.at(-1)!.id]}]:[];return response({reply:'访谈已保存。',facts});}return response({analyses:['life','annuity','ltc','disability_income'].map(category=>({category,status:'insufficient_information',evidenceRefs:[],reasonSummary:'资料不足。',missingFields:['budget'],constraints:[],nextQuestions:[]}))});});
  const response=(output:unknown)=>new Response(JSON.stringify({usage:{input_tokens:2000,output_tokens:100,total_tokens:2100,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:0}},status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(output)}]}]}));
  await (await servicePromise).processReportJobs();assert.equal((db().prepare('SELECT COUNT(*) count FROM interview_extractions WHERE session_id IN (SELECT id FROM interviews WHERE case_id=?)').get(caseId) as {count:number}).count,2);failLast=false;const retried=await advisor.action({action:'generateReport',caseId});assert.equal(retried.response.status,200,JSON.stringify(retried.data));assert.equal(extractionCalls,4,'only the failed third batch is repeated');const state=(await advisor.bootstrap(caseId)).data;assert.equal(state.facts.find(fact=>fact.key==='goal')?.value,'家庭保障');assert.equal(state.facts.find(fact=>fact.key==='income')?.value,5000);for(let index=1;index<100;index+=1)assert.equal(prompts.filter(prompt=>prompt.includes(`批次原话-${String(index).padStart(3,'0')}`)).length,1);assert.equal(prompts.filter(prompt=>prompt.includes('5000 USD 每月')).length,2,'failed batch is present once per explicit attempt');
});

test('real OpenAI recordings never persist mock extraction completion when text AI is mock',async t=>{
  const keys=['RECORDING_PROVIDER','LLM_PROVIDER','OPENAI_API_KEY','OPENAI_TRANSCRIPTION_MODEL'],before=Object.fromEntries(keys.map(key=>[key,process.env[key]]));t.after(()=>{for(const key of keys){if(before[key]===undefined)delete process.env[key];else process.env[key]=before[key];}});process.env.RECORDING_PROVIDER='openai';process.env.OPENAI_API_KEY='synthetic-key';process.env.OPENAI_TRANSCRIPTION_MODEL='whisper-1';process.env.LLM_PROVIDER='mock';
  const advisor=new Session();await advisor.login('advisor1@aeconn.example');const caseId=await createCase(advisor),started=await advisor.recording(caseId,{action:'start',consent:true});assert.equal(started.response.status,200,JSON.stringify(started.data));assert.equal(started.data.session?.provider,'openai');const sessionId=started.data.session!.id,{db,id}=await import('../lib/db');db().prepare("UPDATE recording_sessions SET state='review' WHERE id=?").run(sessionId);const segmentId=id();db().prepare("INSERT INTO recording_segments VALUES(?,?,?,?,?,?,?,'unclear',NULL)").run(segmentId,sessionId,0,0,1,'家庭保障','家庭保障');assert.equal((await advisor.recording(caseId,{action:'confirm',sessionId,segments:[{id:segmentId,speaker:'customer',text:'家庭保障'}]})).response.status,200);
  await (await servicePromise).processReportJobs();const job=db().prepare('SELECT doc FROM report_jobs WHERE case_id=?').get(caseId) as {doc:string},parsed=JSON.parse(job.doc);assert.equal(parsed.status,'failed');assert.match(parsed.error,/云端|配置|提取/);assert.equal((db().prepare('SELECT COUNT(*) count FROM interview_extractions WHERE session_id IN (SELECT id FROM interviews WHERE case_id=?)').get(caseId) as {count:number}).count,0);assert.equal((db().prepare('SELECT COUNT(*) count FROM reports WHERE case_id=?').get(caseId) as {count:number}).count,0);
});

test('an audible hole becomes a timed blank review row, never a guessed customer statement',async t=>{
  const previous={...process.env};
  const config={RECORDING_PROVIDER:'openai',OPENAI_API_KEY:'synthetic-key',RECORDING_TRANSCRIPTION_MODEL:'whisper-1'};
  t.after(()=>{for(const key of Object.keys(config)){if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];}});
  Object.assign(process.env,config);
  const network=t.mock.method(globalThis,'fetch',async()=>Response.json({
    duration:9,text:'我最关心 护理安排',segments:[{start:0,end:1,text:'我最关心'},{start:5,end:6,text:'护理安排'}]
  }));
  const advisor=new Session();await advisor.login('advisor1@aeconn.example');
  const caseId=await createCase(advisor),started=await advisor.recording(caseId,{action:'start',consent:true});
  const {leaseToken,session}=started.data,sessionId=session!.id;
  const pcm=new Int16Array(9*16000);
  pcm.fill(3100,16000,16000*5); // no signal from 6 to 9 seconds
  assert.equal((await advisor.upload(caseId,sessionId,0,leaseToken!,encodeRecordingWav(pcm))).response.status,200);
  assert.equal((await advisor.recording(caseId,{action:'finish',sessionId,expectedChunks:1,leaseToken})).response.status,200);
  const {processRecordingJobs}=await import('../lib/recordings');
  await processRecordingJobs();await processRecordingJobs();
  const {segments}= (await advisor.recording(caseId)).data;
  assert.equal(network.mock.callCount(),1);
  assert.deepEqual(segments.map(s=>[s.startSeconds,s.endSeconds,s.originalText,s.text,s.speaker]),[
    [0,1,'我最关心','我最关心','unclear'],[1,5,'','','unclear'],[5,6,'护理安排','护理安排','unclear']
  ]);
  const reviewed=segments.map(s=>({...s,speaker:s.originalText?'customer':'unclear'}));
  const confirmed=await advisor.recording(caseId,{action:'confirm',sessionId,segments:reviewed});
  assert.equal(confirmed.response.status,200);
  assert.deepEqual((await advisor.bootstrap(caseId)).data.messages.map(message=>message.text),['我最关心','护理安排']);
});

test('a failed chunk stops the drain and a manual retry resumes without duplicating earlier text',async()=>{
  const advisor=new Session();
  await advisor.login('advisor1@aeconn.example');
  const caseId=await createCase(advisor);
  const {session,leaseToken}= (await advisor.recording(caseId,{action:'start',consent:true})).data;
  const sessionId=session!.id;
  const wav=encodeRecordingWav(new Int16Array(16000));
  for(let i=0;i<3;i++)assert.equal((await advisor.upload(caseId,sessionId,i,leaseToken!,wav)).response.status,200);
  assert.equal((await advisor.recording(caseId,{action:'finish',sessionId,expectedChunks:3,leaseToken})).response.status,200);
  const {db}=await import('../lib/db');
  const {processRecordingJobs}=await import('../lib/recordings');
  const setAudio=db().prepare('UPDATE recording_chunks SET audio=? WHERE session_id=? AND chunk_index=1');
  setAudio.run(new Uint8Array(1),sessionId);
  await processRecordingJobs();
  await processRecordingJobs();
  const failed=await json<RecordingDetail>(await advisor.progress(caseId));
  assert.equal(failed.session?.state,'failed');
  assert.deepEqual(failed.chunks.map(c=>c.status),['transcribed','failed','saved']);
  assert.equal(failed.segments.length,1);
  setAudio.run(wav,sessionId);
  assert.equal((await advisor.recording(caseId,{action:'retry',sessionId})).response.status,200);
  await processRecordingJobs();
  const ready=await json<RecordingDetail>(await advisor.progress(caseId));
  assert.equal(ready.session?.state,'review');
  assert.equal(ready.segments[0].id,failed.segments[0].id);
  assert.deepEqual(ready.segments.map(s=>s.chunkIndex),[0,1,2]);
});
