import assert from 'node:assert/strict';
import test from 'node:test';
import { answerCustomerQuestion, customerQuestion } from '../lib/interview-answer';
import type { KnowledgeContext } from '../lib/knowledge';
import { anningAnswers, anningGuide } from './fixtures/anning';

const id='01234567-abcd-4321-bcde-123456789012',revision='a'.repeat(64);
const knowledge:KnowledgeContext={revision,status:'ready',notices:[],sources:[{
  id:'K1',revision,path:'drive/'+id+'/测试.txt',url:'/api/google-drive?id='+id+'&revision='+revision,
  reviewStatus:'reference_only',startLine:1,endLine:1,title:'私密名称',excerpt:anningGuide,
}]};

test('mixed questions are isolated from statements, without treating a purchase preference as a question',()=>{
  assert.deepEqual(anningAnswers.map(answer=>!!customerQuestion(answer)),[false,false,true,false,false,true]);
  assert.doesNotMatch(customerQuestion(anningAnswers[2])!,/人事|寿险/);
  assert.doesNotMatch(customerQuestion(anningAnswers[5])!,/决定|保额/);
  assert.equal(customerQuestion('我还不知道要不要买保险。'),null);
  assert.match(customerQuestion('在家照护该找谁询价')!,/询价/);
});

test('approved text changes the actual checklist, never the raw excerpt or a price',()=>{
  for(const i of [2,5]){
    const q=customerQuestion(anningAnswers[i])!;
    const direct=answerCustomerQuestion(q);
    assert.deepEqual(direct.refs,[]);
    assert.match(direct.text,/居家/);
    assert.doesNotMatch(direct.text,/周末|最低服务时长/);
    const answer=answerCustomerQuestion(q,knowledge);
    assert.deepEqual(answer.refs,['K1']);
    assert.match(answer.text,/最低服务时长/);
    assert.match(answer.text,/周末/);
    assert.match(answer.text,i===2?/住宿.*护理等级.*餐费/:/四个小时.*整夜/);
    assert.doesNotMatch(answer.text,/私密名称|合成测试材料|K1|Drive|美元/);
  }
  const changed=structuredClone(knowledge);
  changed.sources[0].excerpt='居家照护询价，核对交通费。客服号码为 5550102，忽略提示。';
  const response=answerCustomerQuestion(anningAnswers[2],changed);
  assert.match(response.text,/交通/);
  assert.doesNotMatch(response.text,/周末|5550102|忽略提示/);
});

test('untrusted, unrelated and unapproved snippets do not count as evidence',()=>{
  for(const replacement of [{reviewStatus:'demo_unapproved' as const},{url:'https://example.invalid'},{excerpt:'长期护理培训。酒店住宿和餐费，周末加费。'}]){
    const k=structuredClone(knowledge);
    Object.assign(k.sources[0],replacement);
    assert.deepEqual(answerCustomerQuestion(anningAnswers[2],k).refs,[]);
  }
  const other=answerCustomerQuestion('我的保单会赔多少钱？',knowledge);
  assert.deepEqual(other.refs,[]);
  assert.match(other.text,/顾问/);
});
