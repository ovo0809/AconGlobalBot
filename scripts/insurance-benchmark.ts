// Run only over the fixed synthetic fixture. No model requests or customer data.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {inspectInsuranceSpeech} from '../lib/insurance-speech';
import {compareRecordingSpeakers,createRecordingSpeakerCache,typicalPitch,suggestSpeaker} from '../lib/recording-speakers';
import {validateRecordingWav} from '../lib/recording-audio';

const dir='tmp/insurance-bench';
type Fixture={id:string;role:string;reference:string;replay:string;term?:string;amount?:string;period?:string;flag?:string};
const items:Fixture[]=JSON.parse(readFileSync('tests/fixtures/insurance-review.json','utf8'));
const results:{id:string;hash:string;before:string;after:string}[]=JSON.parse(readFileSync(dir+'/comparison.json','utf8').replace(/^\uFEFF/,''));
assert.equal(results.length,items.length);
const reversePath=dir+'/reverse.json';
const reverse:typeof results=existsSync(reversePath)?JSON.parse(readFileSync(reversePath,'utf8').replace(/^\uFEFF/,'')):[];
const consistent=results.filter(r=>reverse.some(x=>x.hash===r.hash&&x.id===r.id&&x.before===r.before&&x.after===r.after)).length;
const rows=items.map(item=>{
  const recorded=results.find(r=>r.id===item.id)!;
  const wav=readFileSync(dir+'/wav/'+item.id+'.wav');
  assert.equal(createHash('sha256').update(wav).digest('hex'),recorded.hash.toLowerCase());
  const {durationSeconds}=validateRecordingWav(wav);
  return {...item,...recorded,durationSeconds,pitch:typicalPitch(wav,0,durationSeconds)};
});
const labels={advisor:'顾问',customer:'客户',unclear:'待确认'};
const comparisons=rows.map((r,i)=>{
  const hint=i<2?'参照':labels[suggestSpeaker(r.pitch,rows[0].pitch,rows[1].pitch)];
  const checks=(text:string)=>{
    const x=inspectInsuranceSpeech(text);
    const cadence=x.periods.filter(p=>!p.startsWith('缴费 '));
    return {
      term:r.term?x.terms.some(label=>label.toLowerCase().includes(r.term!.toLowerCase())):null,
      amount:r.amount?x.amounts.length===1&&x.amounts[0]===r.amount+' USD':null,
      period:r.period?cadence.length===1&&cadence[0]===r.period:null,
      readout:[...x.terms,...(x.disputed?[]:[...x.amounts,...x.periods]),...x.warnings].join(' · ')
    };
  };
  const role=r.role==='advisor'?'顾问':'客户';
  return {...r,hint,role,raw:checks(r.before),biased:checks(r.after),mock:checks(r.replay)};
});
const tested=comparisons.slice(2);
const totals=(['term','amount','period'] as const).map((key,i)=>{
  const count=(channel:'raw'|'biased'|'mock')=>comparisons.filter(r=>r[channel][key]===true).length;
  return {label:['指定术语','单一明确美元金额','唯一缴费频率'][i],n:comparisons.filter(r=>r.raw[key]!==null).length,raw:count('raw'),biased:count('biased'),mock:count('mock')};
});
const stats={consistent,seconds:rows.reduce((n,item)=>n+item.durationSeconds,0),totals,correct:tested.filter(r=>r.hint===r.role).length,unsure:tested.filter(r=>r.hint==='待确认').length,wrong:tested.filter(r=>r.hint!=='待确认'&&r.hint!==r.role).length};
console.log(stats);

