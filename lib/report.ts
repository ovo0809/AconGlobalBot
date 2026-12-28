import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { messageSource, type AnalysisItem, type Category, type Client, type DemandStatus, type Message, type ProfileField, type ReportContent, type ReportInput } from './domain';
import { demandStatusLabels, factLabel, factLabels, factStatusLabels, formatFactValue, reviewStatusLabel } from './report-labels';
import type { KnowledgeContext, KnowledgeSource } from './knowledge';
import { answerCustomerQuestion, customerQuestion } from './interview-answer';
import { safeDriveSourceUrl, safeKnowledgeUrl, safeMaterialSourceUrl } from './knowledge-public';
import { buildReportWritingBrief, prioritizeReportQuestions, reviewReportDraft } from './report-editorial';

const CATEGORIES: Category[] = ['life', 'annuity', 'ltc', 'disability_income'];
const STATUSES: DemandStatus[] = ['priority_discussion', 'secondary_discussion', 'defer', 'insufficient_information', 'review_existing'];
const MONEY_KEYS = new Set(['income', 'expenses', 'debt', 'reserve', 'assets', 'budget']);
const PERIODS = new Set(['month', 'year', 'once']);
const RULE_VERSION = 'demo_unapproved/1.0';
export const REPORT_FORMAT_VERSION = 'company-readable/8';
const FONT_PATH = path.join(process.cwd(), 'public', 'fonts', 'NotoSansCJKsc-Regular.otf');

const categoryLabel: Record<Category, string> = { life: '人寿', annuity: '年金／退休收入', ltc: '长期护理', disability_income: '伤残收入保障' };

const factMap = (facts: ProfileField[]) => new Map(facts.map((fact) => [fact.key, fact]));
const usable = (fact: ProfileField | undefined): fact is ProfileField => Boolean(fact && (fact.factStatus === 'confirmed' || fact.factStatus === 'reported_unverified') && fact.value !== null && fact.value !== '');

const coverageNames = {
  existing_life: '(?:人寿|人壽|寿险|壽險)(?:保险|保險|保障)?',
  existing_ltc: '(?:长期护理|长期照护|長期護理|長期照護|照护|护理)(?:保险|保險|保障|安排)?',
  existing_di: '(?:伤残(?:收入)?|傷殘(?:收入)?|失能(?:收入)?|收入中断|收入保障)(?:保险|保險|保障)?',
} as const;

/** A usable sourced statement may describe absence, not an existing policy. */
function coverageState(fact: ProfileField | undefined, key: keyof typeof coverageNames): 'present' | 'absent' | 'unclear' {
  if (!usable(fact)) return 'unclear';
  const name = coverageNames[key], own = new RegExp(name), any = new RegExp(Object.values(coverageNames).join('|'));
  const clauses = String(fact.value).normalize('NFKC').split(/[，,。；;！？!?\n]|但是|不过|但/).map(text => text.replace(/\s/g,'')).filter(text => own.test(text) || !any.test(text));
  if (!clauses.length) return 'unclear';
  const absentBefore = new RegExp(`(?:没有|沒有|没|沒|尚未|暂未|暫未|未|还没|還沒)(?:购买|購買|买过|買過|买|買|投保|配置|持有)?(?:任何|其他|一份)?${name}`);
  const absentAfter = new RegExp(`${name}(?:我)?(?:没有|沒有|尚未购买|未购买|未投保|未配置|还没买|还没有买|没有买|還沒買)$`);
  const bareAbsence = /^(?:我|我们|目前|现在|暂时)*(?:没有|沒有|无|無|未配置|未投保|尚未投保|未购买|还没买|没买|没有购买|没有投保)(?:任何)?(?:保险|保險|保障|安排)?$/;
  const genericAfter = /^(?:保险|保險|保障|安排)(?:我)?(?:还没有买|还没买|没有买|尚未购买|未投保|没有)$/;
  const positive = new RegExp(`(?<!没|沒|未|不)有(?:一份|一张|一份现有)?${name}|${name}(?:我)?有|已有|持有|购买了|已投保|雇主团体保障`);
  let absent = false, present = false;
  for (const text of clauses) {
    // Double negation and existence uncertainty require human clarification.
    if (/不是没有|不是沒有|并非没有|並非沒有|(?:不知道|不清楚|不确定|尚未确认)(?:是否|有没有|有无)|^(?:不知道|不清楚|不确定)$/.test(text)) return 'unclear';
    if (absentBefore.test(text) || absentAfter.test(text) || bareAbsence.test(text) || genericAfter.test(text)) absent = true;
    else if (positive.test(text)) present = true;
  }
  if (absent && present) return 'unclear';
  return absent ? 'absent' : 'present';
}

function evidence(facts: ProfileField[]): string[] {
  const messageRefs = facts.flatMap((fact) => fact.sourceMessageIds);
  if (messageRefs.length) return [...new Set(messageRefs)];
  return facts.filter((fact) => fact.factStatus === 'confirmed').map((fact) => `fact:${fact.key}`);
}

function analysis(category: Category, status: DemandStatus, supporting: ProfileField[], reasonSummary: string, missingFields: string[], constraints: string[], nextQuestions: string[]): AnalysisItem {
  return { category, status, evidenceRefs: evidence(supporting), reasonSummary, missingFields, constraints, nextQuestions };
}

const conflicting = (facts: ProfileField[], keys: string[]) => facts.filter((fact) => keys.includes(fact.key) && fact.factStatus === 'conflicting');

function specialReview(facts: ProfileField[]): string[] {
  const text = facts.map((fact) => typeof fact.value === 'string' ? fact.value : '').join(' ');
  return /(rollover|转保|退保|资金转移|账户转移)/i.test(text)
    ? ['涉及账户转移、转保或退保表达，必须由 Charles 专项人工审核；本报告不提供执行指令。']
    : [];
}

