import assert from 'node:assert/strict';
import test from 'node:test';
import type { AnalysisItem, Client, Message, ProfileField, ReportInput, User } from '../lib/domain';
import type { KnowledgeContext } from '../lib/knowledge';
import { analyzeDemo, buildReport, renderPdf } from '../lib/report';
import { anningAnswers } from './fixtures/anning';

const createdAt = '2026-12-22T20:00:00.000Z';
const knowledgeRevision = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const driveId = '01234567-abcd-4321-bcde-123456789012';

function userMessage(index: number): Message {
  return {
    id: `anning-user-${index + 1}`, caseId: 'anning-case', sessionId: 'anning-session',
    turnId: `anning-turn-${index + 1}`, eventId: `anning-user-event-${index + 1}`,
    role: 'user', text: anningAnswers[index], final: true, interrupted: false,
    createdAt, source: 'synthetic',
  };
}

function fact(key: string, value: string | number | null, sourceIndex: number, options: Partial<ProfileField> = {}): ProfileField {
  return {
    key, value, currency: null, period: null, factStatus: 'reported_unverified',
    sourceMessageIds: [`anning-user-${sourceIndex}`], confirmedBy: null, confirmedAt: null,
    ...options,
  };
}

function input(): ReportInput {
  const owner: User = {id:'advisor-charles',name:'Charles',email:'charles@example.invalid',role:'advisor',orgId:'org-1',emailVerified:true};
  const client: Client = {id:'anning-client',name:'安宁（合成）',birthday:'1972-01-01',gender:'女性',phone:'+1-555-0100',email:'anning@example.invalid',maritalStatus:'已婚',state:'CA',language:'中文',ownerAgentId:owner.id,consentStatus:'synthetic',createdAt};
  const knowledge: KnowledgeContext = {
    revision: knowledgeRevision, status: 'ready', notices: [],
    sources: [{
      id: 'drive:private-material-42', title: '长期护理费用核对清单',
      path: `drive/${driveId}/customer-secret-filename.txt`, url: `/api/google-drive?id=${driveId}&revision=${knowledgeRevision}#L14-L18`,
      revision: knowledgeRevision, startLine: 14, endLine: 18,
      excerpt: '居家照护应核对时薪、最低工时、夜间与周末加价；机构应核对月费和额外照护费。',
      reviewStatus: 'reference_only',
    }],
  };
  const users = anningAnswers.map((_, index) => userMessage(index));
  const answered: Message = {
    id:'anning-assistant-3',caseId:'anning-case',sessionId:'anning-session',turnId:'anning-turn-3-answer',eventId:'anning-assistant-event-3',
    role:'assistant',text:'做预算时，居家照护可先核对时薪、最低工时和夜间加价；护理机构则核对基础月费及额外照护费。具体金额请向当地持牌机构询价。',
    final:true,interrupted:false,createdAt,source:'synthetic',knowledge,
    knowledgeRefs:['drive:private-material-42'],
  };
  const messages = [...users.slice(0,3),answered,...users.slice(3)];
  const facts: ProfileField[] = [
    fact('goal','为自己准备长期护理，避免女儿辞职照护并减轻先生压力',1),
    fact('care','优先在家照护；白天请人，夜间需要持续照护时考虑附近护理机构',2),
    fact('existing_ltc','没有长期护理保险，也未专门储备护理费',3),
    fact('employment','全职从事人事工作',3),
    fact('income',5200,4,{currency:'USD',period:'month'}),
    fact('expenses',6500,4,{currency:'USD',period:'month'}),
    fact('budget',300,4,{currency:'USD',period:'month'}),
    fact('horizon','2027年1月',5),
    fact('retirement','计划65岁退休，主要依靠夫妻退休账户和社安收入',5),
    fact('debt',180000,5,{currency:'USD',period:'once'}),
    fact('reserve',40000,5,{currency:'USD',period:'once'}),
    fact('liquidity','4万美元应急储备须随时可取，不能用于购买保险',5),
    fact('assets',60000,5,{currency:'USD',period:'once'}),
    fact('dependents','没有需要长期供养的人',6),
    fact('existing_life','雇主团体人寿保险，保额10万美元',6),
    fact('existing_di','雇主短期伤残保险，可补一部分工资',6),
    fact('state','CA',2),
  ];
  const analyses: AnalysisItem[] = analyzeDemo(facts);
  return {
    client,owner,caseRecord:{id:'anning-case',clientId:client.id,ownerAgentId:owner.id,status:'report_ready',entry:'ltc',createdAt,updatedAt:createdAt,assignedReviewerId:'charles-reviewer',reportVersion:1},
    version:1,snapshotId:'anning-snapshot',reviewStatus:'draft',createdAt,facts,messages,analyses,
    incompleteTranscript:false,provider:'mock:demo-rules',knowledge,
  };
}

