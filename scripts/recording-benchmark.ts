// Run in a fresh process with node --import tsx scripts/recording-benchmark.ts
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { encodeRecordingWav } from '../lib/recording-audio';
import type { RecordingDetail } from '../lib/recording-types';

async function run(){
  const root=mkdtempSync(join(tmpdir(),'aeconn-local-perf-'));
  Object.assign(process.env,{DATABASE_PATH:join(root,'benchmark.sqlite'),DEMO_PASSWORD:randomUUID(),
    LLM_PROVIDER:'mock',RECORDING_PROVIDER:'mock',VOICE_PROVIDER:'mock',MAIL_MODE:'dry_run',
    REVIEW_MAIL_MODE:'dry_run',KNOWLEDGE_REMOTE:'off',GOOGLE_DRIVE_ENABLED:'off',OPENAI_API_KEY:'',GEMINI_API_KEY:''});
  globalThis.fetch=async()=>{throw new Error('Benchmark network disabled');};
  const service=await import('../lib/service');
  const {db,transaction}=await import('../lib/db');
  const database=db();
  const origin='http://localhost';
  let cookie='',csrf='';
  async function request(path:string,body?:Record<string,unknown>){
    const req=new Request(origin+path,{headers:{origin,cookie,'x-csrf-token':csrf,'content-type':'application/json'},
      method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
    const response=path.startsWith('/api/recording')?await service.recordingRequest(req):
      body?await service.action(req):service.bootstrap(req);
    assert.equal(response.status,200);
    cookie=response.headers.get('set-cookie')?.split(';')[0]??cookie;
    return response;
  }
  try{
    csrf=(await (await request('/api/bootstrap')).json()).csrf;
    await request('/api/action',{action:'login',email:'advisor1@aeconn.example',password:process.env.DEMO_PASSWORD});
    csrf=(await (await request('/api/bootstrap')).json()).csrf;
    const {caseId}=await (await request('/api/action',{action:'createClient',name:'合成计时',birthday:'1985-01-02',
      gender:'不指定',phone:'+12025550101',email:'benchmark@example.invalid',maritalStatus:'已婚',state:'CA',language:'普通话'})).json();
    const {session}=await (await request('/api/recording',{caseId,action:'start',consent:true})).json();
    assert.equal(session.provider,'mock');
    if(process.argv.includes('--report')){
      const n=5000;
      const insert=database.prepare("INSERT INTO recording_segments VALUES(?,?,?,?,?,?,?,'unclear',NULL)");
      const rows=Array.from({length:n},(_,i)=>({id:'row-'+i,text:'这是合成会谈的第'+i+'段。',speaker:'customer'}));
      transaction(()=>{
        database.prepare("UPDATE recording_sessions SET state='review',duration_seconds=? WHERE id=?").run(n,session.id);
        for(const [i,r] of rows.entries())insert.run(r.id,session.id,Math.floor(i/60),i,i+1,r.text,r.text);
      });
      const start=performance.now();
      const confirmed=await request('/api/recording',{caseId,action:'confirm',sessionId:session.id,segments:rows});
      const detail:RecordingDetail=await confirmed.json();
      const confirmMs=performance.now()-start;
      assert.equal(detail.segments.length,n);
      const report=async()=>{
        const t=performance.now();
        const response=await request('/api/action',{action:'generateReport',caseId});
        await response.arrayBuffer();
        return +(performance.now()-t).toFixed(1);
      };
      const firstMs=await report(),repeatMs=await report();
      const receipts=database.prepare('SELECT COUNT(*) n FROM interview_extractions WHERE session_id IN (SELECT id FROM interviews WHERE case_id=?)').get(caseId)?.n;
      const files=database.prepare('SELECT version, length(pdf) bytes FROM reports WHERE case_id=?').all(caseId);
      assert.equal(receipts,n/50);
      assert.equal(files.length,1);
      assert.ok(Number(files[0].bytes)>100);
      assert.equal(database.prepare('SELECT COUNT(*) n FROM ai_usage_calls').get()?.n,0);
      console.log(JSON.stringify({mock:true,segments:n,confirmMs:+confirmMs.toFixed(1),firstMs,repeatMs,receipts,files}));
      return;
    }
    const add=database.prepare("INSERT INTO recording_chunks VALUES(?,?,'synthetic',60,?,?,?,NULL)");
    const segment=database.prepare("INSERT INTO recording_segments VALUES(?,?,?,?,?,?,?,'unclear',NULL)");
    const polling=[];
    async function measure(progress:boolean){
      const begin=performance.now();
      const response=await request('/api/recording?caseId='+caseId+(progress?'&progress=1':''));
      const bytes=await response.arrayBuffer();
      const detail:RecordingDetail=JSON.parse(new TextDecoder().decode(bytes));
      return {ms:performance.now()-begin,bytes:bytes.byteLength,detail};
    }
    for(const minutes of [5,30,120]){
      transaction(()=>{
        database.exec('DELETE FROM recording_chunks; DELETE FROM recording_segments;');
        database.prepare("UPDATE recording_sessions SET state='transcribing',duration_seconds=?,chunk_count=?,transcribed_chunks=? WHERE id=?")
          .run(minutes*60,minutes,minutes-1,session.id);
        for(let i=0;i<minutes;i++){
          add.run(session.id,i,i*60,i===minutes-1?'saved':'transcribed',null);
          if(i===minutes-1)break;
          for(let j=0;j<30;j++){
            const start=i*60+j*2, text='长期护理，每月三百美元。';
            segment.run(randomUUID(),session.id,i,start,start+2,text,text);
          }
        }
      });
      const results=[[],[]] as [number[],number[]],bytes=[0,0];
      for(let i=0;i<34;i++){
        for(const index of i%2?[1,0]:[0,1]){
          const read=await measure(!!index);
          assert.equal(read.detail.session?.transcribedChunks,minutes-1);
          if(!index)assert.equal(read.detail.segments.length,(minutes-1)*30);
          bytes[index]=read.bytes;
          if(i>=3)results[index].push(read.ms);
        }
      }
      polling.push({minutes,segments:(minutes-1)*30,...Object.fromEntries(results.map((samples,i)=>{
        samples.sort((a,b)=>a-b);
        return [i?'progress':'full',{bytes:bytes[i],medianMs:+samples[15].toFixed(4),p95Ms:+samples[29].toFixed(4)}];
      }))});
    }
    console.log(JSON.stringify({polling,samples:31}));
    const wav=encodeRecordingWav(new Int16Array(60*16000));
    const count=120;
    transaction(()=>{
      database.exec('DELETE FROM recording_chunks; DELETE FROM recording_segments;');
      database.prepare("UPDATE recording_sessions SET state='queued',duration_seconds=?,chunk_count=?,transcribed_chunks=0,expected_chunks=? WHERE id=?")
        .run(count*60,count,count,session.id);
      for(let i=0;i<count;i++)add.run(session.id,i,i*60,'saved',wav);
    });
    const status=database.prepare('SELECT state FROM recording_sessions WHERE id=?');
    const started=performance.now();
    service.startReportWorker();
    while(status.get(session.id)?.state!=='review'){
      assert.ok(performance.now()-started<100000,'Worker did not finish');
      await sleep(10);
    }
    const elapsedMs=performance.now()-started;
    const final=await measure(true);
    assert.equal(final.detail.segments.length,count);
    assert.equal(final.detail.chunks.length,count);
    assert.equal(final.detail.session?.transcribedChunks,count);
    assert.ok(final.detail.segments.every((s,i)=>s.chunkIndex===i&&s.startSeconds===i*60&&s.endSeconds===i*60+60));
    console.log(JSON.stringify({mock:true,chunks:count,elapsedMs:+elapsedMs.toFixed(1),orderedSegments:final.detail.segments.length}));
  }finally{
    // This process owns the isolated worker. Stop its timers before closing SQLite.
    const timers=globalThis as typeof globalThis & {aeconnReportWorker?:NodeJS.Timeout;aeconnReconciliationWorker?:NodeJS.Timeout};
    clearInterval(timers.aeconnReportWorker);
    clearInterval(timers.aeconnReconciliationWorker);
    database.close();
    rmSync(root,{recursive:true,force:true});
  }
}
void run().catch(error=>{console.error(error);process.exitCode=1;});
