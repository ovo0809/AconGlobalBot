import assert from 'node:assert/strict';
import test from 'node:test';
import type { Message, ProfileField } from '../lib/domain';
import { buildInterviewContext, INTERVIEW_QUESTIONS, interviewSystemPrompt, nextInterviewTurn, parseGroundedAnswer, reconcileInterviewReply, validateInterviewTurn, type InterviewInput } from '../lib/interview';

function message(id: string, role: Message['role'], text: string, sessionId = 'current'): Message {
  return { id, role, text, sessionId, caseId: 'synthetic-research', turnId: id, eventId: id, final: true, interrupted: false, createdAt: '2026-11-14T12:00:00Z' };
}
function input(messages: Message[], facts: ProfileField[] = [], entry: InterviewInput['entry'] = 'annuity'): InterviewInput {
  return { messages, facts, entry, sessionId: 'current', caseRecord: { id: 'synthetic-research' }, knownClient: { state: 'CA' } };
}

test('research: unstructured short unknown/refusal belongs only to the preceding completed question', () => {
  for (const [answer, status] of [['我不知道。', 'unknown'], ['还没想好', 'unknown'], ['这个不想说', 'declined'], ['不方便透露。', 'declined']] as const) {
    const data = input([message('q', 'assistant', INTERVIEW_QUESTIONS.budget), message('a', 'user', answer)]);
    const memory = buildInterviewContext(data).transcriptMemory;
    assert.equal(memory.find(item => item.key === 'budget')?.status, status);
    assert.equal(memory.length, 1);
    assert(!buildInterviewContext(data).missingPriorityItems.some(item => item.key === 'budget'));
    assert.equal(parseGroundedAnswer('budget', answer, 'a')?.value, null);
    assert.equal(parseGroundedAnswer('budget', answer, 'a')?.factStatus, status);
    assert.equal(validateInterviewTurn({ reply: '这项先留待核对。', facts: [{ key: 'budget', value: null, currency: null, period: null, factStatus: status, sourceMessageIds: ['a'] }] }, data).facts[0]?.factStatus, status);
    assert.deepEqual(data.facts, [], 'planning memory must not create saved facts');
  }
});

test('research: short replies never bind across sessions, interruptions or ambiguous multi-topic questions', () => {
  const old = message('old', 'assistant', INTERVIEW_QUESTIONS.budget, 'previous');
  const interrupted = { ...message('q', 'assistant', INTERVIEW_QUESTIONS.budget), interrupted: true };
  const multiple = message('multi', 'assistant', '您的预算多少，什么时候开始？');
  for (const question of [old, interrupted, multiple]) {
    assert.equal(buildInterviewContext(input([question, message('a', 'user', '不知道')])).transcriptMemory.length, 0);
  }
});

test('research: declining a conflict clarification defers the question without resolving the conflict', () => {
  const messages = [message('a', 'user', '预算500美元每月'), message('b', 'user', '预算800美元每月'), message('q', 'assistant', INTERVIEW_QUESTIONS.budget), message('refusal', 'user', '这个不想说')];
  const conflict: ProfileField = { key: 'budget', value: null, currency: null, period: null, factStatus: 'conflicting', sourceMessageIds: ['a', 'b'], confirmedAt: null, confirmedBy: null };
  const data = input(messages, [conflict]);
  assert(!buildInterviewContext(data).missingPriorityItems.some(item => item.key === 'budget'));
  assert.notEqual(reconcileInterviewReply(data, INTERVIEW_QUESTIONS.budget), INTERVIEW_QUESTIONS.budget);
  assert.equal(conflict.factStatus, 'conflicting');
  assert.deepEqual(conflict.sourceMessageIds, ['a', 'b']);
});

test('research: one answer reuses income timing, emergency access and care location without invented amounts', () => {
  const data = input([message('a', 'user', '我想准备退休。明年开始需要这笔收入。这笔钱要留一部分应急。如果以后需要照护，我希望回国养老。')]);
  const context = buildInterviewContext(data);
  for (const key of ['goal', 'retirement', 'horizon', 'liquidity', 'care']) assert(context.answeredTopics.includes(key as 'goal'));
  assert(!context.missingPriorityItems.some(item => ['goal', 'retirement', 'horizon', 'liquidity'].includes(item.key)));
  assert.deepEqual(data.facts, []);
  const question = input([message('q', 'user', '这笔钱需要留一部分应急吗？')]);
  assert(!buildInterviewContext(question).answeredTopics.includes('liquidity'));
});

test('research: compound questions with one or no question mark are replaced; single choices remain natural', () => {
  const data = input([message('a', 'user', '我想安排退休。')]);
  for (const reply of ['您的预算多少，什么时候开始？', '请告诉我预算多少，以及什么时候开始。', '您什么时候开始，家里谁最依赖您的收入？']) {
    assert.equal(reconcileInterviewReply(data, reply), nextInterviewTurn(data).reply);
  }
  const choice = '这笔钱里，有没有近期必须留出来备用的部分？';
  assert.equal(reconcileInterviewReply(data, choice), choice);
  const acknowledgment = '您的预算和开始时间都已记下。';
  assert.equal(reconcileInterviewReply(data, acknowledgment), acknowledgment);
});

test('research: shared rules distinguish customer needs from marketing and ask only missing context', () => {
  const prompt = interviewSystemPrompt(input([]));
  assert.match(prompt, /应急/);
  assert.match(prompt, /随时能用的钱/);
  assert.match(prompt, /照护地点/);
  assert.match(prompt, /营销/);
});

test('research: amount follow-up asks one missing dimension, not value plus currency plus period', () => {
  const data = input([message('a', 'user', '预算500')], [], 'ltc');
  const question = buildInterviewContext(data).missingPriorityItems.find(item => item.key === 'budget')?.question ?? '';
  assert.match(question, /币种/);
  assert.doesNotMatch(question, /每月|每年|多少/);
});

test('research: a budget amount with currency asks only for its period', () => {
  const data = input([message('a', 'user', '我的预算是 300 美元')], [], 'ltc');
  const question = buildInterviewContext(data).missingPriorityItems.find(item => item.key === 'budget')?.question ?? '';
  assert.match(question, /每月还是每年/);
  assert.doesNotMatch(question, /多少|币种/);
  assert.equal(buildInterviewContext(data).transcriptMemory.find(item => item.key === 'budget')?.status, 'partial');
});

test('research: declining budget defers it and continues to the next useful topic', () => {
  const data = input([message('q', 'assistant', INTERVIEW_QUESTIONS.budget), message('a', 'user', '我不想说预算')], [], 'ltc');
  const context = buildInterviewContext(data);
  assert.equal(context.transcriptMemory.find(item => item.key === 'budget')?.status, 'declined');
  assert(context.conversationPlan.deferredTopics.includes('budget'));
  assert.notEqual(nextInterviewTurn(data).targetKey, 'budget');
  assert.match(nextInterviewTurn(data).reply, /预算这项先跳过/);
  assert.match(nextInterviewTurn(data).reply, /最想先解决什么/);
});

test('research: a new explicit answer after refusal is reusable without cross-field suppression', () => {
  const data = input([message('q', 'assistant', INTERVIEW_QUESTIONS.budget), message('a', 'user', '不想说'), message('b', 'user', '我现在愿意说明，预算500美元每月。')]);
  const context = buildInterviewContext(data);
  assert.equal(context.transcriptMemory.find(item => item.key === 'budget')?.status, 'answered');
  assert(!context.conversationPlan.deferredTopics.includes('budget'));
  assert(context.missingPriorityItems.some(item => item.key === 'assets'));
});
