import {validateRecordingWav} from './recording-audio';
import {RECORDING_SAMPLE_RATE} from './recording-types';

type Range={startSeconds:number;endSeconds:number};

// Short answers such as a date or an amount commonly fit inside two to four
// seconds. Five seconds hid exactly the answers that matter most to a report.
const MIN_GAP_SECONDS=2;
const MIN_AUDIBLE_SECONDS=1;
const RMS_THRESHOLD=.01;
const RMS_WINDOW_SAMPLES=RECORDING_SAMPLE_RATE/4;

function audibleSamples(audio:Uint8Array,startSeconds:number,endSeconds:number):number {
  const view=new DataView(audio.buffer,audio.byteOffset,audio.byteLength);
  const startSample=Math.ceil(startSeconds*RECORDING_SAMPLE_RATE),endSample=Math.floor(endSeconds*RECORDING_SAMPLE_RATE);
  let audible=0;
  for(let start=startSample;start<endSample;start+=RMS_WINDOW_SAMPLES){
    const end=Math.min(start+RMS_WINDOW_SAMPLES,endSample);let energy=0;
    for(let index=start;index<end;index++){const sample=view.getInt16(44+index*2,true)/32768;energy+=sample*sample;}
    if(Math.sqrt(energy/(end-start))>=RMS_THRESHOLD)audible+=end-start;
  }
  return audible;
}

/** Signal energy indicates where to listen again, not what was said or who spoke. */
export function audibleGaps(audio:Uint8Array,segments:Range[]):Range[]{
  const {durationSeconds}=validateRecordingWav(audio);
  const coverage=segments.filter(s=>s.startSeconds>=0&&s.endSeconds>s.startSeconds&&s.endSeconds<=durationSeconds)
    .sort((a,b)=>a.startSeconds-b.startSeconds);
  const merged:Range[]=[];
  for(const range of coverage){
    const previous=merged.at(-1);
    if(previous&&range.startSeconds<=previous.endSeconds)previous.endSeconds=Math.max(previous.endSeconds,range.endSeconds);
    else merged.push({...range});
  }
  const missing:Range[]=[];let cursor=0;
  for(const range of merged){if(range.startSeconds>cursor)missing.push({startSeconds:cursor,endSeconds:range.startSeconds});cursor=Math.max(cursor,range.endSeconds);}
  if(cursor<durationSeconds)missing.push({startSeconds:cursor,endSeconds:durationSeconds});
  return missing.filter(gap=>gap.endSeconds-gap.startSeconds>=MIN_GAP_SECONDS&&audibleSamples(audio,gap.startSeconds,gap.endSeconds)>=MIN_AUDIBLE_SECONDS*RECORDING_SAMPLE_RATE);
}
