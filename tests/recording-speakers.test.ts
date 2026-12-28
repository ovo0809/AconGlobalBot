import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeRecordingWav } from '../lib/recording-audio';
import { typicalPitch, suggestSpeaker,compareRecordingSpeakers,createRecordingSpeakerCache } from '../lib/recording-speakers';
import type { RecordingSegment, RecordingSpeaker } from '../lib/recording-types';

function tone(hz:number){
  return Int16Array.from({length:16000},(_,i)=>Math.round(5200*Math.sin(2*Math.PI*hz*i/16000)));
}

test('speaker hints require distinct confirmed examples and abstain on silence and short or ambiguous clips',()=>{
  const wav=encodeRecordingWav(tone(140));
  assert.equal(typicalPitch(encodeRecordingWav(tone(0)),0,1),null);
  assert.equal(typicalPitch(wav,0,.3),null);
  assert.equal(suggestSpeaker(140,140,148),'unclear');
  assert.equal(suggestSpeaker(140,140,null),'unclear');
  assert.equal(suggestSpeaker(155,120,200),'unclear');
  assert.equal(suggestSpeaker(120,120,200),'advisor');
  assert.equal(suggestSpeaker(120,200,120),'customer');
});

test('speaker hints are page-local, do not mutate labels, and respect offsets and consecutive speakers',async()=>{
  const pcm=new Int16Array(16000*6);
  [125,210,205,200,122,0].forEach((hz,i)=>pcm.set(tone(hz),16000*i));
  const wav=encodeRecordingWav(pcm);
  const roles:RecordingSpeaker[]=['advisor','customer','unclear','unclear','unclear','unclear'];
  const segments:RecordingSegment[]=roles.map((speaker,i)=>({id:'s'+i,chunkIndex:1,startSeconds:59+i,endSeconds:60+i,originalText:'合成',text:'合成',speaker}));
  const before=structuredClone(segments);
  let requests=0;
  const hints=await compareRecordingSpeakers([{index:1,offsetSeconds:59,durationSeconds:6,status:'transcribed',audioAvailable:true}],segments,segments[0],segments[1],async index=>{requests++;assert.equal(index,1);return wav;});
  assert.deepEqual(hints,{s2:'customer',s3:'customer',s4:'advisor'});
  assert.equal(requests,1);assert.deepEqual(segments,before);
});

test('session cache reuses pitch results without retaining audio and does not cross sessions',async()=>{
  const pcm=new Int16Array(16000*4);[125,210,205,122].forEach((hz,i)=>pcm.set(tone(hz),16000*i));
  const wav=encodeRecordingWav(pcm),chunks=[{index:1,offsetSeconds:0,durationSeconds:4,status:'transcribed' as const,audioAvailable:true}];
  const segments:RecordingSegment[]=['advisor','customer','unclear','unclear'].map((speaker,i)=>({id:`cache-${i}`,chunkIndex:1,startSeconds:i,endSeconds:i+1,originalText:'合成',text:'合成',speaker:speaker as RecordingSpeaker}));
  const cache=createRecordingSpeakerCache(16);let loads=0;
  const load=async()=>{loads++;return wav;};
  const cold=await compareRecordingSpeakers(chunks,segments,segments[0],segments[1],load,cache);
  const hot=await compareRecordingSpeakers(chunks,segments,segments[0],segments[1],load,cache);
  assert.deepEqual(hot,cold);assert.equal(loads,1,'same-session repeat must not download a cached page again');assert.equal(cache.size,4);
  cache.clear();assert.equal(cache.size,0);
  await compareRecordingSpeakers(chunks,segments,segments[0],segments[1],load,cache);
  assert.equal(loads,2,'clearing on session change forces a fresh load');
  const otherSession=createRecordingSpeakerCache(16);
  await compareRecordingSpeakers(chunks,segments,segments[0],segments[1],load,otherSession);
  assert.equal(loads,3,'a separate session cache cannot reuse prior results');
});

test('speaker cache is bounded and failures are never cached',async()=>{
  const wav=encodeRecordingWav(tone(125)),chunks=[{index:1,offsetSeconds:0,durationSeconds:1,status:'transcribed' as const,audioAvailable:true},{index:2,offsetSeconds:1,durationSeconds:1,status:'transcribed' as const,audioAvailable:true}];
  const advisor:RecordingSegment={id:'advisor',chunkIndex:1,startSeconds:0,endSeconds:1,originalText:'合成',text:'合成',speaker:'advisor'};
  const customer={...advisor,id:'customer',chunkIndex:2,startSeconds:1,endSeconds:2,speaker:'customer' as const};
  const pending={...advisor,id:'pending',speaker:'unclear' as const};
  const cache=createRecordingSpeakerCache(2);let loads=0;
  await assert.rejects(compareRecordingSpeakers(chunks,[pending],advisor,customer,async index=>{loads++;if(index===2)throw new Error('synthetic load failure');return wav;},cache),/synthetic load failure/);
  assert.equal(cache.size,0,'a later chunk failure must not retain earlier results from the failed comparison');
  await compareRecordingSpeakers(chunks,[pending],advisor,customer,async()=>{loads++;return wav;},cache);
  assert.equal(loads,4,'all loads from a failed comparison must be attempted again');assert.equal(cache.size,2,'LRU cache must stay within its configured bound');
});
