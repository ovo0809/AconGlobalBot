'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BrowserRecordingClient,
  controlRecording,
  loadRecording,
  type BrowserRecordingState,
} from '../lib/browser-recording';
import { compareRecordingSpeakers, createRecordingSpeakerCache } from '../lib/recording-speakers';
import { inspectInsuranceSpeech } from '../lib/insurance-speech';
import type { RecordingDetail, RecordingSegment, RecordingSpeaker } from '../lib/recording-types';

type Props={caseId:string;csrf:string;onChanged:()=>void|Promise<void>};

const speakerNames:Record<RecordingSpeaker,string>={customer:'客户',advisor:'顾问',unclear:'待确认'};
const stateNames:Record<string,string>={recording:'正在录音',paused:'录音已暂停',queued:'等待转写',transcribing:'正在转写',review:'等待顾问复核',confirmed:'客户原话已确认，报告正在后台处理',failed:'处理失败'};
const SEGMENTS_PER_PAGE=20;

function clock(seconds:number){
  const value=Math.max(0,Math.floor(seconds));
  const hours=Math.floor(value/3600),minutes=Math.floor(value%3600/60),secs=value%60;
  return hours?`${String(hours).padStart(2,'0')}:${String(minutes).padStart(2,'0')}:${String(secs).padStart(2,'0')}`:`${String(minutes).padStart(2,'0')}:${String(secs).padStart(2,'0')}`;
}
function safeError(cause:unknown){
  const raw=cause instanceof Error?cause.message:'操作失败，请稍后重试。';
  if(/费用|额度|上限|预算|spending|budget/i.test(raw))return '当前案例暂不能继续调用，请由顾问核对后重试。';
  return raw.slice(0,240).replace(/sk[-_][A-Za-z0-9_-]+/gi,'[已隐藏]').replace(/token=[^\s&]+/gi,'token=[已隐藏]');
}

export function TranscriptHints({text,onAccept}:{text:string;onAccept?:(value:string)=>void}){
  const info=useMemo(()=>inspectInsuranceSpeech(text),[text]);
  const labels=info.disputed?info.terms:[...info.terms,...info.amounts,...info.periods];
  if(!labels.length&&!info.warnings.length)return null;
  return <div className="speech-check">
    <b>原话核对</b> <small>仅供核对，不计入客户事实</small>
    {labels.length>0&&<div className="speech-labels">{labels.map(label=><span key={label}>{label}</span>)}</div>}
    {info.warnings.map(warning=><p key={warning}>{warning}</p>)}
    {onAccept&&info.suggestion!==text&&<button type="button" className="text-button" onClick={()=>onAccept(info.suggestion)}>合并缩写空格</button>}
  </div>;
}