/** Demo-only topic ordering. It never selects products, prices or underwriting outcomes. */
export function analyzeDemo(facts: ProfileField[]): AnalysisItem[] {
  validateFacts(facts);
  const map = factMap(facts);
  const special = specialReview(facts);

  const dependents = map.get('dependents');
  const debt = map.get('debt');
  const existingLife = map.get('existing_life');
  const lifeCoverage = coverageState(existingLife, 'existing_life');
  const lifePolicyQuestions=existingLife?.factStatus==='declined'?[]:existingLife?.factStatus==='unknown'
    ?['是否方便在下次会面时提供现有保单，供顾问核对？']
    :['目前已有何种人寿保障？希望覆盖哪些责任与时间范围？'];
  const lifeConflicts = conflicting(facts, ['dependents', 'debt', 'existing_life']);
  const lifeSupport = [dependents, debt, existingLife].filter(usable);
  const life = lifeConflicts.length
    ? analysis('life', 'insufficient_information', lifeConflicts, '家庭责任或现有保障信息存在冲突，暂不能形成讨论优先级。', [], ['必须先澄清冲突，不得以任一说法覆盖另一说法。'], ['请核对家庭责任、债务和现有保障。'])
    : lifeCoverage === 'absent'
      ? analysis('life', usable(dependents) || usable(debt) ? 'priority_discussion' : 'insufficient_information', lifeSupport, '客户表示没有人寿保障；需结合家庭责任与债务核对需求，不视为已有保单。', ['dependents','debt'], ['否定陈述按客户原话保留，不能据此自动推荐产品。'], ['家庭中有哪些需要您承担的经济责任？'])
    : lifeCoverage === 'present'
      ? analysis('life', 'review_existing', lifeSupport, '已陈述存在人寿保障，应先由顾问核对范围、期限与家庭责任。', [], ['现有保障未经核验，不表示充足或不足。'], ['能否请顾问对照保单核实保障期限和受益安排？'])
      : usable(dependents) || usable(debt)
        ? analysis('life', 'priority_discussion', lifeSupport, '存在家庭责任或债务线索，适合优先核实身故后的责任与现有保障。', ['existing_life'], ['仅为讨论顺序，不构成产品建议或承保结论。'], lifePolicyQuestions)
        : analysis('life', 'insufficient_information', [], '缺少家庭责任、债务与现有保障资料。', ['dependents', 'debt', 'existing_life'], ['资料不足时不得推断“无需新增”。'], existingLife?lifePolicyQuestions:['是否有受扶养人、重要债务或现有人寿保障？']);

  const goal = map.get('goal');
  const horizon = map.get('horizon');
  const assets = map.get('assets');
  const retirement = map.get('retirement');
  const liquidity = map.get('liquidity');
  const annuityConflicts = conflicting(facts, ['goal', 'horizon', 'assets', 'retirement', 'liquidity']);
  const annuitySupport = [goal, horizon, assets, retirement, liquidity].filter(usable);
  const retirementGoal = usable(goal) && /(退休|现金流|retir)/i.test(String(goal.value));
  const annuity = annuityConflicts.length
    ? analysis('annuity', 'insufficient_information', annuityConflicts, '退休目标、金额或流动性信息存在冲突。', [], ['不得把冲突金额用于计算。', ...special], ['请确认退休时间、资金口径和流动性要求。'])
    : retirementGoal
      ? analysis('annuity', usable(horizon) && usable(liquidity) ? 'priority_discussion' : 'secondary_discussion', annuitySupport, '客户表达退休或未来现金流目标，可继续核实时间、资金用途与流动性约束。', [!usable(horizon) ? 'horizon' : '', !usable(liquidity) ? 'liquidity' : '', !usable(retirement) ? 'retirement' : ''].filter(Boolean), ['入口不等于产品推荐；需由人工比较流动性、费用、税务及替代方案。', ...special], ['预计何时使用资金？希望保留多少流动性？退休需求是什么？'])
      : usable(assets) || usable(retirement)
        ? analysis('annuity', 'secondary_discussion', annuitySupport, '存在资产或退休线索，但目标和约束尚未完整。', ['goal', 'horizon', 'liquidity'], ['不得仅因存在资产就固定映射为年金。', ...special], ['这笔资金的目标、使用时间和流动性要求是什么？'])
        : analysis('annuity', 'insufficient_information', [], usable(goal)?'本轮已有其他目标记录，退休方面的安排与流动性资料尚未形成，不据此推断年金需求。':'缺少退休目标、时间与流动性资料。', ['goal', 'horizon', 'retirement', 'liquidity'], ['资料不足，不形成产品方向。', ...special], ['是否有退休时间、收入需求或流动性目标？']);

  const care = map.get('care');
  const existingLtc = map.get('existing_ltc');
  const ltcCoverage = coverageState(existingLtc, 'existing_ltc');
  const careSupportQuestions=existingLtc?.factStatus==='declined'?[]:existingLtc?.factStatus==='unknown'
    ?['是否愿意让顾问结合现有保单，帮您核对照护责任？']
    :['围绕已说明的照护偏好，目前还有哪些可用支持或保障？'];
  const ltcConflicts = conflicting(facts, ['care', 'existing_ltc']);
  const ltcSupport = [care, existingLtc].filter(usable);
  const ltc = ltcConflicts.length
    ? analysis('ltc', 'insufficient_information', ltcConflicts, '照护目标或现有安排存在冲突。', [], ['必须澄清冲突，不把“生前福利”自动等同于长期护理。'], ['请核对现有照护安排与偏好。'])
    : ltcCoverage === 'absent'
      ? analysis('ltc', usable(care) ? 'priority_discussion' : 'insufficient_information', ltcSupport, '客户对现有照护保障或安排作出否定陈述，未配置的具体范围以原话为准；不认定已有照护保障。', usable(care)?[]:['care'], ['没有保险不等于没有家人或社会支持，也不据此自动推荐产品。'], usable(care)?[/先生|配偶|家人|女儿|儿子/.test(String(care.value))?'如果家人临时无法照看，您希望由谁接替？':'除保险外，有哪些可协助照护的家人或社会支持？']:['未来需要照护时，您希望如何安排？'])
    : ltcCoverage === 'present'
      ? analysis('ltc', 'review_existing', ltcSupport, '已陈述存在照护安排，应先复核范围、限制与目标。', [], ['不根据名称推断具体给付或适用性。'], ['现有安排包括哪些照护情形、等待期与限制？'])
      : usable(care)
        ? analysis('ltc', 'priority_discussion', ltcSupport, '存在照护担忧或偏好，可继续厘清目标与资源。', ['existing_ltc'], ['仅澄清担忧，不承诺具体给付或条款。'], careSupportQuestions)
        : analysis('ltc', 'insufficient_information', [], '缺少照护目标与现有安排资料。', ['care', 'existing_ltc'], ['资料不足，不推断照护需求。'], ['是否有长期照护担忧、偏好或现有安排？']);

  const employment = map.get('employment');
  const income = map.get('income');
  const existingDi = map.get('existing_di');
  const reserve = map.get('reserve');
  const diConflicts = conflicting(facts, ['employment', 'income', 'existing_di', 'reserve']);
  const diSupport = [employment, income, existingDi, reserve].filter(usable);
  const diCoverage = coverageState(existingDi, 'existing_di');
  const disability = diConflicts.length
    ? analysis('disability_income', 'insufficient_information', diConflicts, '收入、职业或现有保障资料存在冲突。', [], ['必须先确认金额币种及月／年周期。'], ['请确认职业、收入周期与现有伤残收入保障。'])
    : diCoverage === 'absent'
      ? analysis('disability_income', usable(employment) && usable(income) ? 'priority_discussion' : usable(employment) || usable(income) ? 'secondary_discussion' : 'insufficient_information', diSupport, '客户表示未配置伤残收入保障；需结合职业、劳动收入与储备核对影响，不认定已有保单。', ['employment','income','reserve'], ['未配置保障不等于必然需要某一产品。'], ['如果暂时不能工作，日常开支可以依靠哪些收入或储备？'])
    : diCoverage === 'present'
      ? analysis('disability_income', 'review_existing', diSupport, '已陈述存在伤残收入保障，应先复核给付定义、期限与收入依赖。', [], ['现有保障未经核验，不表示充足或适合。'], ['现有保障的给付定义、金额、等待期与期限是什么？'])
      : usable(employment) || usable(income)
        ? analysis('disability_income', usable(employment) && usable(income) ? 'priority_discussion' : 'secondary_discussion', diSupport, '存在劳动收入依赖线索，可继续核实现有保障和收入中断承受能力。', ['existing_di', !usable(reserve) ? 'reserve' : ''].filter(Boolean), ['不根据职业、年龄或性别直接决定适合性。'], ['若收入中断，现有保障与储备可覆盖多久？'])
        : analysis('disability_income', 'insufficient_information', [], '缺少职业、收入依赖与现有保障资料。', ['employment', 'income', 'existing_di'], ['资料不足，不推断收入保障缺口。'], ['目前是否依赖劳动收入？是否已有伤残收入保障？']);

  return [life, annuity, ltc, disability].map(item=>({...item,missingFields:item.missingFields.filter(key=>!usable(map.get(key)))}));
}

