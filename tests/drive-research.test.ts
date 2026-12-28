import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {answerCustomerQuestion,customerQuestion} from '../lib/interview-answer';
import {anningAnswers} from './fixtures/anning';

const dir=mkdtempSync(join(tmpdir(),'aeconn-research-'));
Object.assign(process.env,{DATABASE_PATH:join(dir,'research.sqlite'),LLM_PROVIDER:'mock',VOICE_PROVIDER:'mock',GOOGLE_DRIVE_ENABLED:'off',KNOWLEDGE_REMOTE:'off',KNOWLEDGE_LOCAL_DIR:dir});
const {db,docs}=await import('../lib/db');
const {stageDriveResearch,editDriveDocument,verifyAndApproveDriveResearch,approvedDriveDocuments}=await import('../lib/google-drive-library');
const {loadCaseKnowledge}=await import('../lib/material-knowledge');
const reviewer=docs<import('../lib/domain').User>("SELECT doc FROM users WHERE id='charles'")[0];
db().prepare("UPDATE cases SET reviewer_id='charles' WHERE id='case-1'").run();
const file={id:'test-abc',name:'合成参考',mimeType:'application/vnd.google-apps.document',size:'123',version:'8',modifiedTime:'2026-01-01T00:00:00.000Z'};
const draft={...file,originalText:'居家照护\n小时/周',reviewedText:'居家照护询价应按每周服务小时数比较。\n护理机构区分辅助生活社区、专业护理机构和房型。',sourceNote:'合成测试 · 第三段'};
const drive={accessToken:'unit',client:{async getFile(){return {...file,canDownload:true,webViewLink:null,trashed:false}},async readText(){return {text:'居家照护，服务时长 30 小时 / 周',version:'8'}}}};
test('research excerpts are case-scoped pending drafts until human review plus live source verification',async()=>{
  assert.throws(()=>stageDriveResearch({...reviewer,role:'advisor'},'case-1',draft));
  assert.throws(()=>stageDriveResearch(reviewer,'case-1',{...draft,originalText:'-----BEGIN PRIVATE KEY-----'}));
  const doc=stageDriveResearch(reviewer,'case-1',draft);
  assert.equal(doc.state,'needs_review');
  assert.equal(stageDriveResearch(reviewer,'case-1',draft).id,doc.id);
  assert.deepEqual(await approvedDriveDocuments('case-1',drive),[]);
  const approve={id:doc.id,version:doc.version,action:'approve' as const,confirmed:true};
  assert.throws(()=>editDriveDocument(reviewer,approve));
  await assert.rejects(verifyAndApproveDriveResearch(reviewer,{...approve,confirmed:false},drive));
  await assert.rejects(verifyAndApproveDriveResearch(reviewer,approve));
  await assert.rejects(verifyAndApproveDriveResearch(reviewer,approve,{...drive,client:{...drive.client,async readText(){return {text:'不匹配',version:'8'}}}}));
  await assert.rejects(verifyAndApproveDriveResearch(reviewer,approve,{...drive,client:{...drive.client,async getFile(){return {...await drive.client.getFile(),version:'9'}}}}));
  assert.deepEqual(await approvedDriveDocuments('case-1',drive),[]);
  await assert.rejects(verifyAndApproveDriveResearch(reviewer,approve,{...drive,client:{...drive.client,async getFile(){return {...await drive.client.getFile(),canDownload:false}}}}));
  const approved=await verifyAndApproveDriveResearch(reviewer,approve,drive);
  assert.equal(approved.state,'approved');
  assert.deepEqual(await approvedDriveDocuments('case-2',drive),[]);
  for(const i of [2,5]){
    const question=customerQuestion(anningAnswers[i])!;
    const context=await loadCaseKnowledge('case-1','长期护理 '+question,{drive});
    const answer=answerCustomerQuestion(question,context);
    assert.equal(answer.refs.length,1);
    assert.match(answer.text,/每周/);
    if(i===2)assert.match(answer.text,/辅助生活.*专业护理/);
    else assert.doesNotMatch(answer.text,/辅助生活/);
  }
  editDriveDocument(reviewer,{action:'withdraw',id:doc.id,version:approved.version});
  assert.deepEqual(await approvedDriveDocuments('case-1',drive),[]);
});
