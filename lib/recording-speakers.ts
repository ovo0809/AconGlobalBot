import { validateRecordingWav } from './recording-audio';
import { RECORDING_SAMPLE_RATE } from './recording-types';
import type { RecordingChunk, RecordingSegment, RecordingSpeaker } from './recording-types';

export interface RecordingSpeakerCache {
  readonly size:number;
  clear():void;
}

interface SpeakerCacheState {limit:number;entries:Map<string,number|null>}
const speakerCacheStates=new WeakMap<RecordingSpeakerCache,SpeakerCacheState>();

// Create one cache per recording review session. It stores only derived pitch
// values, never WAV bytes, and is intentionally not shared or persisted.
export function createRecordingSpeakerCache(maxEntries=256):RecordingSpeakerCache {
  const limit=Math.min(512,Math.max(1,Number.isFinite(maxEntries)?Math.floor(maxEntries):256));
  const entries=new Map<string,number|null>();
  const cache:RecordingSpeakerCache={get size(){return entries.size;},clear(){entries.clear();}};
  speakerCacheStates.set(cache,{limit,entries});
  return cache;
}

function cacheKey(chunk:RecordingChunk,segment:RecordingSegment){
  return `${chunk.index}:${chunk.offsetSeconds}:${chunk.durationSeconds}:${segment.id}:${segment.startSeconds}:${segment.endSeconds}`;
}

function cachedPitch(cache:RecordingSpeakerCache|undefined,key:string):{hit:boolean;value:number|null}{
  const entries=cache?speakerCacheStates.get(cache)?.entries:undefined;
  if(!entries?.has(key))return {hit:false,value:null};
  const value=entries.get(key)!;
  entries.delete(key);entries.set(key,value);
  return {hit:true,value};
}

function storePitch(cache:RecordingSpeakerCache|undefined,key:string,value:number|null){
  const state=cache?speakerCacheStates.get(cache):undefined;if(!state)return;
  state.entries.delete(key);state.entries.set(key,value);
  while(state.entries.size>state.limit)state.entries.delete(state.entries.keys().next().value!);
}

// Compare short voiced windows only inside the current review. Do not infer a
// role from pitch alone or store a voice profile. Noise and mixed voices abstain.
export function typicalPitch(wav:Uint8Array,startSeconds:number,endSeconds:number):number|null {
  const {sampleCount}=validateRecordingWav(wav);
  const start=Math.max(0,Math.round(startSeconds*RECORDING_SAMPLE_RATE));
  const end=Math.min(sampleCount,Math.round(endSeconds*RECORDING_SAMPLE_RATE));
  if(!Number.isFinite(start+end)||end-start<RECORDING_SAMPLE_RATE*.55)return null;
  const samples=new DataView(wav.buffer,wav.byteOffset+44,wav.byteLength-44);
  const pitches:number[]=[];
  const frame=new Float64Array(200); // 50 ms at 4 kHz
  const step=Math.max(frame.length*4,Math.ceil((end-start)/120));
  for(let pos=start;pos+frame.length*4<=end;pos+=step){
    let mean=0;
    for(let i=0;i<frame.length;i++){
      let sum=0;
      for(let j=0;j<4;j++)sum+=samples.getInt16((pos+4*i+j)*2,true);
      frame[i]=sum/4;
      mean+=frame[i];
    }
    mean/=frame.length;
    let power=0;
    for(let i=0;i<frame.length;i++){frame[i]-=mean;power+=frame[i]**2;}
    if(power<frame.length*200**2)continue;
    // First strong local correlation peak, avoiding multiples of the period.
    let best=0,period=0,last=0,prior=0;
    for(let lag=9;lag<=55;lag++){
      let cross=0,left=0,right=0;
      for(let i=lag;i<frame.length;i++){
        cross+=frame[i]*frame[i-lag];left+=frame[i]**2;right+=frame[i-lag]**2;
      }
      const score=cross/Math.sqrt(left*right||1);
      if(last>=.65&&last>prior&&last>=score&&last>best+.08){best=last;period=lag-1;}
      prior=last;last=score;
    }
    if(period)pitches.push(4000/period);
  }
  if(pitches.length<8)return null;
  pitches.sort((a,b)=>a-b);
  // The lower quartile is less sensitive to rising question intonation.
  // Reject very broad ranges (over an octave within the middle 50%).
  const low=pitches[Math.floor(pitches.length*.25)];
  return pitches[Math.floor(pitches.length*.75)]>=2*low?null:low;
}

export function suggestSpeaker(sample:number|null,advisor:number|null,customer:number|null):RecordingSpeaker {
  if(!sample||!advisor||!customer||Math.abs(Math.log2(advisor/customer))<.38)return 'unclear';
  const a=Math.abs(Math.log2(sample/advisor)),c=Math.abs(Math.log2(sample/customer));
  if(Math.min(a,c)>.3||Math.abs(a-c)<.22)return 'unclear';
  return a<c?'advisor':'customer';
}

// Only the two manually labelled reference segments and the visible page are
// needed. Process one chunk at a time and return only non-binding role hints.
export async function compareRecordingSpeakers(
  chunks:RecordingChunk[],visible:RecordingSegment[],advisor:RecordingSegment,customer:RecordingSegment,
  load:(index:number)=>Promise<Uint8Array>,
  cache?:RecordingSpeakerCache,
):Promise<Record<string,RecordingSpeaker>>{
  if(advisor.speaker!=='advisor'||customer.speaker!=='customer'||advisor.id===customer.id) return {};
  const pending=visible.filter(s=>s.speaker==='unclear'&&s.originalText.trim());
  const groups=new Map<number,RecordingSegment[]>();
  for(const item of [advisor,customer,...pending]){
    const group=groups.get(item.chunkIndex)??[];
    group.push(item);groups.set(item.chunkIndex,group);
  }
  const pitches=new Map<string,number|null>();
  const additions:Array<{key:string;value:number|null}>=[];
  for(const [index,items] of groups){
    const chunk=chunks.find(c=>c.index===index);
    if(!chunk?.audioAvailable)continue;
    const missing:RecordingSegment[]=[];
    for(const item of items){
      const cached=cachedPitch(cache,cacheKey(chunk,item));
      if(cached.hit)pitches.set(item.id,cached.value);else missing.push(item);
    }
    if(!missing.length)continue;
    const wav=await load(index);
    for(const item of missing){
      const pitch=typicalPitch(wav,item.startSeconds-chunk.offsetSeconds,item.endSeconds-chunk.offsetSeconds);
      pitches.set(item.id,pitch);additions.push({key:cacheKey(chunk,item),value:pitch});
    }
  }
  for(const addition of additions)storePitch(cache,addition.key,addition.value);
  const hints:Record<string,RecordingSpeaker>={};
  for(const item of pending){
    const role=suggestSpeaker(pitches.get(item.id)??null,pitches.get(advisor.id)??null,pitches.get(customer.id)??null);
    if(role!=='unclear')hints[item.id]=role;
  }
  return hints;
}