export function validateFacts(facts: ProfileField[]): void {
  const keys = new Set<string>();
  for (const fact of facts) {
    if (!fact.key || keys.has(fact.key)) throw new Error(`事实字段重复或为空: ${fact.key || '(empty)'}`);
    keys.add(fact.key);
    if (!['confirmed', 'reported_unverified', 'unknown', 'declined', 'conflicting'].includes(fact.factStatus)) throw new Error(`无效事实状态: ${fact.factStatus}`);
    if ((fact.factStatus === 'unknown' || fact.factStatus === 'declined') && fact.value !== null) throw new Error(`${fact.key}: 未知／拒答必须保留为 null`);
    if ((fact.factStatus === 'confirmed' || fact.factStatus === 'reported_unverified') && (fact.value === null || fact.value === '')) throw new Error(`${fact.key}: 已确认／客户陈述需要非空值`);
    if (typeof fact.value === 'number' && (!Number.isFinite(fact.value) || fact.value < 0)) throw new Error(`${fact.key}: 数值必须为有限非负数`);
    if (MONEY_KEYS.has(fact.key) && typeof fact.value === 'number' && (!fact.currency || !fact.period || !PERIODS.has(fact.period))) throw new Error(`${fact.key}: 金额必须含币种及 month/year/once 周期`);
    if (!Array.isArray(fact.sourceMessageIds) || new Set(fact.sourceMessageIds).size !== fact.sourceMessageIds.length) throw new Error(`${fact.key}: 来源消息引用无效或重复`);
  }
}

