import assert from 'node:assert/strict';
import test from 'node:test';
import { buildReviewMail, DryRunReviewMailProvider, ResendReviewMailProvider, type ReviewMailSnapshot } from '../lib/mail';

const pdf=Buffer.from('%PDF'+'.'.repeat(600));
const snapshot:ReviewMailSnapshot={idempotencyKey:'review/case-17/v2/fixed-snapshot',recipient:'reviewer@fixture.localhost',recipientVerified:true,
  caseNumber:'CASE 17',reportVersion:2,snapshotId:'fixed-snapshot',pdf,reviewUrl:'https://demo.aeconn.example/review/case-17?v=2&s=fixed-snapshot'};

test('Charles approval email is minimal, version-bound, attached, and dry-run by default',async()=>{
  const message=buildReviewMail(snapshot);
  assert.equal(message.subject,'有一份报告等您批准');
  assert.equal(message.text,'案例编号：CASE 17\n报告版本：v2\n\n查看并审批：https://demo.aeconn.example/review/case-17?v=2&s=fixed-snapshot');
  assert.equal(message.html,'<p>案例编号：CASE 17</p><p>报告版本：v2</p><p><a href="https://demo.aeconn.example/review/case-17?v=2&amp;s=fixed-snapshot">查看并审批</a></p>');
  assert.equal(message.attachment.filename,'aeconn-CASE-17-v2.pdf');
  assert.equal(Buffer.compare(Buffer.from(message.attachment.content),pdf),0);
  const provider=new DryRunReviewMailProvider();
  assert.equal(provider.preview(snapshot).label,'演示模式，邮件未寄出');
  assert.deepEqual(await provider.send(snapshot),{status:'dry_run'});
});

test('approval email rejects unverified recipients, unsafe links and invalid PDF while local preview stays usable',()=>{
  assert.doesNotThrow(()=>buildReviewMail({...snapshot,recipient:'',recipientVerified:false,reviewUrl:'http://127.0.0.1:3000/review'}));
  assert.throws(()=>buildReviewMail({...snapshot,reviewUrl:'file:///tmp/review'}),/HTTP/);
  assert.throws(()=>buildReviewMail({...snapshot,pdf:Buffer.from('not-pdf')}),/PDF/);
  assert.doesNotThrow(()=>buildReviewMail({...snapshot,reviewUrl:'http://127.0.0.1:3000/review'}));
  assert.doesNotThrow(()=>buildReviewMail({...snapshot,recipient:'preview@localhost.test',reviewUrl:'http://127.0.0.1:3000/review'}));
});

test('Resend transport sends one PDF payload with the exact idempotency key',async()=>{
  const calls:{url:string;init:RequestInit}[]=[];
  const fetcher:typeof fetch=async(input,init)=>{calls.push({url:String(input),init:init!});return new Response(JSON.stringify({id:'email-123'}),{status:200,headers:{'content-type':'application/json'}})};
  const provider=new ResendReviewMailProvider({apiKey:'secret-test-only',from:'reports@aeconn.example',fetcher});
  assert.deepEqual(await provider.send(snapshot),{status:'accepted',providerId:'email-123'});
  assert.equal(calls.length,1);assert.equal(calls[0].url,'https://api.resend.com/emails');
  const headers=new Headers(calls[0].init.headers);assert.equal(headers.get('Idempotency-Key'),snapshot.idempotencyKey);assert.equal(headers.get('Authorization'),'Bearer secret-test-only');
  assert.equal(calls[0].init.redirect,'error');
  const body=JSON.parse(String(calls[0].init.body));
  assert.deepEqual(body.to,[snapshot.recipient]);assert.equal(body.subject,'有一份报告等您批准');assert.match(body.html,/查看并审批/);assert.equal(body.attachments.length,1);
  assert.equal(Buffer.from(body.attachments[0].content,'base64').subarray(0,4).toString(),'%PDF');
});

test('Resend transport reports rejected and malformed provider responses',async()=>{
  const failed=new ResendReviewMailProvider({apiKey:'test',from:'reports@aeconn.example',fetcher:async()=>new Response('{}',{status:422})});
  assert.deepEqual(await failed.send(snapshot),{status:'failed'});
  const malformed=new ResendReviewMailProvider({apiKey:'test',from:'reports@aeconn.example',fetcher:async()=>Response.json({})});
  assert.deepEqual(await malformed.send(snapshot),{status:'unknown'});
  const unreachable=new ResendReviewMailProvider({apiKey:'test',from:'reports@aeconn.example',fetcher:async()=>{throw new Error('offline')}});
  assert.deepEqual(await unreachable.send(snapshot),{status:'unknown'});
  await assert.rejects(new ResendReviewMailProvider({apiKey:'test',from:'reports@aeconn.example',fetcher:async()=>Response.json({id:'x'})}).send({...snapshot,reviewUrl:'http://127.0.0.1:3000/review'}),/公网 HTTPS/);
  await assert.rejects(new ResendReviewMailProvider({apiKey:'test',from:'reports@aeconn.example',fetcher:async()=>Response.json({id:'x'})}).send({...snapshot,recipient:'preview@localhost.test'}),/尚未核验/);
});
