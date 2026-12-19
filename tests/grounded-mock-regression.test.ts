import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {parseGroundedAnswer} from '../lib/interview';
import type {ProfileField,ReportContent} from '../lib/domain';

const root=mkdtempSync(join(tmpdir(),'aeconn-grounded-regression-'));
Object.assign(process.env,{DATABASE_PATH:join(root,'test.sqlite'),KNOWLEDGE_LOCAL_DIR:root,KNOWLEDGE_REMOTE:'off',GOOGLE_DRIVE_ENABLED:'off',DEMO_PASSWORD:'AeconnDemo!2026',LLM_PROVIDER:'mock',VOICE_PROVIDER:'mock',RECORDING_PROVIDER:'mock',MAIL_MODE:'dry_run',AI_CASE_BUDGET_USD:'8',AI_DAILY_BUDGET_USD:'40',AI_MONTHLY_BUDGET_USD:'160'});

test('named unknown/refused arrangements are null, while unknown policy details preserve known coverage',()=>{
  for(const [key,text,status] of [
    ['existing_ltc','照护安排还不知道。','unknown'],
    ['existing_ltc','长期护理保险我不清楚。','unknown'],
    ['existing_life','人寿保险不方便透露。','declined'],
    ['budget','预算不方便透露。','declined'],
  ]){const f=parseGroundedAnswer(key,text,'a');assert.equal(f?.factStatus,status,text);assert.equal(f?.value,null);}
  const known=parseGroundedAnswer('existing_life','我有人寿保险，但是保额不知道。','a');
  assert.equal(known?.factStatus,'reported_unverified');assert.match(String(known?.value),/有人寿保险/);
  assert.notEqual(parseGroundedAnswer('care','我希望在家照护，预算不知道。','a')?.factStatus,'unknown');
});