export function validateAnalyses(analyses: AnalysisItem[], facts: ProfileField[], messages: Message[], knowledge?: KnowledgeContext): void {
  validateFacts(facts);
  if (analyses.length !== 4) throw new Error('分析必须恰好包含四个类别');
  const categories = new Set(analyses.map((entry) => entry.category));
  if (categories.size !== 4 || CATEGORIES.some((category) => !categories.has(category))) throw new Error('四个分析类别必须完整且不重复');
  const factsByKey = factMap(facts);
  const messagesById = new Map(messages.map((message) => [message.id, message]));
  const knowledgeIds = new Set(knowledge?.sources.map((source) => source.id) ?? []);
  if (new Set(messages.map((message) => message.caseId)).size > 1) throw new Error('不能混用不同案例的消息');
  for (const entry of analyses) {
    if (!STATUSES.includes(entry.status)) throw new Error(`${entry.category}: 无效需求状态`);
    if (!entry.reasonSummary.trim()) throw new Error(`${entry.category}: 缺少理由摘要`);
    for (const key of ['evidenceRefs', 'missingFields', 'constraints', 'nextQuestions'] as const) if (!Array.isArray(entry[key])) throw new Error(`${entry.category}: ${key} 必须为数组`);
    if (knowledge && entry.knowledgeRefs !== undefined) {
      if (!Array.isArray(entry.knowledgeRefs) || entry.knowledgeRefs.some((ref) => typeof ref !== 'string' || !knowledgeIds.has(ref))) throw new Error(`${entry.category}: 参考资料引用不属于本报告快照`);
      if (new Set(entry.knowledgeRefs).size !== entry.knowledgeRefs.length) throw new Error(`${entry.category}: 参考资料引用重复`);
    }
    for (const ref of entry.evidenceRefs) {
      if (ref.startsWith('fact:')) {
        const sourceFact = factsByKey.get(ref.slice(5));
        if (!sourceFact || sourceFact.factStatus !== 'confirmed') throw new Error(`${entry.category}: 确认字段引用无效: ${ref}`);
      } else {
        const message = messagesById.get(ref);
        if (!message || !message.final) throw new Error(`${entry.category}: 消息证据不存在或不是最终转写: ${ref}`);
      }
    }
    if (!entry.evidenceRefs.length && entry.status !== 'insufficient_information') throw new Error(`${entry.category}: 非资料不足结论必须有案例内证据`);
  }
  for (const fact of facts) for (const ref of fact.sourceMessageIds) {
    const source = messagesById.get(ref);
    if (!source || !source.final) throw new Error(`${fact.key}: 来源消息不存在或不是最终转写: ${ref}`);
  }
}

const sourceKindLabel = { customer: '客户自述', advisor: '顾问更正', synthetic: '合成资料' } as const;

function factSourceSummary(fact: ProfileField, messagesById: Map<string, Message>, labels: Map<string,string>): string {
  if (!fact.sourceMessageIds.length) {
    return fact.confirmedBy ? '顾问人工确认（详见更正记录）' : '无消息来源';
  }
  return fact.sourceMessageIds.map((id) => {
    const message = messagesById.get(id)!;
    const recording=message.sourceKind==='advisor_reviewed_recording';
    const kind=recording?'顾问核对的录音客户发言':sourceKindLabel[messageSource(message)];
    return `${labels.get(id)} [${kind}]`;
  }).join('、');
}

const bullets = (lines: string[]) => lines.length ? lines.map((line) => `• ${line}`).join('\n') : '• 无';

function cloneKnowledge(context: KnowledgeContext | undefined): KnowledgeContext | undefined {
  if (!context) return undefined;
  return {
    revision: context.revision,
    status: context.status,
    notices: [...context.notices],
    sources: context.sources.map((source) => ({ ...source })),
  };
}

function knowledgeLine(source: KnowledgeSource, label: string): string {
  const lines = source.startLine === source.endLine ? `第 ${source.startLine} 行` : `第 ${source.startLine}–${source.endLine} 行`;
  const status = source.reviewStatus === 'demo_unapproved' ? '合成示例／未批准' : '参考资料／待人工复核';
  if(safeDriveSourceUrl(source))return `${label}：Google Drive 已复核资料。`;
  if(safeMaterialSourceUrl(source))return `${label}：已复核上传资料。`;
  return `${label}：${source.title}（${lines}；${status}）。`;
}

function questionKnowledgeLine(source: KnowledgeSource, label: string, timing:'interview'|'report'='interview'): string {
  const lines = source.startLine === source.endLine ? `第 ${source.startLine} 行` : `第 ${source.startLine}–${source.endLine} 行`;
  const revision = source.revision.trim().slice(0,12) || '未标注';
  const timeLabel=timing==='interview'?'访谈答复时保留的引用快照':'报告整理时保留的资料快照';
  const channel=safeDriveSourceUrl(source)?'Google Drive 已复核':safeMaterialSourceUrl(source)?'已复核上传':'公开参考';
  if(safeDriveSourceUrl(source)||safeMaterialSourceUrl(source))return `${channel}${label}（${timing==='interview'?'访谈引用':'报告引用'}）`;
  return `${channel}${label}（版本 ${revision}；${lines}；${timeLabel}）`;
}

interface CustomerQuestionReview {
  question: string;
  userMessage: Message;
  answerMessage?: Message;
  reportAnswer?:ReturnType<typeof answerCustomerQuestion>;
  sources: KnowledgeSource[];
  sourceTiming:'interview'|'report';
}

function safeReviewedQuestionSource(source:KnowledgeSource):boolean {
  return source.reviewStatus==='reference_only'&&Boolean(safeDriveSourceUrl(source)||safeMaterialSourceUrl(source)||safeKnowledgeUrl(source));
}

