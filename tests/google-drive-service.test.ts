import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import type { Bootstrap } from '../lib/domain';

const root=mkdtempSync(join(tmpdir(),'aeconn-drive-service-'));
Object.assign(process.env,{
  DATABASE_PATH:join(root,'test.sqlite'),KNOWLEDGE_REMOTE:'off',KNOWLEDGE_LOCAL_DIR:root,
  DEMO_PASSWORD:'AeconnDemo!2026',LLM_PROVIDER:'mock',VOICE_PROVIDER:'mock',RECORDING_PROVIDER:'mock',MAIL_MODE:'dry_run',
  AI_CASE_BUDGET_USD:'8',AI_DAILY_BUDGET_USD:'40',AI_MONTHLY_BUDGET_USD:'160',GOOGLE_DRIVE_ENABLED:'off',
  SHARED_LIVE_CONFIG_PATH:join(root,'shared-live.json'),
});
const service=await import('../lib/service');
const shared=await import('../lib/shared-live-access');

class Browser {
  cookie='';csrf='';
  async refresh(){const response=service.bootstrap(new Request('http://localhost/api/bootstrap',{headers:{cookie:this.cookie}}));this.cookie=response.headers.get('set-cookie')?.split(';')[0]??this.cookie;const value=await response.json() as Bootstrap;this.csrf=value.csrf;return value;}
  async action(input:Record<string,unknown>){let response:Response;try{response=await service.action(new Request('http://localhost/api/action',{method:'POST',headers:{cookie:this.cookie,origin:'http://localhost','content-type':'application/json','x-csrf-token':this.csrf},body:JSON.stringify(input)}));}catch(error){response=service.errorResponse(error);}this.cookie=response.headers.get('set-cookie')?.split(';')[0]??this.cookie;return response;}
  async login(email='charles@aeconn.example'){await this.refresh();assert.equal((await this.action({action:'login',email,password:'AeconnDemo!2026'})).status,200);await this.refresh();return this;}
  async drive(options:{method?:string;query?:string;body?:string|Record<string,unknown>;headers?:Record<string,string>}={}){
    const method=options.method??(options.body===undefined?'GET':'POST');
    const body=typeof options.body==='string'?options.body:options.body===undefined?undefined:JSON.stringify(options.body);
    const headers={cookie:this.cookie,origin:'http://localhost','content-type':'application/json','x-csrf-token':this.csrf,...options.headers};
    try{return await service.googleDriveRequest(new Request(`http://localhost/api/google-drive${options.query??''}`,{method,headers,body}));}
    catch(error){return service.errorResponse(error);}
  }
}

test('Drive service is reviewer-only and disabled status does not touch the credential vault',async()=>{
  assert.equal((await new Browser().drive()).status,401);
  for(const email of ['advisor1@aeconn.example','admin@aeconn.example']){
    const denied=await new Browser().login(email);assert.equal((await denied.drive()).status,403);
  }
  const reviewer=await new Browser().login();
  const response=await reviewer.drive();assert.equal(response.status,200);
  const value=await response.json() as {connection:unknown;items:unknown[]};
  assert.deepEqual(value,{connection:{configured:false,connected:false,needsReconnect:false},items:[]});

  let network=0;const originalFetch=globalThis.fetch;
  globalThis.fetch=(async()=>{network+=1;throw new Error('network forbidden');}) as typeof fetch;
  try{
    const catalog=await reviewer.drive({query:'?catalog=1'});assert.equal(catalog.status,503);assert.match(String((await catalog.json()).error),/尚未启用|授权/);assert.equal(network,0);
  }finally{globalThis.fetch=originalFetch;}
});

test('Drive mutations enforce origin, CSRF, client mode, shared mode and public gateway isolation',async()=>{
  const reviewer=await new Browser().login();
  const mutation={action:'save',id:'missing',version:1,reviewedText:'合成资料'};
  assert.equal((await reviewer.drive({body:mutation,headers:{'x-csrf-token':'bad'}})).status,403);
  assert.equal((await reviewer.drive({body:mutation,headers:{origin:'https://evil.example'}})).status,403);

  const advisor=await new Browser().login('advisor1@aeconn.example');
  assert.equal((await advisor.action({action:'enterClient',caseId:'case-3'})).status,200);await advisor.refresh();
  assert.equal((await advisor.drive()).status,403);assert.equal((await advisor.drive({body:mutation})).status,403);

  const previousShare=process.env.SHARE_DEMO_MODE;process.env.SHARE_DEMO_MODE='mock';
  try{assert.equal((await reviewer.drive()).status,403);}finally{if(previousShare===undefined)delete process.env.SHARE_DEMO_MODE;else process.env.SHARE_DEMO_MODE=previousShare;}

  const config={enabled:true as const,runId:randomUUID().replaceAll('-',''),origin:'https://public.example.test',port:3003,testerUserIds:['advisor-public'],expiresAt:new Date(Date.now()+60_000).toISOString()};
  shared.writeSharedLiveConfig(config);const headers=new Headers({cookie:reviewer.cookie});shared.stampSharedLiveMarker(headers,config);
  let publicResponse:Response;try{publicResponse=await service.googleDriveRequest(new Request('http://localhost/api/google-drive',{headers}));}catch(error){publicResponse=service.errorResponse(error);}
  assert.equal(publicResponse.status,403);
});

test('Drive service bounds JSON bodies and rejects malformed actions and versions with safe errors',async()=>{
  const reviewer=await new Browser().login();
  let response=await reviewer.drive({body:'{'});assert.equal(response.status,400);assert.equal((await response.json()).error,'请求格式错误。');
  response=await reviewer.drive({body:'x'.repeat(100_001)});assert.equal(response.status,413);assert.match(String((await response.json()).error),/请求过长/);
  response=await reviewer.drive({body:{action:'unknown'}});assert.equal(response.status,400);assert.equal((await response.json()).error,'资料操作无效。');
  response=await reviewer.drive({body:{action:'save',id:'missing',version:0,reviewedText:'合成资料'}});assert.equal(response.status,400);assert.equal((await response.json()).error,'资料版本无效。');
  response=await reviewer.drive({body:{action:'save',id:'missing',version:1,reviewedText:'合成资料'}});assert.equal(response.status,404);assert.equal((await response.json()).error,'Drive 资料不存在。');
  response=await reviewer.drive({method:'PUT'});assert.equal(response.status,405);assert.equal((await response.json()).error,'请求方法不支持。');
});
