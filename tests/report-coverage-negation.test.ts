import assert from 'node:assert/strict';
import test from 'node:test';
import {analyzeDemo} from '../lib/report';
import type {ProfileField} from '../lib/domain';
const categories={existing_life:'life',existing_ltc:'ltc',existing_di:'disability_income'} as const;
const field=(key:string,value:string):ProfileField=>({key,value,currency:null,period:null,factStatus:'reported_unverified',sourceMessageIds:['synthetic-source'],confirmedBy:null,confirmedAt:null});

test('explicit absence of insurance stays a sourced statement and never becomes review_existing',()=>{
  for(const [key,values] of Object.entries({existing_life:['我没有人寿保险','没有保险','我没买保险','保险还没有买','目前没有投保任何保险','暂时没有','未投保','人寿保险还没买','我沒有壽險'],existing_ltc:['我没有长期护理保险','尚未购买长期照护保险','长期护理保险没有','没有其他照护安排'],existing_di:['我没有伤残收入保险','未配置','还没买伤残保险']})){
    for(const value of values){const f=field(key,value),before=JSON.stringify(f);const a=analyzeDemo([f]).find(a=>a.category===categories[key as keyof typeof categories])!;
      assert.notEqual(a.status,'review_existing',value);assert.match(a.reasonSummary,/没有|未配置|未投保/,value);
      assert(a.evidenceRefs.includes('synthetic-source'));assert(!a.missingFields.includes(key));
      assert.doesNotMatch(a.nextQuestions.join(' '),/现有保单|现有保障的|目前已有何种|是否已有/);
      assert.equal(JSON.stringify(f),before,'report must not rewrite source facts');
    }
  }
});

test('negation of another policy or a policy detail does not erase existing coverage',()=>{
  for(const [key,value] of [
    ['existing_life','我有人寿保险，但没有长期护理保险'],
    ['existing_life','我有人寿保险，没有保单号'],
    ['existing_ltc','我有长期护理保险，但没有人寿保险'],
    ['existing_ltc','我有长期护理保险，没有核对保额'],
    ['existing_di','雇主团体保障，细节待确认'],
    ['existing_di','我有伤残收入保险，没有核对等待期'],
  ])assert.equal(analyzeDemo([field(key,value)]).find(a=>a.category===categories[key as keyof typeof categories])?.status,'review_existing',value);
});

test('contradictory or uncertain existence is not asserted as either existing or absent',()=>{
  for(const value of ['我不知道有没有长期护理保险','我不确定有没有长期护理保险','我不是没有长期护理保险','我有长期护理保险。我没有长期护理保险']){
    const a=analyzeDemo([field('existing_ltc',value)]).find(a=>a.category==='ltc')!;
    assert.notEqual(a.status,'review_existing',value);assert.doesNotMatch(a.reasonSummary,/客户表示(?:目前)?没有/);
  }
});