function reviewCustomerQuestions(messages: Message[], reportKnowledge?:KnowledgeContext): CustomerQuestionReview[] {
  const reviews: CustomerQuestionReview[]=[];
  for(let index=0;index<messages.length;index+=1){
    const userMessage=messages[index];
    if(userMessage.role!=='user'||!userMessage.final||messageSource(userMessage)==='advisor')continue;
    const question=customerQuestion(userMessage.text);
    if(!question)continue;
    let answerMessage:Message|undefined;
    for(let next=index+1;next<messages.length;next+=1){
      if(messages[next].role==='user'||messages[next].sessionId!==userMessage.sessionId)break;
      if(messages[next].role==='assistant'&&messages[next].final){answerMessage=messages[next];break;}
    }
    const sourceById=new Map(answerMessage?.knowledge?.sources.filter(safeReviewedQuestionSource).map(source=>[source.id,source])??[]);
    const sources=[...new Set(answerMessage?.knowledgeRefs??[])].map(ref=>sourceById.get(ref)).filter((source):source is KnowledgeSource=>Boolean(source));
    if(answerMessage?.responseStatus||answerMessage?.interrupted||answerMessage?.questionAnswerKind==='deferred')answerMessage=undefined;
    if(answerMessage&&(sources.length||answerMessage.questionAnswerKind==='framework')){
      reviews.push({question,userMessage,answerMessage,sources,sourceTiming:'interview'});
      continue;
    }
    const reportAnswer=answerCustomerQuestion(question,reportKnowledge);
    const reportSourcesById=new Map(reportKnowledge?.sources.map(source=>[source.id,source])??[]);
    const reportSources=[...new Set(reportAnswer.refs)].map(ref=>reportSourcesById.get(ref)).filter((source):source is KnowledgeSource=>Boolean(source));
    reviews.push({question,userMessage,reportAnswer,sources:reportSources,sourceTiming:'report'});
  }
  return reviews;
}

function cloneMessageReference(message: Message, label: string): Message & {label:string} {
  return {
    ...message,
    label,
    recordingSegmentIds:message.recordingSegmentIds?.slice(),
    knowledgeRefs:message.knowledgeRefs?.slice(),
    knowledge:cloneKnowledge(message.knowledge),
  };
}

function reportFactValue(fact: ProfileField): string {
  if (typeof fact.value === 'number' && fact.currency === 'USD' && fact.period) {
    const period = {month:'／月',year:'／年',once:'（当前余额／一次性金额）'}[fact.period];
    const raw=String(fact.value);
    const [whole,fraction]=raw.split('.');
    const amount=/e/i.test(raw)?raw:whole.replace(/\B(?=(\d{3})+(?!\d))/g,',')+(fraction===undefined?'':`.${fraction}`);
    if (period) return `${amount} 美元${period}`;
  }
  return formatFactValue(fact);
}

/** Saved intake context, separate from transcript facts; no contact details leave the server. */
export function reportClientContext(client: Pick<Client,'birthday'|'maritalStatus'|'state'>, asOf: string): NonNullable<ReportContent['foundation']> {
  const birth=new Date(client.birthday), date=new Date(asOf);
  const years=date.getUTCFullYear()-birth.getUTCFullYear()-(date.toISOString().slice(5,10)<client.birthday.slice(5,10)?1:0);
  return {ageYears:Number.isFinite(birth.getTime())&&years>=0&&years<=130?years:null,maritalStatus:client.maritalStatus,state:client.state};
}