test('安宁报告区分已回应和待顾问跟进的问题，并只显示实际使用的稳定资料来源', async () => {
  const reportInput = input();
  const original = JSON.stringify(reportInput);
  const report = buildReport(reportInput);
  const questionSection = report.sections[4].body;
  const handoffSection = report.sections[5].body;

  assert.match(questionSection,/居家照护.*护理机构.*额外照护费/);
  assert.match(questionSection,/访谈中已回应/);
  assert.match(questionSection,/Google Drive 已复核资料 1/);
  assert.doesNotMatch(questionSection,/版本 a{12}|第 14–18 行/);
  assert.match(questionSection,/每天.*四个小时.*整夜.*询价/);
  assert.match(questionSection,/报告整理时找到已复核参考/);
  assert.match(questionSection,/报告整理时找到已复核参考.*四个小时.*居家照护服务商.*整夜/);
  assert.match(questionSection,/待顾问确认/);
  assert.match(handoffSection,/客户待回应问题/);
  assert.match(handoffSection,/询价/);
  assert.doesNotMatch(handoffSection,/。；|购买意向：购买意向/);
  assert.match(handoffSection,/家庭照护压力.*女儿辞职/s);
  assert.match(handoffSection,/资金边界.*动用退休储蓄.*不包括房子/s);
  assert.match(handoffSection,/购买意向.*还没决定要不要买保险/s);

  assert.doesNotMatch(report.sections[3].body,/待补充：(收入|家庭责任|现有照护安排|预算|流动性偏好)/);
  assert.doesNotMatch(report.fullText,new RegExp(`drive:private-material-42|${driveId}|customer-secret-filename|api/google-drive|长期护理费用核对清单`));
  assert.deepEqual(report.citedDrive,[{label:'资料 1',revision:knowledgeRevision}]);
  assert.doesNotMatch(report.fullText,/居家照护应核对时薪/,'资料原文不应直接进入给顾问的报告正文');
  assert.match(report.fullText,/访谈问答及报告整理使用的已复核参考资料/);
  assert.doesNotMatch(report.sections[2].body,/资料 1/,'访谈问答来源不能冒充四类方向分析引用');
  assert.equal(JSON.stringify(reportInput),original,'生成报告不得改写输入快照');

  reportInput.messages[3].knowledge!.sources[0].title = '后来修改';
  reportInput.messages[3].knowledgeRefs![0] = 'later-change';
  assert.doesNotMatch(JSON.stringify(report.sourceReferences),/后来修改|later-change/,'保存的访谈来源快照必须独立于后续输入修改');

  const pdf = await renderPdf(report);
  assert.equal(pdf.subarray(0,4).toString(),'%PDF');
  assert.ok(pdf.length>50_000);
});

test('上传资料在询价引用中保留类别，但不误标 Drive 或展示私有版本号',()=>{
  const reportInput=input();
  for(const knowledge of [reportInput.knowledge,...reportInput.messages.map(m=>m.knowledge)]){
    for(const source of knowledge?.sources??[]){
      source.path=source.path.replace('drive/','uploads/');
      source.url=source.url.replace('google-drive','materials');
    }
  }
  const report=buildReport(reportInput);
  assert.match(report.sections[4].body,/已复核上传资料 1/);
  assert.doesNotMatch(report.sections[4].body,/Google Drive|版本 a{12}|第 14–18 行/);
  assert.deepEqual(report.citedDrive,[]);
});