if(process.argv.includes('--performance')){
  const chunks=rows.map((r,index)=>({index,offsetSeconds:0,durationSeconds:r.durationSeconds,status:'transcribed' as const,audioAvailable:true}));
  const segments=rows.map((r,i)=>({id:r.id,chunkIndex:i,startSeconds:0,endSeconds:r.durationSeconds,originalText:r.reference,text:r.reference,
    speaker:i===0?'advisor' as const:i===1?'customer' as const:'unclear' as const}));
  const cache=createRecordingSpeakerCache();
  const samples=[[],[]] as [number[],number[]];
  const loads=[0,0];
  let expected:unknown;
  for(let n=0;n<34;n++){
    for(const mode of n%2?[1,0]:[0,1]){
      let reads=0;
      const start=performance.now();
      const hints=await compareRecordingSpeakers(chunks,segments,segments[0],segments[1],async i=>{
        reads++;
        return readFileSync(dir+'/wav/'+rows[i].id+'.wav');
      },mode?cache:undefined);
      const ms=performance.now()-start;
      expected??=hints;
      assert.deepEqual(hints,expected);
      if(n>=3){
        samples[mode].push(ms);
        loads[mode]+=reads;
      }
    }
  }
  const timings=samples.map((values,i)=>({medianMs:+values.sort((a,b)=>a-b)[15].toFixed(4),readsPerRun:loads[i]/values.length}));
  const result={files:rows.length,samples:31,uncached:timings[0],samePage:timings[1],sameHints:true};
  writeFileSync(dir+'/performance.json',JSON.stringify(result,null,2));
  console.log(result);
}
writeFileSync(dir+'/scores.json',JSON.stringify({stats,comparisons},null,2));
function escape(s:string){return s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');}
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Aeconn · 合成录音复核</title>
<style>body{background:#faf8f2;color:#203c37;font:16px/1.6 system-ui;margin:auto;max-width:980px;padding:22px}header,article{padding:22px;background:white;margin:18px 0;border:1px solid #dedfd7;border-radius:14px}header{background:#173d35;color:white}h1,h2,p{margin:6px 0}h2{font-size:19px}small{color:#78571d}table{width:100%;border-collapse:collapse}td,th{padding:8px;border-bottom:1px solid #ddd;text-align:left}audio{width:min(100%,420px)}summary{cursor:pointer}code{overflow-wrap:anywhere}details{margin:8px 0}</style>
<header><b>AECONN · 本地验证</b><h1>中英文保险会谈 · 同一批录音对照</h1>
18 段合成录音，共 ${stats.seconds.toFixed(2)} 秒。Windows 离线听写，未调用 OpenAI。<br>
前两段由人标注。余下 16 段按音高提示，${stats.correct} 段正确，${stats.unsure} 段待确认，${stats.wrong} 段错误。</header>
<p>两次听写使用同一份 WAV，01–14 用 zh-TW、15–18 用 en-US。第一遍自由听写，第二遍只加通用保险词表。两列用相同规则检查目标字段。中文混英语音未拆分语言。录音可逐条回听。${reverse.length?`反转顺序再测，${consistent}/${rows.length} 段两组文字都与首轮一致。`:''}</p>
<table><thead><tr><th>目标</th><th>无词表</th><th>加词表</th><th>模拟文字回放</th></tr></thead><tbody>${totals.map(t=>`<tr><td>${t.label}</td><td>${t.raw}/${t.n}</td><td>${t.biased}/${t.n}</td><td>${t.mock}/${t.n}</td></tr>`).join('')}</tbody></table>
<p>建议回听样本 07 的季度金额、样本 09 的更正，以及样本 10 的年缴与缴费年限。</p><p>仅核对事先指定的字段。金额要求唯一金额及 USD 一致。频率要求唯一频率一致。更正、多种选项与未说周期分别检查，不硬算成唯一答案。模拟列单独使用人工编写的转录片段，只验证复核辅助。音高提示使用已分句音频，中文与英文分别使用一对合成声音。阈值在开发时参考过这批音频，结果不能外推到真实客户、多人同时说话或相似声音。</p>
${comparisons.map(r=>`<article><h2>${r.id} · ${r.role} · ${r.durationSeconds.toFixed(2)} 秒</h2><p>声音提示　${r.hint}</p><audio controls preload="none" src="data:audio/wav;base64,${readFileSync(dir+'/wav/'+r.id+'.wav').toString('base64')}"></audio>
<p><b>合成原稿　</b>${escape(r.reference)}</p><p><b>无词表　</b>${escape(r.before)||'未听出'}</p><p><b>加词表　</b>${escape(r.after)||'未听出'}</p><small>加词表后待核对　${escape(r.biased.readout)||'未识别目标字段'}</small>
<details><summary>独立的模拟文字回放和文件校验值</summary><p>${escape(r.replay)}</p><p>${escape(r.mock.readout)}</p><code>SHA-256 ${r.hash}</code></details></article>`).join('')}</html>`;
writeFileSync(dir+'/index.html',html);
