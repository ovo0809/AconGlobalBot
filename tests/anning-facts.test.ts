import assert from 'node:assert/strict';
import test from 'node:test';
import {collectMockFacts, FACT_KEYS} from '../lib/interview';
import type {Message, ProfileField} from '../lib/domain';
import {anningAnswers} from './fixtures/anning';

function answer(text: string, index: number): Message {
  const id = `anning-answer-${index + 1}`;
  return {
    id,
    caseId: 'anning-synthetic-ltc',
    sessionId: 'anning-session',
    eventId: id,
    turnId: id,
    role: 'user',
    text,
    final: true,
    interrupted: false,
    createdAt: `2026-12-22T00:0${index}:00.000Z`,
  };
}

test('首轮人寿目标容许同时提及退休，单独询价不绑定成客户目标',()=>{
  const first=collectMockFacts(answer('希望十年内为家人准备保障，并规划退休。',0),'goal',[]);
  assert.match(String(first.find(f=>f.key==='goal')?.value),/为家人准备保障/);
  assert.deepEqual(collectMockFacts(answer('请问在家照护该找谁询价',0),'goal',[]),[]);
});

function extractConversation(): Map<string, ProfileField> {
  const facts = new Map<string, ProfileField>();
  for (const [index, text] of anningAnswers.entries()) {
    for (const fact of collectMockFacts(answer(text, index), null, [...facts.values()])) facts.set(fact.key, fact);
  }
  return facts;
}

test('安宁六轮回答形成17项有来源的客户事实，且金额、归属、否定和流动性不串项', () => {
  const facts = extractConversation();
  assert.deepEqual([...facts.keys()].sort(), [...FACT_KEYS].sort());
  assert.equal(facts.size, 17);
  assert([...facts.values()].every(fact => fact.factStatus === 'reported_unverified'));
  assert([...facts.values()].every(fact => fact.sourceMessageIds.length > 0));

  assert.deepEqual(
    Object.fromEntries(['income', 'expenses', 'budget', 'debt', 'reserve', 'assets'].map(key => {
      const fact = facts.get(key)!;
      return [key, [fact.value, fact.currency, fact.period, fact.sourceMessageIds]];
    })),
    {
      income: [5200, 'USD', 'month', ['anning-answer-4']],
      expenses: [6500, 'USD', 'month', ['anning-answer-4']],
      budget: [300, 'USD', 'month', ['anning-answer-4']],
      debt: [180000, 'USD', 'once', ['anning-answer-5']],
      reserve: [40000, 'USD', 'once', ['anning-answer-5']],
      assets: [60000, 'USD', 'once', ['anning-answer-5']],
    },
  );

  assert.match(String(facts.get('existing_ltc')?.value), /没有长期护理保险/);
  assert.match(String(facts.get('dependents')?.value), /没有需要我长期供养的人/);
  assert.match(String(facts.get('liquidity')?.value), /随时能取/);
  assert.match(String(facts.get('retirement')?.value), /65岁退休/);
  assert.doesNotMatch(String(facts.get('retirement')?.value), /房贷|紧急储备|可支配资产/);
  assert.match(String(facts.get('existing_life')?.value), /人寿保险/);
  assert.match(String(facts.get('existing_di')?.value), /短期伤残保险/);
  assert.equal(facts.get('existing_life')?.sourceMessageIds[0], 'anning-answer-3');
  assert.equal(facts.get('existing_di')?.sourceMessageIds[0], 'anning-answer-3');
});

test('后续补充与费用问题不能覆盖安宁已经陈述的长期护理目标', () => {
  const first = collectMockFacts(answer(anningAnswers[0], 0), 'goal', []);
  const goal = first.find(fact => fact.key === 'goal');
  assert(goal);
  const later = collectMockFacts(answer(anningAnswers[5], 5), 'goal', first);
  assert.equal(later.some(fact => fact.key === 'goal'), false);
  assert.match(String(goal.value), /给我自己做长期护理的准备/);
});
