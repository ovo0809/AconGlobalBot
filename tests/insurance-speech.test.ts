import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectInsuranceSpeech } from '../lib/insurance-speech';

test('uses strict English boundaries and recognizes spaced lower-case acronyms plus Chinese terms',()=>{
  const result=inspectInsuranceSpeech('i u l、L T C、D I、annuity、premium、term life、whole life、年金、保費、長期照護；digital premiumize annuallyzed。');
  assert.deepEqual(result.terms,['IUL（指数型万能寿险）','LTC（长期护理保险）','DI（伤残收入保险）','年金（Annuity）','保费（Premium）','定期寿险（Term Life）','终身寿险（Whole Life）','长期护理保险（Long-Term Care）']);
  assert.equal(result.suggestion,'IUL、LTC、DI、annuity、premium、term life、whole life、年金、保費、長期照護；digital premiumize annuallyzed。');
});

test('extracts only explicit USD and preserves decimals and ten-thousand magnitudes',()=>{
  const result=inspectInsuranceSpeech('分别是 $1,200.50、3万美元、2.5万美元、三点五万美元、兩萬五千美元和 three hundred dollars。');
  assert.deepEqual(result.amounts,['1200.50 USD','30000 USD','25000 USD','35000 USD','300 USD']);
  assert(result.warnings.some(value=>value.includes('未找到明确缴费周期')));
});

test('understands colloquial Chinese amounts without turning 三万五 into 30005',()=>{
  const result=inspectInsuranceSpeech('预算三万五美元，另一个预算三万五千美元。');
  assert.deepEqual(result.amounts,['35000 USD']);
});

test('rejects malformed comma and English number forms instead of guessing',()=>{
  const result=inspectInsuranceSpeech('一个是 1,2 美元，另一个是 three twenty dollars，还有预算 25000 但没说币种。');
  assert.deepEqual(result.amounts,[]);
  assert.equal(result.warnings.filter(value=>value.includes('请回听原录音')).length,2);
});

test('keeps non-USD amounts out of normalized amounts and preserves their original wording in warnings',()=>{
  const result=inspectInsuranceSpeech('客户说 3000 人民币、€500，也提到 800 元。');
  assert.deepEqual(result.amounts,[]);
  assert(result.warnings.some(value=>value.includes('3000 人民币')));assert(result.warnings.some(value=>value.includes('€500')));assert(result.warnings.some(value=>value.includes('800 元')));
});

test('distinguishes Chinese and English cadence without annual substring duplication',()=>{
  const result=inspectInsuranceSpeech('每半年付一次，semiannual；per month、per year、每個月繳、月繳、季繳、年繳，缴费十年。');
  assert.deepEqual(result.periods,['每半年','每月','每年','每季度','缴费 10 年']);
  assert.equal(result.periods.filter(value=>value==='每年').length,1);
});

test('returns original text unchanged when no spaced acronym exists',()=>{
  const text='LTC 每月 300 美元，沒有其他保險。';const result=inspectInsuranceSpeech(text);
  assert.equal(result.suggestion,text);assert.deepEqual(result.amounts,['300 USD']);assert.deepEqual(result.periods,['每月']);assert(result.warnings.some(value=>value.includes('否定或拒答')));
});

test('recognizes valid English number grammar and payment years',()=>{
  const result=inspectInsuranceSpeech('The premium is three hundred twenty five dollars per month and we will pay for twenty five years.');
  assert.deepEqual(result.amounts,['325 USD']);assert.deepEqual(result.periods,['每月','缴费 25 年']);
});

test('supports twelve hundred, USD prefix and numeric dollars without guessing conflicting symbols',()=>{
  const result=inspectInsuranceSpeech('twelve hundred dollars，USD 300，另有 450 dollars，但听成千$200。');
  assert.deepEqual(result.amounts,['1200 USD','300 USD','450 USD']);
  assert(result.warnings.some(value=>value.includes('千$200')&&value.includes('回听')));
});

test('long malformed numeric and English dictation stays bounded and is never partially accepted',()=>{
  const numeric=`${'1,'.repeat(1_500)}2 美元`,english=`${'one '.repeat(1_500)}oops`;
  assert.deepEqual(inspectInsuranceSpeech(numeric).amounts,[]);
  const huge='1'.repeat(80);
  for(const input of [huge+' USD','USD '+huge,'$1.'+huge,'1.'+huge+' 美元']){
    assert.deepEqual(inspectInsuranceSpeech(input).amounts,[]);
  }
  const inspected=inspectInsuranceSpeech(english);
  assert.deepEqual({terms:inspected.terms,amounts:inspected.amounts,periods:inspected.periods,warnings:inspected.warnings,suggestion:inspected.suggestion},{terms:[],amounts:[],periods:[],warnings:[],suggestion:english});
});

test('spoken corrections, examples and non-US prefixes cannot silently become a customer commitment',()=>{
  const correction=inspectInsuranceSpeech('不是五百美元，是每月三百美元。');
  assert.deepEqual(correction.amounts,['500 USD','300 USD']);
  assert.ok(correction.warnings.some(note=>note.includes('更正')));
  assert.ok(inspectInsuranceSpeech('如果每月五百美元，您能接受吗？').warnings.some(note=>note.includes('举例')));
  assert.deepEqual(inspectInsuranceSpeech('C$120 和 HK$700').amounts,[]);
  assert.deepEqual(inspectInsuranceSpeech('semi-annually, semi annually, 每半年缴').periods,['每半年']);
  assert.deepEqual(inspectInsuranceSpeech('三点一四一五万美元').amounts,['31415 USD']);
});
