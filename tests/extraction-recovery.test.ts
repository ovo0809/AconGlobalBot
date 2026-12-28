import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import type {Bootstrap} from '../lib/domain';

process.env.DATABASE_PATH=join(mkdtempSync(join(tmpdir(),'aeconn-extraction-recovery-')),'test.sqlite');
process.env.DEMO_PASSWORD='AeconnDemo!2026';
process.env.MAIL_MODE='dry_run';
process.env.LLM_PROVIDER='mock';
process.env.VOICE_PROVIDER='mock';
delete process.env.OPENAI_API_KEY;
delete process.env.OPENAI_MODEL;

const servicePromise=import('../lib/service');
const origin='http://localhost';
const usage={input_tokens:2000,output_tokens:100,total_tokens:2100,input_tokens_details:{cached_tokens:500},output_tokens_details:{reasoning_tokens:0}};

async function safeAction(request:Request){
  const service=await servicePromise;
  try{return await service.action(request)}catch(error){return service.errorResponse(error)}
}

async function safeBootstrap(request:Request){
  const service=await servicePromise;
  try{return service.bootstrap(request)}catch(error){return service.errorResponse(error)}
}

class BrowserSession {
  cookie='';
  csrf='';

  async bootstrap(caseId?:string):Promise<Bootstrap>{
    const response=await safeBootstrap(new Request(`${origin}/api/bootstrap${caseId?`?caseId=${encodeURIComponent(caseId)}`:''}`,{headers:this.cookie?{cookie:this.cookie}:undefined}));
    const next=response.headers.get('set-cookie')?.split(';',1)[0];if(next)this.cookie=next;
    const data=await response.json() as Bootstrap;assert.equal(response.status,200);
    this.csrf=data.csrf;return data;
  }

  async action(input:Record<string,unknown>){
    const response=await safeAction(new Request(`${origin}/api/action`,{method:'POST',headers:{'content-type':'application/json',cookie:this.cookie,'x-csrf-token':this.csrf,origin},body:JSON.stringify(input)}));
    const next=response.headers.get('set-cookie')?.split(';',1)[0];if(next)this.cookie=next;
    return {response,data:await response.json() as Record<string,unknown>};
  }

  async login(){
    await this.bootstrap();
    const result=await this.action({action:'login',email:'advisor1@aeconn.example',password:'AeconnDemo!2026'});
    assert.equal(result.response.status,200,JSON.stringify(result.data));await this.bootstrap();
  }
}

let serial=0;
async function startSyntheticConversation(advisor:BrowserSession,label:string){
  serial++;
  const created=await advisor.action({action:'createClient',name:`截断 JSON ${label}`,birthday:'1988-04-12',gender:'不指定',phone:`+12025550${String(200+serial)}`,email:`shape-${serial}@example.invalid`,maritalStatus:'已婚',state:'CA',language:'普通话'});
  assert.equal(created.response.status,200,JSON.stringify(created.data));const caseId=String(created.data.caseId);
  assert.equal((await advisor.action({action:'enterClient',caseId})).response.status,200);
  assert.equal((await advisor.action({action:'chooseEntry',caseId,entry:'life'})).response.status,200);
  const message=await advisor.action({action:'message',caseId,text:'我想先保障家人。',eventId:`shape-${serial}`});
  assert.equal(message.response.status,200,JSON.stringify(message.data));
  const before=await advisor.bootstrap();
  return {caseId,userMessages:before.messages.filter(item=>item.role==='user').map(item=>({id:item.id,text:item.text,eventId:item.eventId}))};
}

function completed(text:string,id:string){
  return new Response(JSON.stringify({id,usage,status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]}));
}

function validExtraction(){return JSON.stringify({reply:'访谈已保存。',knowledgeRefs:[],facts:[]})}
function validReport(){return JSON.stringify({analyses:['life','annuity','ltc','disability_income'].map(category=>({category,status:'insufficient_information',evidenceRefs:[],knowledgeRefs:[],reasonSummary:'当前资料不足，等待人工复核。',missingFields:['现有安排'],constraints:[],nextQuestions:[]}))})}

test('one truncated final extraction retries once, revalidates, and completes the report job',async t=>{
  const advisor=new BrowserSession();await advisor.login();const {caseId,userMessages}=await startSyntheticConversation(advisor,'恢复');
  process.env.LLM_PROVIDER='openai';process.env.OPENAI_API_KEY='synthetic-key';process.env.OPENAI_MODEL='gpt-6-luna';
  t.after(()=>{process.env.LLM_PROVIDER='mock';delete process.env.OPENAI_API_KEY;delete process.env.OPENAI_MODEL;});
  const network=t.mock.method(globalThis,'fetch',async(_url:unknown,options:RequestInit)=>{
    const request=JSON.parse(String(options.body));const name=request.text.format.name as string;const call=network.mock.callCount();
    if(name==='aeconn_extraction')return completed(call===0?'{"reply":"访谈已保存。","facts":[':validExtraction(),`recover-${call}`);
    assert.equal(name,'aeconn_report');return completed(validReport(),`recover-${call}`);
  });
  assert.equal((await advisor.action({action:'end',caseId})).response.status,200);
  await (await servicePromise).processReportJobs();
  const state=await advisor.bootstrap(caseId);
  assert.equal(state.reportJob?.status,'ready');assert.equal(state.reports.length,1);
  assert.deepEqual(state.messages.filter(item=>item.role==='user').map(item=>({id:item.id,text:item.text,eventId:item.eventId})),userMessages);
  assert.equal(network.mock.callCount(),3,'one malformed extraction, one successful retry, then one report request');
});

test('two truncated final extraction responses fail the report job without a third call or data loss',async t=>{
  const advisor=new BrowserSession();await advisor.login();const {caseId,userMessages}=await startSyntheticConversation(advisor,'连续失败');
  process.env.LLM_PROVIDER='openai';process.env.OPENAI_API_KEY='synthetic-key';process.env.OPENAI_MODEL='gpt-6-luna';
  t.after(()=>{process.env.LLM_PROVIDER='mock';delete process.env.OPENAI_API_KEY;delete process.env.OPENAI_MODEL;});
  const network=t.mock.method(globalThis,'fetch',async()=>completed('{"reply":"访谈已保存。","facts":[','double-truncated'));
  assert.equal((await advisor.action({action:'end',caseId})).response.status,200);
  await (await servicePromise).processReportJobs();
  const state=await advisor.bootstrap(caseId);
  assert.equal(state.reportJob?.status,'failed');
  assert.equal(state.reportJob?.error,'事实提取未通过来源校验，原对话已保存；请核对后重试。');
  assert.equal(state.reports.length,0);assert.equal(state.notifications.length,0);
  assert.deepEqual(state.messages.filter(item=>item.role==='user').map(item=>({id:item.id,text:item.text,eventId:item.eventId})),userMessages);
  assert.equal(network.mock.callCount(),2,'the failed extraction has exactly one retry and never reaches report analysis');
  const {db,unpack}=await import('../lib/db');
  const row=db().prepare("SELECT metadata FROM audit_events WHERE case_id=? AND action='report.background_failed' ORDER BY rowid DESC LIMIT 1").get(caseId);
  assert.deepEqual(unpack<Record<string,string>>(row!.metadata),{failureCode:'AI_EXTRACTION_VALIDATION',category:'output_shape'});
});