export function buildReport(input: ReportInput): ReportContent {
  if (!input.knowledge && input.analyses.some((entry) => entry.knowledgeRefs?.length)) throw new Error('报告含参考资料引用，但缺少对应资料快照');
  validateAnalyses(input.analyses, input.facts, input.messages, input.knowledge);
  if (input.messages.some((message) => message.caseId !== input.caseRecord.id)) throw new Error('报告消息不属于当前案例');
  if (input.caseRecord.clientId !== input.client.id) throw new Error('报告客户与案例关联不一致');
  if (input.caseRecord.ownerAgentId !== input.owner.id) throw new Error('报告归属顾问与案例不一致');

  const messagesById = new Map(input.messages.map((message) => [message.id, message]));
  const customerQuestionReviews=reviewCustomerQuestions(input.messages,input.knowledge);
  const questionMessageIds=customerQuestionReviews.flatMap(review=>[review.userMessage.id,...(review.answerMessage?[review.answerMessage.id]:[])]);
  const sourceIds = [...new Set([...input.facts.flatMap(fact=>fact.sourceMessageIds), ...input.analyses.flatMap(item=>item.evidenceRefs),...questionMessageIds])];
  const sourceLabels = new Map(sourceIds.map((id,index)=>[id,`来源 ${index+1}`]));
  const sourceReferences = sourceIds.filter(id=>messagesById.has(id)).map(id=>cloneMessageReference(messagesById.get(id)!,sourceLabels.get(id)!));
  const fieldOrder=Object.keys(factLabels);
  const factLines = [...input.facts].sort((a,b)=>fieldOrder.indexOf(a.key)-fieldOrder.indexOf(b.key)).map((fact) => {
    const value = reportFactValue(fact);
    const status = factStatusLabels[fact.factStatus];
    return `${fact.key==='debt'?'债务（已披露部分）':factLabel(fact.key)}：${value}${value === status || fact.factStatus==='reported_unverified' ? '' : ` [${status}]`}；来源：${factSourceSummary(fact, messagesById, sourceLabels)}`;
  });
  // Keep complementary details as attributed statements, outside the single-value numeric fields.
  const contextLines:string[]=[];
  if(input.caseRecord.entry==='ltc'){
    const contextRules:[key:string,label:string,pattern:RegExp,followUp?:boolean][]=[
      ['goal','家人影响',/辞职|请假照顾/],
      ['existing_ltc','专项准备',/(?:没|未).{0,8}(?:存|储备).{0,8}(?:护理|照护)/],
      ['income','收入归属',/(?:先生|太太|配偶|丈夫|妻子).{0,10}(?:到手|工资|收入|月薪)/],
      ['expenses','开支范围',/(?:包括|包含|含).{0,6}房贷/],
      ['budget','预算边界',/做准备的钱|动用退休/],
      ['assets','资产口径',/不包括|不含|除外/],
      ['reserve','储备限制',/不能拿来|不可用于|不得动用/],
      ['existing_life','补充保障说明',/(?:人寿|寿险).{0,10}保额/,true],
      ['existing_di','补充保障说明',/伤残.{0,15}(?:工资|补偿|给付)/,true],
      ['goal','购买意向',/(?:没|未).{0,6}(?:决定|确定).{0,10}(?:买|投保)/,true],
    ];
    for(const message of input.messages){
      if(!sourceLabels.has(message.id)||!message.final||message.role!=='user'||messageSource(message)==='advisor')continue;
      for(const sentence of message.text.match(/[^。！？?!\n]+[。！？?!\n]?/gu)??[]){
        if(customerQuestion(sentence))continue;
        const found=contextRules.find(([key,,pattern,followUp])=>pattern.test(sentence)&&input.facts.some(f=>f.key===key&&usable(f)
          &&(f.sourceMessageIds.includes(message.id)||followUp&&f.factStatus==='reported_unverified')));
        if(found)contextLines.push(`${found[1]}（${sourceLabels.get(message.id)}）  ${sentence.trim()}`);
      }
    }
  }
  const foundation=reportClientContext(input.client,input.createdAt);
  const foundationLine=`建档资料：${[foundation.ageYears===null?'':`${foundation.ageYears}岁`,foundation.maritalStatus,foundation.state].filter(Boolean).join('；')}（来源：顾问建档，非访谈转写）。`;
  const directionLines = input.analyses.map((entry) => `${categoryLabel[entry.category]} — ${demandStatusLabels[entry.status]}：${entry.reasonSummary}`);
  const knowledge = cloneKnowledge(input.knowledge);
  const citedIds = new Set(input.analyses.flatMap(item=>item.knowledgeRefs??[]));
  const citedSources = knowledge?.sources.filter(source=>citedIds.has(source.id))??[];
  const questionSources=[...new Map(customerQuestionReviews.flatMap(review=>review.sources).map(source=>[`${source.id}|${source.revision}|${source.startLine}|${source.endLine}`,source])).values()];
  const usedKnowledgeSources=[...new Map([...citedSources,...questionSources].map(source=>[`${source.id}|${source.revision}|${source.startLine}|${source.endLine}`,source])).values()];
  const knowledgeLabels = new Map(usedKnowledgeSources.map((source,index)=>[`${source.id}|${source.revision}|${source.startLine}|${source.endLine}`,`资料 ${index+1}`]));
  const knowledgeLabel=(source:KnowledgeSource)=>knowledgeLabels.get(`${source.id}|${source.revision}|${source.startLine}|${source.endLine}`)!;
  const evidenceLines = input.analyses.map((entry) => {
    const clientEvidence = entry.evidenceRefs.length ? entry.evidenceRefs.map(ref=>ref.startsWith('fact:')?`${factLabel(ref.slice(5))}（顾问确认）`:sourceLabels.get(ref)).join('、') : '资料不足，未形成判断';
    const referenceEvidence = entry.knowledgeRefs?.length ? `；参考：${entry.knowledgeRefs.map(ref=>citedSources.find(source=>source.id===ref)).filter((source):source is KnowledgeSource=>Boolean(source)).map(knowledgeLabel).join('、')}` : '';
    return `${categoryLabel[entry.category]}：${clientEvidence}${referenceEvidence}`;
  });
  if (citedSources.length) {
    evidenceLines.push('引用参考资料（不属于客户事实）：', ...citedSources.map(source=>knowledgeLine(source,knowledgeLabel(source))));
  }
  if (knowledge?.sources.length) {
    if (!citedSources.length) evidenceLines.push(questionSources.length?'检索资料未被本次四类方向分析引用；访谈问答与报告整理引用另列于第五部分，不作为客户事实。':'检索资料未被本次分析、访谈问答或报告整理引用，不作为本报告判断依据。');
    evidenceLines.push('资料版本与来源记录保存在报告快照中。私有原文需由有权限的复核人查阅。');
    if (input.provider.includes('mock')) evidenceLines.push('本版本使用演示规则，未调用 AI。');
  }
  if(knowledge){
    if(!knowledge.sources.length&&!questionSources.length)evidenceLines.push('本报告没有可用的相关知识资料片段，未据此补充客户事实。');
    evidenceLines.push(...knowledge.notices.map((notice) => `资料同步说明：${notice}`));
  }
  const limitationLines = input.analyses.flatMap((entry) => entry.constraints.map((constraint) => `${categoryLabel[entry.category]}：${constraint}`));
  const missingCategories = new Map<string, Set<Category>>();
  const answeredFactKeys=new Set(input.facts.map(fact=>fact.key));
  for (const entry of input.analyses) for (const field of entry.missingFields) {
    if(answeredFactKeys.has(field))continue;
    const categories = missingCategories.get(field) ?? new Set<Category>();
    categories.add(entry.category);
    missingCategories.set(field, categories);
  }
  limitationLines.push(...[...missingCategories].map(([field, categories]) =>
    `待补充：${factLabel(field)}（涉及：${[...categories].map((category) => categoryLabel[category]).join('、')}）`,
  ));
  if (input.incompleteTranscript) limitationLines.unshift('部分语音转写未完成或收尾超时；未确认的残留片段未作为事实，需顾问核对。');
  const brief = buildReportWritingBrief(input.facts,input.incompleteTranscript);
  const allQuestions = prioritizeReportQuestions(input.analyses,input.facts,input.caseRecord.entry);
  const questionLines = allQuestions.slice(0,3);
  const customerQuestionLines=customerQuestionReviews.map(review=>{
    const refs=review.sources.map(knowledgeLabel).join('、');
    const question=`客户提问（${sourceLabels.get(review.userMessage.id)}）  ${review.question}`;
    if(review.answerMessage){
      const answer=review.answerMessage.text.split('\n\n')[0].trim();
      const origin=refs?'参考 '+refs:'通用询价框架，未引用复核资料';
      return `${question}\n  访谈中已回应（${origin}）  ${answer}`;
    }
    const answer=review.reportAnswer?.text||'这个问题尚未形成可靠答复。';
    if(review.reportAnswer?.supported&&refs)return `${question}\n  报告整理时找到已复核参考（${refs}，非访谈答复，待顾问确认）  ${answer}`;
    return `${question}\n  待顾问确认  ${answer}`;
  });
  const questionReferenceLines=questionSources.flatMap(source=>{
    const uses=customerQuestionReviews.filter(review=>review.sources.some(item=>item.id===source.id&&item.revision===source.revision));
    return [...new Set(uses.map(review=>review.sourceTiming))].map(timing=>questionKnowledgeLine(source,knowledgeLabel(source),timing));
  });
  const pendingCustomerQuestions=customerQuestionReviews.filter(review=>!review.answerMessage);
  const specialLines = limitationLines.filter((line) => /(专项|转移|转保|退保|冲突)/.test(line));
  const contextFor=(...labels:string[])=>contextLines.filter(line=>labels.some(label=>line.startsWith(`${label}（`)))
    .map(line=>line.replace(/^[^（]+（([^）]+)）\s*/, '（$1）').replace(/[。；]+$/u,''));

  const handoffProfileLines=[
    ...(contextFor('家人影响').length ? [`家庭照护压力：${contextFor('家人影响').slice(-1).join('')}`] : []),
    ...(contextFor('预算边界','储备限制','资产口径').length
      ? [`资金边界：${[...contextFor('预算边界').slice(-1),...contextFor('储备限制','资产口径')].join('；')}`] : []),
    ...contextFor('购买意向').slice(0,1).map(line=>`购买意向：${line}`),
  ];
  const correctionNotes=sourceReferences.filter(message=>messageSource(message)==='advisor'&&message.text.includes('；理由：')).map(message=>`${message.label}更正说明：${message.text.split('；理由：').slice(1).join('；理由：')}`);
  const reviewNote = input.reviewNote?.trim();
  const sections = [
    { title: '一、客户画像', body: `${foundationLine}\n${factLines.length ? '以下资料待业务核验；人工确认与更正另行标注。\n'+bullets(factLines)+(contextLines.length?'\n客户补充原话（待核验）\n'+bullets(contextLines):'') : '尚未提取到有来源的访谈事实，请先核对访谈记录。'}` },
    { title: '二、四类初步方向', body: bullets(directionLines) },
    { title: '三、证据与理由', body: bullets(evidenceLines) },
    { title: '四、反对因素／限制／缺失', body: bullets(limitationLines) },
    { title: '五、客户问题与下次核对', body: [
      ...(customerQuestionLines.length?['客户在访谈中的实际问题：',bullets(customerQuestionLines)]:[]),
      ...(questionReferenceLines.length?['访谈问答及报告整理使用的已复核参考资料：',bullets(questionReferenceLines)]:[]),
      '顾问下次核对问题：',bullets(questionLines),
      ...(allQuestions.length>3?['其余候选问题保留在分析记录中，按客户意愿继续。']:[]),
    ].join('\n') },
    {
      title: '六、给 Charles 的交接摘要与专项审核项',
      body: bullets([
        ...(input.facts.find(fact=>fact.key==='goal'&&usable(fact)) ? [`客户目标：${input.facts.find(fact=>fact.key==='goal')!.value}`] : []),
        ...handoffProfileLines,
        `请复核四类方向、证据及缺失项；当前复核状态：${reviewStatusLabel(input.reviewStatus)}。`,
        ...(reviewNote ? [`本版本人工复核意见：${reviewNote}`] : []),
        ...correctionNotes,
        ...pendingCustomerQuestions.map(review=>`客户待回应问题：${review.question}`),
        ...(customerQuestionReviews.some(review=>review.reportAnswer?.answered||review.answerMessage?.questionAnswerKind&&review.answerMessage.questionAnswerKind!=='deferred')?['客户希望比较照护费用。请协助取得同一照护需求下的书面分项报价，区分当前准备预算与未来服务支出。']:[]),
        ...(specialLines.length ? specialLines : ['未识别到专项执行事项；所有业务判断仍需人工审核。']),
        '本报告不生成报价，不执行申请、退保、转保、rollover 或资金转移。',
      ]),
    },
  ];
  const headerLines = [
    `客户：${input.client.name}　｜　归属顾问：${input.owner.name}`,
    `生成时间：${input.createdAt.replace('T',' ').replace(/\.\d{3}Z$/,' UTC')}　｜　版本 ${input.version}　｜　${reviewStatusLabel(input.reviewStatus)}`,
  ];
  const header = headerLines.join('\n');
  const disclaimer = '演示规则，待业务审核。本报告为内部初筛与人工交接材料，不是产品推荐、报价、核保、法律或税务意见。';
  const goal=input.facts.find(fact=>fact.key==='goal');
  const goalText=goal&&usable(goal)?String(goal.value).replace(/\s+/g,' ').trim():'';
  const focus=goalText?`本次已记录目标“${goalText.slice(0,120)}${goalText.length>120?'…':''}”（${factStatusLabels[goal!.factStatus]}，完整记录及来源见第一部分）。`
    :goal?`客户目标目前标为${factStatusLabels[goal.factStatus]}，按原状态保留。`:'本次尚未保存明确的客户目标，不能从访谈入口推断。';
  const summary=`${focus}${brief.conflictingFactKeys.length?`有 ${brief.conflictingFactKeys.length} 项事实前后不一致，须先核对。`:''}${input.incompleteTranscript?'转写尚不完整，请核对遗漏。':''}本报告供归属顾问与 Charles 复核，优先核对事项见第五部分。`;
  const editorial=reviewReportDraft({caseId:input.caseRecord.id,snapshotId:input.snapshotId,sections,facts:input.facts,analyses:input.analyses,sourceReferences,reviewStatus:input.reviewStatus},brief);
  const fullText = ['Aeconn AI Agent 内部报告', header, disclaimer, summary, ...sections.map((section) => `${section.title}\n${section.body}`)].join('\n\n');
  const content = {
    formatVersion: REPORT_FORMAT_VERSION,
    editorial,
    owner: {id:input.owner.id,name:input.owner.name,email:input.owner.email},
    sourceReferences,
    citedDrive:usedKnowledgeSources.filter(safeDriveSourceUrl).map(source=>({label:knowledgeLabel(source),revision:source.revision})),
    foundation,
    caseId: input.caseRecord.id,
    clientId: input.client.id,
    version: input.version,
    snapshotId: input.snapshotId,
    reviewStatus: input.reviewStatus,
    createdAt: input.createdAt,
    ruleVersion: RULE_VERSION,
    provider: input.provider,
    title: `Aeconn 内部初筛报告 — ${input.client.name}`,
    summary,
    sections,
    fullText,
    analyses: input.analyses.map((entry) => ({ ...entry, evidenceRefs: [...entry.evidenceRefs], knowledgeRefs: entry.knowledgeRefs ? [...entry.knowledgeRefs] : undefined, missingFields: [...entry.missingFields], constraints: [...entry.constraints], nextQuestions: [...entry.nextQuestions] })),
    facts: input.facts.map((fact) => ({ ...fact, sourceMessageIds: [...fact.sourceMessageIds] })),
    knowledge,
  };
  return { ...content, headerLines };
}