export function RecordingPanel({caseId,csrf,onChanged}:Props){
  const [detail,setDetail]=useState<RecordingDetail|null>(null);
  const [segments,setSegments]=useState<RecordingSegment[]>([]);
  const [consent,setConsent]=useState(false);
  const [reviewed,setReviewed]=useState(false);
  const [dirty,setDirty]=useState(false);
  const [reviewPage,setReviewPage]=useState(0);
  const dirtyRef=useRef(false);
  const [browserState,setBrowserState]=useState<BrowserRecordingState>('idle');
  const [duration,setDuration]=useState(0);
  const [busy,setBusy]=useState<string|null>(null);
  const [controllable,setControllable]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [notice,setNotice]=useState<string|null>(null);
  const clientRef=useRef<BrowserRecordingClient|null>(null);
  const audioRef=useRef<HTMLAudioElement|null>(null);
  const audioUrlRef=useRef<string|null>(null);
  const playbackRequest=useRef<AbortController|null>(null);

  const [hints,setHints]=useState<Record<string,RecordingSpeaker>>({});
  const [comparing,setComparing]=useState(false);
  const [hintNote,setHintNote]=useState('');
  const [pitchCache]=useState(()=>createRecordingSpeakerCache());
  const reviewSession=detail?.session?.state==='review'?detail.session.id:null;
  useEffect(()=>()=>pitchCache.clear(),[pitchCache,caseId,reviewSession]);
  const speakerRequest=useRef<AbortController|null>(null);
  const resetHints=useCallback(()=>{
    speakerRequest.current?.abort();
    setComparing(false);setHints({});setHintNote('');
  },[]);

  const applyDetail=useCallback((next:RecordingDetail)=>{
    setDetail(next);setDuration(current=>Math.max(current,next.session?.durationSeconds??0));
    if(next.session)setControllable(true);
    if(!dirtyRef.current)setSegments(next.segments);
  },[]);

  const refresh=useCallback(async(signal:AbortSignal)=>{
    try{
      const next=await loadRecording(caseId,signal);
      if(signal.aborted)return;
      if(next.session?.state==='queued'||next.session?.state==='transcribing'){
        // Older chunks and any unsaved edits are not replaced by a progress response.
        setDetail(previous=>previous&&previous.session?.id===next.session?.id?{...previous,session:next.session}:next);
        setDuration(next.session.durationSeconds);
      }else if(next.session)clientRef.current?.hydrate(next);
      else applyDetail(next);
      setError(null);
    }catch(cause){if(!signal.aborted)setError(safeError(cause));}
  },[applyDetail,caseId]);

  useEffect(()=>{
    resetHints();dirtyRef.current=false;setDirty(false);setReviewed(false);setReviewPage(0);setDuration(0);setControllable(false);setNotice(null);setError(null);
    const client=new BrowserRecordingClient({caseId,csrf,onState:setBrowserState,onDuration:setDuration,onDetail:next=>{applyDetail(next);if(next.leaseToken)setControllable(true);},onError:setError});
    clientRef.current=client;
    const request=new AbortController();
    void refresh(request.signal);
    return()=>{request.abort();speakerRequest.current?.abort();if(clientRef.current===client)clientRef.current=null;void client.dispose();playbackRequest.current?.abort();if(audioUrlRef.current)URL.revokeObjectURL(audioUrlRef.current);audioRef.current?.pause();};
  },[applyDetail,caseId,csrf,refresh,resetHints]);

  const serverState=detail?.session?.state;
  useEffect(()=>{
    if(serverState!=='queued'&&serverState!=='transcribing')return;
    const request=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      await refresh(request.signal);
      if(!request.signal.aborted)timer=setTimeout(poll,1_500);
    };
    timer=setTimeout(poll,1_500);
    return()=>{request.abort();clearTimeout(timer);};
  },[refresh,serverState]);

  useEffect(()=>{
    const warn=(event:BeforeUnloadEvent)=>{
      if(browserState!=='recording'&&browserState!=='uploading'&&browserState!=='finishing')return;
      event.preventDefault();event.returnValue='';
    };
    window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);
  },[browserState]);

  const run=async(name:string,action:()=>Promise<void>)=>{
    setBusy(name);setError(null);setNotice(null);
    try{await action();}
    catch(cause){setError(safeError(cause));}
    finally{setBusy(null);}
  };

  const start=()=>run('start',async()=>{
    if(!consent)throw new Error('请先确认客户已知情并同意录音和云端转写。');
    await clientRef.current?.start();setNotice('录音已开始。系统每 60 秒安全保存一个分段。');
  });
  const resume=()=>run('resume',async()=>{await clientRef.current?.resume();setNotice('录音已恢复。');});
  const pause=()=>run('pause',async()=>{await clientRef.current?.pause();setNotice('麦克风已停止，已完成的分段已保存。');await onChanged();});
  const finish=()=>run('finish',async()=>{await clientRef.current?.finish();setNotice('录音已结束，后台正在逐段转写。');await onChanged();});
  const retryUpload=()=>run('upload',async()=>{await clientRef.current?.retryUploads();setNotice('未上传的录音分段已保存。您可以恢复录音。');});
  const retryServer=()=>run('retry',async()=>{const next=await controlRecording(csrf,{action:'retry',caseId,sessionId:detail?.session?.id});applyDetail(next);setNotice('已重新加入转写队列。');});

  const updateSegment=(id:string,patch:Partial<Pick<RecordingSegment,'speaker'|'text'>>)=>{
    // A correction to a reference invalidates all suggestions for this page.
    if(patch.speaker&&(comparing||advisorSample?.id===id||customerSample?.id===id||
      (hints[id]&&hints[id]!==patch.speaker)))resetHints();
    dirtyRef.current=true;setDirty(true);setReviewed(false);setSegments(values=>values.map(segment=>segment.id===id?{...segment,...patch}:segment));
  };
  const customerCount=useMemo(()=>segments.filter(segment=>segment.speaker==='customer'&&segment.text.trim()).length,[segments]);
  const unclearCount=useMemo(()=>segments.filter(segment=>segment.speaker==='unclear').length,[segments]);
  const reviewPages=Math.max(1,Math.ceil(segments.length/SEGMENTS_PER_PAGE));
  const visibleSegments=segments.slice(reviewPage*SEGMENTS_PER_PAGE,(reviewPage+1)*SEGMENTS_PER_PAGE);
  useEffect(()=>{if(reviewPage>=reviewPages)setReviewPage(reviewPages-1);},[reviewPage,reviewPages]);
  const advisorSample=segments.find(s=>s.speaker==='advisor'&&s.originalText.trim());
  const customerSample=segments.find(s=>s.speaker==='customer'&&s.originalText.trim());
  const compareVoices=async()=>{
    if(!detail||!advisorSample||!customerSample)return;
    const request=new AbortController();
    speakerRequest.current?.abort();
    speakerRequest.current=request;
    setComparing(true);setHints({});setHintNote('');
    try{
      const suggestions=await compareRecordingSpeakers(detail.chunks,visibleSegments,advisorSample,customerSample,async index=>{
        const response=await fetch(`/api/recording?caseId=${encodeURIComponent(caseId)}&audioIndex=${index}`,{cache:'no-store',credentials:'same-origin',signal:request.signal});
        if(!response.ok)throw new Error();
        return new Uint8Array(await response.arrayBuffer());
      },pitchCache);
      if(request.signal.aborted)return;
      setHints(suggestions);
      const count=Object.keys(suggestions).length;
      setHintNote(count?`本页有 ${count} 段声音相近。请回听后逐段选择说话人。`:'没有把握区分声音，请逐段回听。');
    }catch{
      if(!request.signal.aborted)setHintNote('目前无法对比声音，仍可回听并手动选择。');
    }finally{if(!request.signal.aborted)setComparing(false);}
  };
  const confirm=()=>run('confirm',async()=>{
    if(!reviewed)throw new Error('请先确认已经核对说话人和客户原话。');
    if(customerCount===0)throw new Error('请至少标记一条客户原话；顾问发言不能作为客户事实来源。');
    resetHints();
    const next=await controlRecording(csrf,{action:'confirm',caseId,sessionId:detail?.session?.id,segments:segments.map(({id,speaker,text})=>({id,speaker,text:text.trim()}))});
    dirtyRef.current=false;setDirty(false);applyDetail(next);setNotice('客户原话已确认，报告和 PDF 已进入后台生成队列。');await onChanged();
  });

  const play=async(segment:RecordingSegment)=>{
    const index=segment.chunkIndex;
    const chunk=detail?.chunks.find(item=>item.index===index);
    if(!chunk)return;
    const start=Math.max(0,segment.startSeconds-chunk.offsetSeconds-.25);
    const end=segment.endSeconds-chunk.offsetSeconds+.25;
    playbackRequest.current?.abort();
    const request=new AbortController();playbackRequest.current=request;
    setError(null);
    try{
      audioRef.current?.pause();if(audioUrlRef.current)URL.revokeObjectURL(audioUrlRef.current);
      const response=await fetch(`/api/recording?caseId=${encodeURIComponent(caseId)}&audioIndex=${index}`,{cache:'no-store',credentials:'same-origin',signal:request.signal});
      if(!response.ok){const data=await response.json().catch(()=>({error:'无法播放此录音分段。'})) as {error?:string};throw new Error(data.error||'无法播放此录音分段。');}
      const blob=await response.blob();
      if(request.signal.aborted||playbackRequest.current!==request)return;
      audioUrlRef.current=URL.createObjectURL(blob);
      const audio=new Audio(audioUrlRef.current);
      audioRef.current=audio;
      audio.currentTime=start;
      audio.ontimeupdate=()=>{if(audio.currentTime>=end)audio.pause();};
      await audio.play();
    }catch(cause){if(!request.signal.aborted)setError(safeError(cause));}
  };

  if(!detail)return <section className="recording-panel"><div className="recording-loading" role="status">正在读取录音状态…</div>{error&&<div className="inline-error">{error}</div>}</section>;
  const localActive=browserState==='recording'||browserState==='uploading'||browserState==='finishing';
  const recoverable=serverState==='recording'&&!localActive;

  return <section className="recording-panel" aria-labelledby="recording-title">
    <header className="recording-header"><div><span className="eyebrow">长时会谈</span><h2 id="recording-title">录音转写＋会后报告</h2><p>适合顾问和客户一起会谈。录音最长 2 小时，结束后统一转写，不会启动 AI 语音回复。</p></div><span className={`source-pill ${detail.provider==='mock'?'source-warning':''}`}>{detail.provider==='mock'?'模拟转写':'OpenAI 转写'}</span></header>
    {error&&<div className="inline-error" role="alert">{error}</div>}
    {!error&&detail.session?.error&&<div className="inline-error" role="alert">{safeError(new Error(detail.session.error))}</div>}
    {detail.session?.incomplete&&<div className="recording-recovery"><b>这次录音可能不完整</b><p>页面离开或连接中断时，尚未保存的音频可能丢失。请核对已保存的转写；报告会保留不完整标记。</p></div>}
    {notice&&<div className="recording-notice" role="status">{notice}</div>}
    {!detail.session&&<div className="recording-start-card">
      <div className="recording-consent"><b>开始前确认</b><p>客户已知道麦克风会持续录音，音频会分段保存并发送到所选云端服务转写。顾问需要在报告生成前核对说话人和客户原话。</p></div>
      <label className="check-label"><input type="checkbox" checked={consent} onChange={event=>setConsent(event.target.checked)}/>客户已知情并同意本次录音与转写</label>
      <button className="button button-primary" disabled={!consent||Boolean(busy)||!detail.configured} onClick={start}>开始录音</button>
      {!detail.configured&&<p className="recording-hint">转写服务尚未配置，当前无法开始录音。</p>}
    </div>}
    {detail.session&&serverState!=='review'&&serverState!=='confirmed'&&<div className="recording-session-card">
      <div className="recording-meter"><span className={localActive?'recording-pulse':''}/><div><b>{localActive?(browserState==='uploading'?'正在保存分段':'正在录音'):stateNames[serverState!]||serverState}</b><small>{clock(duration)} / 02:00:00 · 已保存 {detail.session.chunkCount} 段</small></div></div>
      {recoverable&&<div className="recording-recovery"><b>这页没有正在运行的麦克风</b><p>刷新或离开页面会丢失尚未保存的片段。点击恢复会更换上传凭证，并从最后一个已保存分段继续。</p></div>}
      {serverState==='queued'||serverState==='transcribing'?<div className="recording-progress"><div><span style={{width:`${detail.session.chunkCount?Math.round(detail.session.transcribedChunks/detail.session.chunkCount*100):0}%`}}/></div><p>已转写 {detail.session.transcribedChunks} / {detail.session.chunkCount} 个分段。可以离开此页面，后台会继续处理。</p></div>:null}
      <div className="recording-actions">
        {localActive&&browserState==='recording'&&<button className="button button-secondary" disabled={Boolean(busy)} onClick={pause}>暂停并保存</button>}
        {(serverState==='paused'||recoverable||browserState==='error')&&<button className="button button-primary" disabled={Boolean(busy)} onClick={resume}>恢复录音</button>}
        {browserState==='error'&&<button className="button button-secondary" disabled={Boolean(busy)} onClick={retryUpload}>重试未上传分段</button>}
        {(localActive||(serverState==='paused'&&controllable))&&<button className="button button-danger" disabled={Boolean(busy)||browserState==='uploading'} onClick={finish}>结束并开始转写</button>}
        {serverState==='failed'&&<button className="button button-secondary" disabled={Boolean(busy)} onClick={retryServer}>重新转写失败分段</button>}
      </div>
    </div>}
    {serverState==='review'&&<div className="transcript-review">
      <div className="recording-review-intro"><div><h3>核对转写和说话人</h3><p>Whisper 不会可靠区分顾问和客户。只有标为“客户”的原话会进入事实提取；“待确认”和“顾问”内容不会成为客户事实。</p></div><span className="status">客户 {customerCount} 条 · 待确认 {unclearCount} 条</span></div>
      {segments.length>2&&<div className="speaker-compare">
        <div><b>辅助区分两位说话人</b><p>先回听并各标记一段顾问和客户的清晰发言。浏览器会参考两人各自第一段标注的音高，只提示本页相似声音，不自动选择。</p>
        {hintNote&&<p role="status">{hintNote}</p>}</div>
        <button type="button" className="button button-secondary" disabled={comparing||!!busy||!advisorSample||!customerSample} onClick={()=>void compareVoices()}>{comparing?'正在对比…':'对比本页声音'}</button>
      </div>}
      {reviewPages>1&&<nav className="recording-pagination" aria-label="转写复核分页"><button className="button button-secondary" disabled={reviewPage===0} onClick={()=>{resetHints();setReviewPage(page=>page-1);}}>上一页</button><span>第 {reviewPage+1} / {reviewPages} 页 · 共 {segments.length} 段</span><button className="button button-secondary" disabled={reviewPage===reviewPages-1} onClick={()=>{resetHints();setReviewPage(page=>page+1);}}>下一页</button></nav>}
      <div className="recording-segments">{visibleSegments.map(segment=><article key={segment.id} className={`recording-segment speaker-${segment.speaker}`}>
        <div className="recording-segment-meta"><span>{clock(segment.startSeconds)}–{clock(segment.endSeconds)}</span><button className="text-button" type="button" onClick={()=>void play(segment)}>播放此段</button></div>
        {!segment.originalText&&<p className="recording-hint">这段有声音，未转出文字。请回听后补录原话。若只有杂音或听不清，保留“待确认”并留空。</p>}
        {segment.speaker==='unclear'&&hints[segment.id]&&<p className="speaker-advice">声音接近{speakerNames[hints[segment.id]]}，请回听确认</p>}
        <label>说话人<select value={segment.speaker} onChange={event=>updateSegment(segment.id,{speaker:event.target.value as RecordingSpeaker})}>{Object.entries(speakerNames).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
        <label>核对后的文字<textarea value={segment.text} maxLength={4000} onChange={event=>updateSegment(segment.id,{text:event.target.value})}/></label>
        <TranscriptHints text={segment.text} onAccept={text=>updateSegment(segment.id,{text})}/>
        {segment.originalText&&segment.text!==segment.originalText&&<details><summary>查看原始转写</summary><p>{segment.originalText}</p></details>}
      </article>)}</div>
      <label className="check-label recording-review-check"><input type="checkbox" checked={reviewed} onChange={event=>setReviewed(event.target.checked)}/>我已核对说话人和文字；只有客户亲自陈述的内容被标为“客户”</label>
      <div className="recording-actions"><button className="button button-primary" disabled={Boolean(busy)||!reviewed||customerCount===0} onClick={confirm}>确认客户原话并生成报告</button>{dirty&&<span className="recording-hint">修改尚未确认</span>}</div>
    </div>}
    {serverState==='confirmed'&&<div className="recording-complete"><b>客户原话已保存，报告正在后台处理</b><p>原始录音已从应用存储清除。报告与 PDF 就绪后可到“内部报告”查看；当前状态不代表报告已经生成成功。</p></div>}
  </section>;
}