test('same audited mock conversation persists supported fields through report without inventing existing care',async()=>{
  const s=await import('../lib/service');const {db,docs}=await import('../lib/db');
  let cookie='',csrf='';
  async function refresh(){const r=s.bootstrap(new Request('http://localhost/api/bootstrap',{headers:{cookie}}));cookie=r.headers.get('set-cookie')?.split(';')[0]??cookie;const d=await r.json();csrf=d.csrf;return d;}
  async function act(input:Record<string,unknown>){const r=await s.action(new Request('http://localhost/api/action',{method:'POST',headers:{cookie,origin:'http://localhost','content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify(input)}));cookie=r.headers.get('set-cookie')?.split(';')[0]??cookie;assert.equal(r.status,200);const d=await r.json();await refresh();return d;}
  await refresh();await act({action:'login',email:'advisor1@aeconn.example',password:'AeconnDemo!2026'});
  const {caseId}=await act({action:'createClient',name:'资料应用审查（合成）',birthday:'1980-01-01',gender:'男性',phone:'+1 555 123 4567',email:'audit@example.invalid',maritalStatus:'已婚',state:'CA',language:'中文'});
  await act({action:'enterClient',caseId});await act({action:'chooseEntry',entry:'ltc'});
  await act({action:'message',text:'我想准备长期护理保障。明年开始。预算500美元每月。如果以后需要照护，我希望回国养老。',eventId:'audit-answer-0'});
  await act({action:'message',text:'照护安排还不知道。',eventId:'audit-answer-1'});
  await act({action:'message',text:'预算不方便透露。',eventId:'audit-answer-2'});
  await act({action:'end'});await s.processReportJobs();
  const facts=docs<ProfileField>('SELECT doc FROM profile_fields WHERE case_id=?',caseId);const map=new Map(facts.map(f=>[f.key,f]));
  assert.equal(map.get('existing_ltc')?.factStatus,'unknown');assert.equal(map.get('existing_ltc')?.value,null);
  assert.equal(map.get('budget')?.value,500,'subsequent refusal must not erase a known amount');
  assert.equal(map.get('budget')?.currency,'USD');assert.equal(map.get('budget')?.period,'month');
  assert.match(String(map.get('horizon')?.value),/明年/);assert.match(String(map.get('care')?.value),/回国养老/);
  assert(facts.every(f=>f.sourceMessageIds.length>0&&f.factStatus!=='confirmed'));
  const report=docs<ReportContent>('SELECT doc FROM reports WHERE case_id=?',caseId)[0];assert(report);
  const text=report.sections.map(s=>s.body).join('\n');assert.doesNotMatch(text,/已陈述存在照护安排/);assert.match(text,/500/);assert.match(text,/明年/);assert.match(text,/回国养老/);
  assert.doesNotMatch(report.sections[3].body,/待补充：目标时间/);
  assert.equal(db().prepare('SELECT count(*) n FROM ai_usage_calls').get()!.n,0);
});

test('mock multi-field grounding protects confirmed facts, ambiguous money and conflict provenance',async()=>{
  const {collectMockFacts}=await import('../lib/interview');
  const msg=(text:string,id='a')=>({id,caseId:'synthetic',sessionId:'s',eventId:id,turnId:id,role:'user' as const,text,final:true,interrupted:false,createdAt:'2026-12-11T00:00:00Z'});
  const initial=collectMockFacts(msg('我想准备长期护理保障。明年开始。预算500美元每月。如果以后需要照护，我希望回国养老。'),'goal',[]);
  const byKey=new Map(initial.map(f=>[f.key,f]));
  assert.equal(byKey.get('goal')?.factStatus,'reported_unverified');
  assert.equal(byKey.get('goal')?.value,'我想准备长期护理保障');
  assert.equal(byKey.get('budget')?.value,500);
  assert(!initial.some(f=>f.key==='existing_ltc'),'wanting coverage does not establish existing coverage');
  const budget=byKey.get('budget')!;
  assert.deepEqual(collectMockFacts(msg('预算不知道。','b'),null,[budget]),[]);
  assert.deepEqual(collectMockFacts(msg('预算800美元每月。','b'),null,[{...budget,factStatus:'confirmed',confirmedBy:'advisor',confirmedAt:'2026-12-11'}]),[]);
  const conflict=collectMockFacts(msg('预算800美元每月。','b'),null,[budget])[0];
  assert.equal(conflict.factStatus,'conflicting');assert.deepEqual(conflict.sourceMessageIds,['a','b']);
  assert.equal(collectMockFacts(msg('预算900美元每月。','c'),null,[conflict])[0]?.factStatus,'conflicting');
  const clarified=collectMockFacts(msg('更正，预算900美元每月。','d'),null,[conflict])[0];assert.equal(clarified?.value,900);
  for(const text of ['预算500','预算500美元每月，800美元每年','预算500美元每月吗？'])assert(!collectMockFacts(msg(text),null,[]).some(f=>f.key==='budget'),text);
  assert.deepEqual(collectMockFacts({...msg('预算500美元每月。'),final:false},null,[]),[]);
  assert.deepEqual(collectMockFacts({...msg('预算500美元每月。'),source:'advisor'},null,[]),[]);
  assert(!collectMockFacts(msg('我有人寿保险，但是保额不知道。'),null,[]).some(f=>f.key==='existing_life'&&f.factStatus==='unknown'));
});

test('partial policy uncertainty, complementary care and unrelated confirmation keep their exact scope',async()=>{
  const {collectMockFacts}=await import('../lib/interview');
  const msg=(text:string,id='b')=>({id,caseId:'synthetic',sessionId:'s',eventId:id,turnId:id,role:'user' as const,text,final:true,interrupted:false,createdAt:'2026-12-11T00:00:00Z'});
  assert.equal(parseGroundedAnswer('existing_ltc','长期护理保险的条款不知道','a')?.factStatus,'unknown');
  const care=collectMockFacts(msg('我希望在家养老，也希望家人协助。'),null,[]).find(f=>f.key==='care');
  assert.equal(care?.factStatus,'reported_unverified');assert.equal(care?.value,'我希望在家养老，也希望家人协助');
  const text='我希望在家养老（由家人照顾）。';const facts=collectMockFacts(msg(text),null,[]);
  assert(!facts.some(f=>f.key==='dependents'));assert(facts.every(f=>typeof f.value!=='string'||text.includes(f.value)));
  const budget=parseGroundedAnswer('budget','预算500美元每月。','a')!;
  const update=collectMockFacts(msg('我确认想在家养老。预算800美元每月。'),null,[budget]).find(f=>f.key==='budget');
  assert.equal(update?.factStatus,'conflicting');assert.deepEqual(update?.sourceMessageIds,['a','b']);
});

test('colloquial family goal is reused without asking the goal again',async()=>{
  const {buildInterviewContext,nextInterviewTurn}=await import('../lib/interview');
  const text='就是怕我哪天不在了，家里两个娃没钱念书。';
  const input={entry:'life' as const,facts:[],messages:[{id:'a',caseId:'synthetic',sessionId:'s',eventId:'a',turnId:'a',role:'user' as const,text,final:true,interrupted:false,createdAt:'2026-12-11T00:00:00Z'}]};
  assert(buildInterviewContext(input).answeredTopics.includes('goal'));
  assert.doesNotMatch(nextInterviewTurn(input).reply,/这次最想先解决什么/);
});

test('complementary care across two sentences is one exact sourced statement',async()=>{
  const {collectMockFacts}=await import('../lib/interview');const text='我希望在家养老。也希望家人协助。';
  const message={id:'a',caseId:'synthetic',sessionId:'s',eventId:'a',turnId:'a',role:'user' as const,text,final:true,interrupted:false,createdAt:'2026-12-11T00:00:00Z'};
  const care=collectMockFacts(message,null,[]).find(f=>f.key==='care');
  assert.equal(care?.factStatus,'reported_unverified');assert.equal(care?.value,'我希望在家养老。也希望家人协助');assert.deepEqual(care?.sourceMessageIds,['a']);
});