export async function renderPdf(report: ReportContent): Promise<Buffer> {
  if (!fs.existsSync(FONT_PATH)) throw new Error(`缺少中文字体: ${FONT_PATH}`);
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 62, bottom: 80, left: 54, right: 54 },
      bufferPages: true,
      info: { Title: report.title, Author: 'Aeconn AI Agent Demo', Subject: `Case ${report.caseId}, report v${report.version}` },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.registerFont('NotoSC', FONT_PATH).font('NotoSC');

    doc.rect(0, 0, doc.page.width, 10).fill('#253D38');
    doc.fillColor('#9B7942').fontSize(9).text('AECONN  /  PRIVATE ADVISORY');
    doc.moveDown(0.6);
    doc.fillColor('#253D38').fontSize(20).text(report.title);
    doc.moveDown(0.35);
    const boxY = doc.y;
    doc.roundedRect(54, boxY, doc.page.width - 108, 58, 8).fill('#E8F5F2');
    doc.fillColor('#134E4A').fontSize(10).text('演示规则，待业务审核。本材料仅供归属顾问与 Charles 内部复核，不构成产品推荐、报价、核保、法律或税务意见。', 66, boxY + 11, { width: doc.page.width - 132, lineGap: 3 });
    doc.y = boxY + 70;
  const headerLines = report.headerLines ?? [
      `client_id：${report.clientId}`,
      `case_id：${report.caseId}`,
      `生成时间：${report.createdAt}`,
      `report_version：${report.version}`,
      `复核状态：${reviewStatusLabel(report.reviewStatus)}`,
      `snapshot_id：${report.snapshotId}`,
      `规则版本：${report.ruleVersion}`,
      `分析来源：${report.provider}`,
    ];
    for (const line of headerLines) {
      doc.fillColor('#324D55').fontSize(8.8).text(line, { lineGap: 1.5 });
    }
    doc.moveDown(0.7);

    if(report.editorial){
      doc.fillColor('#20383E').fontSize(10.2).text(report.summary,{lineGap:3,paragraphGap:3});
      doc.moveDown(0.8);
    }

    for (const section of report.sections) {
      const width=doc.page.width-108;
      const headingHeight=doc.fontSize(14).heightOfString(section.title,{width,lineGap:2});
      const bodyHeight=doc.fontSize(10.2).heightOfString(section.body,{width,lineGap:3,paragraphGap:3});
      const sectionHeight=headingHeight+bodyHeight+30;
      const usableHeight=doc.page.height-doc.page.margins.top-doc.page.margins.bottom;
      if (doc.y > doc.page.height - 180 || sectionHeight<=usableHeight&&doc.y+sectionHeight>doc.page.height-doc.page.margins.bottom) doc.addPage();
      doc.fillColor('#0F766E').fontSize(14).text(section.title,54,doc.y,{width,lineGap:2});
      const lineY = doc.y + 3;
      doc.moveTo(54, lineY).lineTo(doc.page.width - 54, lineY).lineWidth(0.7).strokeColor('#B7DCD6').stroke();
      doc.moveDown(0.65);
      doc.fillColor('#20383E').fontSize(10.2).text(section.body,54,doc.y,{width,lineGap:3,paragraphGap:3});
      doc.moveDown(0.85);
    }

    const range = doc.bufferedPageRange();
    for (let page = range.start; page < range.start + range.count; page += 1) {
      doc.switchToPage(page);
      const bottomMargin = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.fillColor('#718188').fontSize(8).text(`Aeconn AI Agent Demo · 内部资料 · 第 ${page + 1} / ${range.count} 页`, 54, doc.page.height - 38, { width: doc.page.width - 108, align: 'center', lineBreak: false });
      doc.page.margins.bottom = bottomMargin;
    }
    doc.end();
  });
}
