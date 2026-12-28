'use client';

import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import type { Bootstrap, Case, Category, FactStatus, Message, ProfileField, ReportRecord } from '../lib/domain';
import { BrowserVoiceClient, type BrowserVoiceState } from '../lib/browser-voice';
import { factLabels, demandStatusLabels, formatFactValue } from '../lib/report-labels';
import { presentKnowledgeSources, presentReport } from '../lib/report-presentation';
import { RecordingPanel, TranscriptHints } from './recording-panel';
import { UsageReconciliationPanel } from './usage-reconciliation-panel';
import { MaterialLibrary } from './material-library';

type ActionBody = Record<string, unknown> & { action: string };
type ActionResult = Record<string, unknown> & { error?: string; caseId?: string; nextCaseId?: string | null };
type ActionFn = (body: ActionBody, options?: { caseId?: string; noRefresh?: boolean }) => Promise<ActionResult | null>;
type Toast = { kind: 'success' | 'error' | 'info'; text: string } | null;

function responseStatusLabel(status:Message['responseStatus']) { return status==='cancelled'?'回复已中断':status==='incomplete'||status==='failed'?'回复未完整生成':''; }

const categories: { id: Category; title: string; caption: string }[] = [
  { id: 'life', title: '人寿', caption: '家庭责任与已有保障' },
  { id: 'disability_income', title: '伤残保险', caption: '收入中断与工作保障' },
  { id: 'annuity', title: '年金', caption: '退休目标与资金安排' },
  { id: 'ltc', title: '长期护理', caption: '照护偏好与家庭支持' },
];

const roleNames = { advisor: '顾问', reviewer: 'Charles 审核人', admin: '管理员' } as const;
const statusNames: Record<string, string> = {
  ...demandStatusLabels,
  new: '尚未访谈', draft: '报告草稿', needs_report: '待生成报告', interviewing: '访谈进行中', ended: '访谈已结束', report_ready: '报告已生成', reviewed: '已复核',
  pending_review: '待复核', approved: '已复核', returned: '退回补问', quote_handoff: '已转现有报价流程',
  recording: '会谈录音中', recording_paused: '录音已暂停', transcribing: '会谈转写中', transcript_review: '待核对转写',
};
const factStatusNames: Record<FactStatus, string> = {
  confirmed: '已确认', reported_unverified: '客户自述·待核验', unknown: '不知道', declined: '不愿提供', conflicting: '存在冲突',
};
const moneyFactKeys = new Set(['income','expenses','debt','reserve','assets','budget']);
type ReviewScope = 'pending' | 'all';
function inReviewScope(record:Case, scope:ReviewScope) {
  return Boolean(record.assignedReviewerId) && (scope==='all' || record.status==='pending_review');
}

function Icon({ name }: { name: 'search' | 'plus' | 'user' | 'chat' | 'file' | 'review' | 'settings' | 'trash' | 'exit' | 'mic' | 'mute' | 'send' | 'pause' | 'play' | 'speaker' | 'close' | 'check' | 'alert' | 'download' | 'retry' }) {
  const paths: Record<string, React.ReactNode> = {
    trash: <><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/></>,
    search: <><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></>, plus: <><path d="M12 5v14M5 12h14"/></>,
    user: <><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></>, chat: <path d="M21 15a4 4 0 0 1-4 4H8l-5 3 1.7-5A8 8 0 1 1 21 15Z"/>,
    file: <><path d="M6 2h9l4 4v16H6z"/><path d="M15 2v5h5M9 12h6M9 16h6"/></>, review: <><path d="M5 3h14v18H5z"/><path d="m8 10 2 2 5-5M8 16h8"/></>,
    settings: <><circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1l2-1.5-2-3.4-2.4 1a8 8 0 0 0-1.7-1L14.5 3h-5l-.4 3.1a8 8 0 0 0-1.7 1L5 6.1 3 9.5 5 11a7 7 0 0 0 0 2l-2 1.5L5 18l2.4-1a8 8 0 0 0 1.7 1l.4 3h5l.4-3a8 8 0 0 0 1.7-1l2.4 1 2-3.5-2-1.5a7 7 0 0 0 .1-1Z"/></>,
    exit: <><path d="M10 17l5-5-5-5M15 12H3M21 3v18h-7"/></>, mic: <><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4"/></>,
    mute: <><path d="m4 4 16 16M9.5 5.5V5a2.5 2.5 0 0 1 5 0v6M7 11a5 5 0 0 0 8 4M19 11a7 7 0 0 1-.8 3.2M12 18v4"/></>, send: <path d="m3 3 18 9-18 9 4-9-4-9Zm4 9h14"/>,
    play: <path d="m8 4 12 8-12 8V4Z"/>, pause: <><path d="M9 5v14M15 5v14"/></>, speaker: <><path d="M11 5 6 9H3v6h3l5 4zM15 9a4 4 0 0 1 0 6M18 6a8 8 0 0 1 0 12"/></>, close: <path d="m6 6 12 12M18 6 6 18"/>,
    check: <path d="m5 12 4 4L19 6"/>, alert: <><path d="M12 3 2 21h20L12 3Z"/><path d="M12 9v5M12 18h.01"/></>, download: <><path d="M12 3v12M7 11l5 5 5-5M4 21h16"/></>, retry: <><path d="M20 6v6h-6M4 18v-6h6"/><path d="M18 9a7 7 0 0 0-12-2L4 12M6 15a7 7 0 0 0 12 2l2-5"/></>,
  };
  return <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">{paths[name]}</svg>;
}

async function getBootstrap(caseId?: string): Promise<Bootstrap> {
  const params=new URLSearchParams(window.location.search);
  const url = params.has('review')?'/api/bootstrap?'+new URLSearchParams({caseId:params.get('caseId')||'',review:params.get('review')||''}):caseId ? `/api/bootstrap?caseId=${encodeURIComponent(caseId)}` : '/api/bootstrap';
  const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
  if(response.status===404&&caseId){
    const problem=await response.json().catch(()=>null) as {code?:string}|null;
    if(problem?.code==='CASE_NOT_FOUND')return getBootstrap();
  }
  if (!response.ok) throw new Error('无法读取当前会话，请刷新重试。');
  return response.json() as Promise<Bootstrap>;
}

export default function Home() {
  const [data, setData] = useState<Bootstrap | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState<Toast>(null);
  const [handback, setHandback] = useState(false);
  const selectedCaseIdRef = useRef<string | undefined>(undefined);
  const refreshVersion = useRef(0);
  const sessionCheckPending = useRef(false);
  const initialBootstrap = useRef<Promise<Bootstrap> | null>(null);
  const bootstrapLoaded = useRef(false);
  const sessionChannel = useRef<BroadcastChannel | null>(null);
  const sessionMode = data?.mode;
  const sessionUserId = data?.user?.id;

  const refresh = useCallback(async (caseId?: string, checkSession = false) => {
    if(checkSession)sessionCheckPending.current=true;
    // Polls already scheduled by the mounted workspace cannot supersede a
    // security check, including if their responses arrive after that check.
    const version=sessionCheckPending.current&&!checkSession?0:++refreshVersion.current;
    // Share the first request so concurrent focus events cannot create competing session cookies.
    const request = bootstrapLoaded.current ? getBootstrap(caseId ?? selectedCaseIdRef.current) : initialBootstrap.current ??= getBootstrap(caseId ?? selectedCaseIdRef.current);
    try {
      const next=await request; bootstrapLoaded.current=true;
      if(version===refreshVersion.current){
        if (next.mode === 'client' || next.mode === 'anonymous') selectedCaseIdRef.current = undefined;
        else selectedCaseIdRef.current = next.activeCase?.id;
        setData(next);
      }
      return next;
    } catch(error) {
      // A failed check must not reveal a cached workspace from an unverified session.
      if(version===refreshVersion.current){setData(null);selectedCaseIdRef.current=undefined;}
      throw error;
    } finally {
      if(initialBootstrap.current===request)initialBootstrap.current=null;
      if(version===refreshVersion.current){sessionCheckPending.current=false;setLoading(false);}
    }
  }, []);

  const verifySession=useCallback(()=>{setLoading(true);void refresh(undefined,true).catch(()=>undefined);},[refresh]);

  const discardWorkspace=useCallback(()=>{
    // A confirmed access-boundary change must discard private DOM immediately,
    // even while the replacement bootstrap is delayed or fails.
    ++refreshVersion.current;
    sessionCheckPending.current=true;
    selectedCaseIdRef.current=undefined;
    setData(null);setLoading(true);
  },[]);

  useEffect(() => {
    refresh(undefined,true).catch((error: Error) => setToast({ kind: 'error', text: error.message }));
  }, [refresh]);

  useEffect(() => {
    const visibility = () => { if (document.visibilityState === 'visible') verifySession(); };
    window.addEventListener('focus', verifySession);
    window.addEventListener('pageshow', verifySession);
    document.addEventListener('visibilitychange', visibility);
    return () => { window.removeEventListener('focus', verifySession); window.removeEventListener('pageshow', verifySession); document.removeEventListener('visibilitychange', visibility); };
  }, [verifySession]);

  useEffect(() => {
    if (!sessionMode) return;
    const channel = new BroadcastChannel('aeconn-session-mode');
    sessionChannel.current=channel;
    channel.postMessage({ mode: sessionMode, userId: sessionUserId ?? null, at: Date.now() });
    channel.onmessage = event=>{
      if(sessionMode==='advisor'&&(event.data?.type==='session-boundary'||event.data?.mode==='client'||event.data?.mode==='anonymous'))discardWorkspace();
      verifySession();
    };
    return () => { sessionChannel.current=null;channel.close(); };
  }, [sessionMode, sessionUserId, verifySession, discardWorkspace]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const act = useCallback(async (body: ActionBody, options?: { caseId?: string; noRefresh?: boolean }) => {
    if (!data) return null;
    setBusy(body.action);
    try {
      const response = await fetch('/api/action', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'content-type': 'application/json', 'x-csrf-token': data.csrf }, body: JSON.stringify(body),
      });
      const result = await response.json() as ActionResult;
      if (!response.ok) throw new Error(result.error || '操作未完成，请重试。');
      if(body.action==='review')setToast({kind:'success',text:body.decision==='approved'?'已批准这份报告':'已退回顾问补充'});
      if(body.action==='enterClient'){
        sessionChannel.current?.postMessage({type:'session-boundary'});
        discardWorkspace();
        await refresh(undefined,true);
        return result;
      }
      if(['deleteCase','restoreCase','purgeCase'].includes(body.action))sessionChannel.current?.postMessage({type:'cases-changed'});
      if (body.action === 'login' || body.action === 'logout') selectedCaseIdRef.current = undefined;
      if (!options?.noRefresh) await refresh(options?.caseId ?? result.caseId);
      return result;
    } catch (error) {
      const text = error instanceof Error ? error.message : '操作未完成，请重试。';
      setToast({ kind: 'error', text });
      throw error;
    } finally { setBusy(''); }
  }, [data, refresh, discardWorkspace]);

  if (loading && data?.mode !== 'advisor') return <LoadingScreen />;
  if (!data) return <main className="loading-screen"><Brand/><p role="alert">无法确认当前登录状态，请重新连接。</p><button className="button button-primary" onClick={verifySession}>重新连接</button></main>;
  if (data.mode === 'anonymous') return <LoginScreen publicAccess={Boolean(data.publicAccess)} sharedDemo={Boolean(data.sharedDemo)} busy={busy === 'login'} onLogin={async (email, password) => { await act({ action: 'login', email, password }); }} toast={toast} />;
  if (data.mode === 'client') return <ClientAssistant data={data} busy={busy} act={act} refresh={refresh} setHandback={setHandback} setToast={setToast} />;
  // File pickers trigger focus checks. Mask the existing tree instead of unmounting
  // its file inputs/drafts; a different session or access boundary still resets it.
  const workspaceKey=JSON.stringify([data.csrf,data.user?.id,data.user?.role,data.user?.orgId,data.user?.accessScope,data.publicAccess,data.sharedDemo]);
  return <>{loading&&<LoadingScreen/>}<div hidden={loading} inert={loading}><InternalWorkspace key={workspaceKey} data={data} busy={busy} act={act} refresh={refresh} handback={handback} setHandback={setHandback} setToast={setToast} toast={toast} selectedCaseIdRef={selectedCaseIdRef} /></div></>;
}

function LoadingScreen() {
  return <main className="loading-screen"><Brand /><div className="loader"/><p>正在恢复安全会话…</p></main>;
}

function Brand({ compact = false }: { compact?: boolean }) {
  return <div className={`brand ${compact ? 'brand-compact' : ''}`}><span className="brand-mark">A</span><span><b>Aeconn</b><small>PRIVATE ADVISORY</small></span></div>;
}

function ToastView({ toast }: { toast: Toast }) {
  if (!toast) return null;
  return <div role="status" className={`toast toast-${toast.kind}`}><Icon name={toast.kind === 'error' ? 'alert' : 'check'} />{toast.text}</div>;
}

function LoginScreen({ busy, onLogin, toast, sharedDemo, publicAccess }: { busy:boolean; onLogin:(email:string,password:string)=>Promise<void>; toast:Toast; sharedDemo:boolean; publicAccess:boolean }) {
  const sharedAccess=sharedDemo||publicAccess;
  const [email, setEmail] = useState(sharedAccess?'':'advisor1@aeconn.example');
  const [password, setPassword] = useState(sharedAccess?'':'AeconnDemo!2026');
  return <main className="login-page">
    <section className="login-story">
      <Brand /><div className="story-copy"><span className="eyebrow">专注于人，也专注于每一个细节</span><h1>认真倾听，<br/>从容规划。</h1><p>采集客户情况、整理来源、生成内部报告，再由 Charles 复核。这个 Demo 仅使用合成资料。</p></div>
      <div className="trust-note"><Icon name="check"/><span>服务端权限隔离 · 模拟分析明确标识 · 邮件仅预览</span></div>
    </section>
    <section className="login-panel"><form className="login-card" onSubmit={(event) => { event.preventDefault(); void onLogin(email, password); }}>
      <div><span className="demo-pill">{publicAccess?'共享语音测试版':sharedDemo?'共享模拟测试版':'合成数据 Demo'}</span><h2>欢迎回来</h2><p>{sharedAccess?'使用邀请人提供的测试账号登录':'登录 Aeconn 内部工作台'}</p></div>
      <label>工作邮箱<input name="email" type="email" autoComplete="username" value={email} onChange={e=>setEmail(e.target.value)} required /></label>
      <label>密码<input name="password" type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required /></label>
      <button className="button button-primary button-full" disabled={busy}>{busy ? '正在验证…' : '登录工作台'}</button>
      {!sharedAccess&&<details className="demo-accounts"><summary>查看本地演示账号</summary><p>顾问：advisor1@aeconn.example</p><p>审核：charles@aeconn.example</p><p>管理员：admin@aeconn.example</p><p>密码：AeconnDemo!2026</p></details>}
      <p className="privacy-copy">{publicAccess?'已接入 OpenAI 实时语音。请仅使用虚构资料，允许麦克风后开始对话。':sharedDemo?'此版本使用模拟回复，不启用真实 AI 或连续语音。请仅使用虚构客户资料。':'仅供本地演示，请勿录入真实客户资料。'}</p>
    </form></section><ToastView toast={toast}/>
  </main>;
}

const caseSortOptions={updated_desc:'最近更新',updated_asc:'最早更新',created_desc:'最新建档',created_asc:'最早建档',name:'客户姓名'} as const;

function InternalWorkspace({ data, busy, act, refresh, handback, setHandback, setToast, toast, selectedCaseIdRef }: { data:Bootstrap; busy:string; act:ActionFn; refresh:(caseId?:string)=>Promise<Bootstrap>; handback:boolean; setHandback:(value:boolean)=>void; setToast:(v:Toast)=>void; toast:Toast; selectedCaseIdRef:React.MutableRefObject<string|undefined> }) {
  const [nav, setNav] = useState<'workspace'|'review'|'settings'|'trash'|'materials'>(data.user?.role === 'admin' ? 'settings' : data.user?.role === 'reviewer' ? 'review' : 'workspace');
  const [search, setSearch] = useState('');
  const [caseSort, setCaseSort] = useState<keyof typeof caseSortOptions>('updated_desc');
  const [newClient, setNewClient] = useState(false);
  const [reportOpen, setReportOpen] = useState(data.user?.role==='reviewer');
  const [reviewScope, setReviewScope] = useState<ReviewScope>('pending');

  const [mobileDetail, setMobileDetail] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Case | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<Case | null>(null);
  const selectionVersion = useRef(0);
  const scopedCases = nav==='review' ? data.cases.filter(item=>inReviewScope(item,reviewScope)) : data.cases;
  const activeCase = data.activeCase && scopedCases.some(item=>item.id===data.activeCase?.id) ? data.activeCase : null;
  const activeCaseId = data.activeCase?.id;
  const reportJob = data.reportJob;
  const caseDateKey=caseSort.startsWith('created_')?'createdAt':'updatedAt';
  const filteredCases = scopedCases.filter(item => (item.clientName || '').toLowerCase().includes(search.trim().toLowerCase())).sort((left,right)=>{
    if(caseSort==='name')return (left.clientName||'').localeCompare(right.clientName||'','zh-CN',{numeric:true,sensitivity:'base'});
    const difference=Date.parse(left[caseDateKey])-Date.parse(right[caseDateKey]);
    return caseSort.endsWith('_asc')?difference:-difference;
  });
  const reviewTitle = reviewScope==='all' ? '已交接案例' : data.user?.role==='reviewer' ? '等我批准' : '待 Charles 复核';
  const reviewDescription = reviewScope==='all' ? '查看已交接案例的当前状态，包括已复核、退回补问和后续更新。' : data.user?.role==='reviewer' ? '仅显示分配给您的待复核案例。' : '仅显示已提交给 Charles、等待复核的案例。报告草稿请在“客户”中处理。';
  const reviewEmptyDescription = data.user?.role==='reviewer' ? '顾问提交并分配给您的案例会出现在这里。' : '在“客户”的内部报告中提交 Charles 复核后，案例会出现在这里。';

  useEffect(()=>{
    const shouldPoll=Boolean(document.visibilityState==='visible'&&activeCaseId&&reportJob?.caseId===activeCaseId&&(reportJob.status==='queued'||reportJob.status==='generating'||reportJob.status==='ready'&&data.reports.length===0));
    if(!shouldPoll)return;
    const timer=window.setTimeout(()=>void refresh(activeCaseId),750);
    return()=>window.clearTimeout(timer);
  },[activeCaseId,data.reports.length,refresh,reportJob?.caseId,reportJob?.status]);

  useEffect(()=>{
    if(data.user?.role!=='advisor'||data.activeCase?.status!=='pending_review'||!activeCaseId)return;
    const pending=data.notifications.some(j=>j.type==='review_request'&&j.status==='pending');
    const timer=window.setInterval(()=>{if(!document.hidden&&!busy)void refresh(activeCaseId).catch(()=>undefined);},pending?1500:8000);
    return ()=>window.clearInterval(timer);
  },[activeCaseId,busy,data.user?.role,data.activeCase?.status,data.notifications,refresh]);
  async function selectCase(item: Case) {
    const version=++selectionVersion.current;
    selectedCaseIdRef.current = item.id; setDeleteTarget(null); setReportOpen(nav==='review');
    try { await refresh(item.id); if(version===selectionVersion.current)setMobileDetail(true); }
    catch(error) { setToast({kind:'error',text:error instanceof Error?error.message:'无法读取案例，请重试。'}); }
  }
  async function openCaseList(nextNav:'workspace'|'review', scope:ReviewScope='pending') {
    ++selectionVersion.current;
    setNav(nextNav);setReviewScope(scope);setSearch('');setMobileDetail(false);setDeleteTarget(null);setReportOpen(nextNav==='review');
    const candidates=nextNav==='review'?data.cases.filter(item=>inReviewScope(item,scope)):data.cases;
    const selected=candidates.find(item=>item.id===data.activeCase?.id)??candidates[0];
    selectedCaseIdRef.current=selected?.id;
    try { await refresh(selected?.id); }
    catch(error) { setToast({kind:'error',text:error instanceof Error?error.message:'无法读取案例，请重试。'}); }
  }
  async function deleteCase() {
    if (!deleteTarget) return;
    const result = await act({action:'deleteCase',caseId:deleteTarget.id},{noRefresh:true});
    const nextCaseId = typeof result?.nextCaseId === 'string' ? result.nextCaseId : undefined;
    selectedCaseIdRef.current = nextCaseId;
    setDeleteTarget(null);
    setReportOpen(false);
    await refresh(nextCaseId);
    setToast({kind:'success',text:'案例已从列表移除，历史资料仍然保留。'});
  }
  async function logout() { await act({action:'logout'}); }
  async function restoreCase(record:Case) {
    try {
      const result=await act({action:'restoreCase',caseId:record.id},{noRefresh:true});
      if(!result)return;
      selectedCaseIdRef.current=record.id;
      await refresh(record.id);
      setNav('workspace');setMobileDetail(true);setReportOpen(false);
      setToast({kind:'success',text:'案例已还原，访谈记录与报告可以继续查看。'});
    } catch(error) { setToast({kind:'error',text:error instanceof Error?error.message:'还原未完成，请重试。'}); }
  }
  async function purgeCase() {
    if(!purgeTarget)return;
    try {
      const result=await act({action:'purgeCase',caseId:purgeTarget.id,confirmation:'永久删除'},{noRefresh:true});
      if(!result)return;
      setPurgeTarget(null);selectedCaseIdRef.current=undefined;
      await refresh();
      setToast({kind:'success',text:'案例及本应用中的历史资料已彻底删除，无法还原。'});
    } catch(error) { setToast({kind:'error',text:error instanceof Error?error.message:'删除未完成，请重试。'}); }
  }
  const link=new URLSearchParams(window.location.search).get('review');
  if(link){
    const target=data.notifications.find(j=>j.type==='review_request'&&j.id===link);
    const report=data.reports.find(r=>r.version===target?.reportVersion&&r.snapshotId===target?.snapshotId);
    return <main className="approval-letter">
      <nav><form action="/" method="get"><button className="text-button" type="submit">返回工作台</button></form><button className="text-button" onClick={()=>void logout()}>退出</button></nav>
      {data.user?.role==='reviewer'&&report?<ReportView key={report.snapshotId} data={data} report={report} act={act} busy={busy}/>:
        <EmptyState title="无法打开这份报告" body="请使用被分配的 Charles 账号登录，并确认审批链接完整。"/>}
      <ToastView toast={toast}/>
    </main>;
  }
  if (data.user?.role === 'admin') return <AdminScreen data={data} busy={busy} act={act} refresh={refresh} logout={logout} toast={toast}/>;

  return <main className="app-shell">
    <aside className="rail"><Brand compact/><p className="rail-caption">{data.user?.role==='reviewer'?'复核工作室':'顾问工作室'}</p><span className="rail-overline">工作空间</span><nav aria-label="主导航">
      {data.user?.role === 'advisor' && <button className={nav==='workspace'?'active':''} aria-current={nav==='workspace'?'page':undefined} onClick={()=>void openCaseList('workspace')}><Icon name="chat"/><span>客户</span></button>}
      <button className={nav==='review'?'active':''} aria-current={nav==='review'?'page':undefined} onClick={()=>void openCaseList('review')}><Icon name="review"/><span>{data.user?.role === 'reviewer'?'审核':'复核'}</span></button>
      <button className={nav==='settings'?'active':''} aria-current={nav==='settings'?'page':undefined} onClick={()=>setNav('settings')}><Icon name="settings"/><span>设置</span></button>
      {data.user?.role==='reviewer'&&!data.publicAccess&&!data.sharedDemo&&<button className={nav==='materials'?'active':''} aria-current={nav==='materials'?'page':undefined} onClick={()=>setNav('materials')}><Icon name="file"/><span>资料库</span></button>}
      {data.user?.role==='advisor'&&<button className={nav==='trash'?'active':''} aria-current={nav==='trash'?'page':undefined} onClick={()=>{setNav('trash');void refresh().catch((error:Error)=>setToast({kind:'error',text:error.message}));}}><Icon name="trash"/><span>已删除案例</span></button>}
    </nav><div className="rail-note"><span aria-hidden="true">A</span><p>每一份规划，<br/>从认真倾听开始。</p></div><button className="rail-profile" onClick={()=>setNav('settings')}><span className="avatar">{data.user?.name.slice(0,1)}</span><span className="rail-profile-copy"><b>{data.user?.name}</b><small>{roleNames[data.user!.role]}</small></span><Icon name="settings"/></button></aside>

    {(nav === 'workspace' || nav === 'review') && <aside className={`case-sidebar ${mobileDetail ? 'mobile-hide' : ''}`}>
      <header><div><span className="eyebrow">{nav==='review'?'交接队列':'客户工作区'}</span><h2>{nav==='review'?reviewTitle:'我的客户'}<span className="case-count">{scopedCases.length}</span></h2></div>{data.user?.role==='advisor' && nav==='workspace' && <button className="icon-button" aria-label="新建客户" onClick={()=>setNewClient(true)}><Icon name="plus"/></button>}</header>
      {nav==='review'&&<div className="review-queue-controls"><label>复核范围<select value={reviewScope} onChange={event=>void openCaseList('review',event.target.value as ReviewScope)}><option value="pending">待复核</option><option value="all">全部已交接</option></select></label><p>{reviewDescription}</p></div>}
      <label className="search-field"><Icon name="search"/><input aria-label="搜索客户或案例" value={search} onChange={e=>setSearch(e.target.value)} placeholder="搜索客户或案例"/></label>
      <div className="directory-summary"><span>{filteredCases.length} 份案例</span><select className="case-sort" aria-label="案例排序" value={caseSort} onChange={event=>setCaseSort(event.target.value as keyof typeof caseSortOptions)}>{Object.entries(caseSortOptions).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></div><div className="case-list">{filteredCases.map(item=><button key={item.id} className={`case-item ${activeCase?.id===item.id?'selected':''}`} onClick={()=>void selectCase(item)}>
        <span className="avatar avatar-soft">{(item.clientName||'客').slice(0,1)}</span><span className="case-copy"><b>{item.clientName||'合成客户'}</b><small>{statusNames[item.status]||item.status}</small></span><time dateTime={item[caseDateKey]} title={`${caseDateKey==='createdAt'?'建档时间':'更新时间'}：${new Date(item[caseDateKey]).toLocaleString('zh-CN')}`}>{new Date(item[caseDateKey]).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'})}</time>
      </button>)}</div>
      {filteredCases.length===0 && <EmptyState title={search.trim()?'没有匹配的案例':nav==='review'?(reviewScope==='pending'?'暂无待复核案例':'暂无已交接案例'):'暂无客户案例'} body={search.trim()?'换个关键词试试。':nav==='review'?reviewEmptyDescription:'建立一位合成客户即可开始。'}/>}
    </aside>}

    <section className={`workspace ${nav==='settings'||nav==='trash'||nav==='materials'?'no-sidebar':''} ${mobileDetail||nav==='settings'||nav==='trash'||nav==='materials'?'mobile-show':''}`}>
      <header className="workspace-header"><div>{nav!=='settings'&&nav!=='trash'&&nav!=='materials'&&<button className="icon-button mobile-back" aria-label="返回案例列表" onClick={()=>setMobileDetail(false)}>‹</button>}<div className="workspace-title"><h1>{nav==='settings'?'账户设置':nav==='trash'?'已删除案例':nav==='materials'?'参考资料库':activeCase?.clientName||'选择一个案例'}</h1></div>{activeCase && nav!=='settings'&&nav!=='trash'&&nav!=='materials' && <span className={`status status-${activeCase.status}`}>{statusNames[activeCase.status]||activeCase.status}</span>}</div><div className="header-actions">{data.demo&&<span className="demo-pill">{data.publicAccess?'共享语音测试版':data.sharedDemo?'共享模拟测试版':'合成数据'}</span>}<button className="text-button" onClick={()=>void logout()}><Icon name="exit"/>退出</button></div></header>
      {data.publicAccess&&<p className="shared-demo-notice">真实 AI 与连续语音测试 · 仅使用虚构资料 · 允许麦克风后开始 · 邮件仅预览</p>}
      {data.sharedDemo&&<p className="shared-demo-notice">仅使用虚构资料 · 文字回复与报告由演示规则生成 · 邮件仅预览 · 真实连续语音未启用</p>}
      {nav==='materials'&&data.user?.role==='reviewer' ? <MaterialLibrary csrf={data.csrf} cases={data.cases} activeCaseId={activeCase?.id}/> : nav==='settings'||nav==='materials' ? <UserSettings user={data.user!}/> : nav==='trash' ? <DeletedCases cases={data.deletedCases??[]} busy={Boolean(busy)} onRestore={restoreCase} onPurge={setPurgeTarget}/> : activeCase ? <CaseWorkspace key={`${nav}:${activeCase.id}`} data={data} busy={busy} act={act} reportOpen={reportOpen} reviewMode={nav==='review'} setReportOpen={setReportOpen} setToast={setToast} onDelete={()=>setDeleteTarget(activeCase)} onRefresh={async()=>{await refresh(activeCase.id);}}/> : nav==='review' ? <div className="welcome-workspace"><h2>{scopedCases.length?'请选择一个复核案例':'当前没有可查看的复核案例'}</h2><p>{scopedCases.length?'从左侧列表选择案例，查看报告与来源。':reviewDescription}</p></div> : <WelcomeWorkspace advisor={data.user?.name||''} onNew={()=>setNewClient(true)} reviewer={data.user?.role==='reviewer'}/>}{/* Materials are reviewer-only even if stale UI state survives a session change. */}
    </section>
    {newClient && <NewClientModal busy={busy==='createClient'} onClose={()=>setNewClient(false)} onSubmit={async form=>{ const result=await act({action:'createClient',...form}); setNewClient(false); selectedCaseIdRef.current=result?.caseId; setToast({kind:'success',text:'客户档案与首个案例已建立。'}); }}/>}
    {deleteTarget && <DeleteCaseModal caseRecord={deleteTarget} busy={busy==='deleteCase'} onClose={()=>setDeleteTarget(null)} onConfirm={deleteCase}/>}
    {purgeTarget&&<PurgeCaseModal key={purgeTarget.id} caseRecord={purgeTarget} busy={busy==='purgeCase'} onClose={()=>setPurgeTarget(null)} onConfirm={purgeCase}/>}
    {handback&&<HandbackBanner onClose={()=>setHandback(false)}/>}<ToastView toast={toast}/>
  </main>;
}

function EmptyState({ title, body }: {title:string;body:string}) { return <div className="empty-state"><span>○</span><b>{title}</b><p>{body}</p></div>; }

function DeletedCases({cases,busy,onRestore,onPurge}:{cases:Case[];busy:boolean;onRestore:(record:Case)=>Promise<void>;onPurge:(record:Case)=>void}) {
  const [search,setSearch]=useState('');
  const filtered=cases.filter(record=>(record.clientName||'').toLowerCase().includes(search.trim().toLowerCase()));
  return <div className="trash-view"><div className="section-heading"><div><h2>已删除案例</h2><p>还原后可继续查看访谈和报告；彻底删除后无法恢复。</p></div><span className="source-pill">{cases.length} 个案例</span></div><label className="search-field"><Icon name="search"/><input aria-label="搜索已删除案例" placeholder="搜索客户或案例" value={search} onChange={event=>setSearch(event.target.value)}/></label>
    <div className="trash-list">{filtered.map(record=><article className="trash-card" key={record.id} aria-label={record.clientName||'已删除案例'}><div className="trash-case-info"><h3>{record.clientName||'未命名案例'}</h3><p>删除于 {record.deletedAt?new Date(record.deletedAt).toLocaleString('zh-CN'):'未记录时间'}</p><small>{statusNames[record.status]||record.status} · {record.reportVersion>0?`报告 v${record.reportVersion}`:'尚无报告'}</small></div><div className="trash-actions"><button className="button button-secondary" disabled={busy} onClick={()=>void onRestore(record)}><Icon name="retry"/>还原</button><button className="button button-danger" disabled={busy} onClick={()=>onPurge(record)}><Icon name="trash"/>彻底删除</button></div></article>)}</div>
    {!filtered.length&&<EmptyState title={cases.length?'没有匹配的案例':'暂无已删除案例'} body={cases.length?'换个关键词试试。':'从客户列表删除的案例会显示在这里。'}/>}
  </div>;
}

function PurgeCaseModal({caseRecord,busy,onClose,onConfirm}:{caseRecord:Case;busy:boolean;onClose:()=>void;onConfirm:()=>Promise<void>}) {
  const [confirmation,setConfirmation]=useState('');
  return <div className="modal-backdrop" role="presentation" onMouseDown={event=>{if(!busy&&event.target===event.currentTarget)onClose();}}><section className="modal delete-case-modal" role="dialog" aria-modal="true" aria-labelledby="purge-case-title" aria-describedby="purge-case-description" onKeyDown={event=>{if(event.key==='Escape'&&!busy)onClose();}}><header><div><span className="eyebrow">不可恢复</span><h2 id="purge-case-title">彻底删除案例？</h2></div><button className="icon-button" aria-label="关闭" disabled={busy} onClick={onClose}><Icon name="close"/></button></header><p id="purge-case-description">将永久清除“{caseRecord.clientName||'此案例'}”在本应用中的访谈、事实、全部报告与 PDF、邮件预览和复核历史。若客户已无其他案例，其档案也会删除。</p><p className="helper">已下载的文件和已有备份不在本次清除范围内。</p><form onSubmit={event=>{event.preventDefault();if(confirmation==='永久删除'&&!busy)void onConfirm();}}><label>请输入“永久删除”确认<input value={confirmation} onChange={event=>setConfirmation(event.target.value)} autoComplete="off" disabled={busy}/></label><div className="modal-actions"><button type="button" className="button button-secondary" disabled={busy} onClick={onClose}>取消</button><button type="submit" className="button button-danger button-danger-solid" disabled={busy||confirmation!=='永久删除'}>{busy?'正在彻底删除…':'确认彻底删除'}</button></div></form></section></div>;
}

function WelcomeWorkspace({advisor,onNew,reviewer}:{advisor:string;onNew:()=>void;reviewer:boolean}) {
  return <div className="welcome-workspace"><div className="welcome-orb">A</div><span className="eyebrow">您好，{advisor}</span><h2>{reviewer?'从待复核队列开始':'今天，从一段清楚的对话开始。'}</h2><p>{reviewer?'请选择左侧案例，核对来源、缺失信息与四类初步方向。':'先收齐六项基础资料，再将设备交给客户进入受限访谈模式。'}</p>{!reviewer&&<button className="button button-primary" onClick={onNew}><Icon name="plus"/>建立合成客户</button>}</div>;
}

function CaseWorkspace({data,busy,act,reportOpen,reviewMode,setReportOpen,setToast,onDelete,onRefresh}:{data:Bootstrap;busy:string;act:ActionFn;reportOpen:boolean;reviewMode:boolean;setReportOpen:(v:boolean)=>void;setToast:(v:Toast)=>void;onDelete:()=>void;onRefresh:()=>Promise<void>}) {
  const caseRecord=data.activeCase!;
  const client=data.clients.find(item=>item.id===caseRecord.clientId);
  const latest=data.reports[0];
  const canRecord=data.user?.role==='advisor'&&!reviewMode;
  const recordingInProgress=['recording','recording_paused','transcribing','transcript_review'].includes(caseRecord.status);
  const [tab,setTab]=useState<'conversation'|'recording'|'profile'|'report'|'mail'>(reviewMode?'report':recordingInProgress?'recording':'conversation');
  const [recordingOpened,setRecordingOpened]=useState(recordingInProgress);
  const openRecording=()=>{setRecordingOpened(true);setTab('recording');setReportOpen(false);};
  useEffect(()=>{ if(reportOpen)setTab('report'); },[reportOpen]);
  if(data.user?.role==='reviewer')return <div className="workspace-body"><ReportView data={data} report={latest} act={act} busy={busy}/></div>;
  const enterClient=async()=>{try{await act({action:'enterClient',caseId:caseRecord.id});}catch{/* act keeps a failed session refresh on the safe reconnect screen. */}};
  return <>
    <div className="case-banner">
      <div className="dossier-heading"><div className="client-identity"><span className="avatar avatar-large">{(client?.name||'客').slice(0,1)}</span><div><span className="dossier-eyebrow">专属规划档案 · CASE {String(caseRecord.caseNumber||1).padStart(2,'0')}</span><b>{client?.name}</b><span>{client?.state||'州待补充'}<i aria-hidden="true"> · </i>{client?.language||'中文'}</span></div></div><div className="dossier-meta"><span>本次建档</span><b>{new Date(caseRecord.createdAt).toLocaleDateString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit'})}</b></div></div>
      {canRecord && <div className="case-banner-actions"><div className="case-record-actions"><button className="button button-secondary" onClick={()=>void act({action:'createCase',clientId:caseRecord.clientId})} disabled={busy==='createCase'||caseRecord.status==='recording'}><Icon name="plus"/>新案例</button><button className="button button-danger" onClick={onDelete} disabled={busy==='deleteCase'||caseRecord.status==='recording'||caseRecord.status==='transcribing'}><Icon name="trash"/>删除当前案例</button></div><div className="case-session-actions">{!data.publicAccess&&<button className="button button-secondary" onClick={openRecording}><Icon name="mic"/>录音转写＋会后报告</button>}<button className="button button-accent" onClick={()=>void enterClient()} disabled={busy==='enterClient'||recordingInProgress}><Icon name="chat"/>{busy==='enterClient'?'正在切换…':'开始客户访谈'}</button></div></div>}
    </div>
    <nav className="tabs" aria-label="案例详情">
      <button className={tab==='conversation'?'active':''} onClick={()=>setTab('conversation')}>访谈记录</button><button className={tab==='profile'?'active':''} onClick={()=>setTab('profile')}>画像与来源</button><button className={tab==='report'?'active':''} onClick={()=>{setTab('report');setReportOpen(true)}}>内部报告 {latest&&<i>v{latest.version}</i>}</button><button className={tab==='mail'?'active':''} onClick={()=>setTab('mail')}>通知预览</button>
      {canRecord&&!data.publicAccess&&<button className={tab==='recording'?'active':''} onClick={openRecording}>会谈录音</button>}
    </nav>
    <div className="workspace-body">
      {tab==='conversation'&&<ConversationView data={data}/>} {tab==='profile'&&<ProfileView data={data} act={act} busy={busy} setToast={setToast}/>} {tab==='report'&&<ReportView data={data} report={latest} act={act} busy={busy}/>} {tab==='mail'&&<MailView data={data} report={latest} act={act} busy={busy}/>}
      {canRecord&&!data.publicAccess&&recordingOpened&&<div hidden={tab!=='recording'}><RecordingPanel caseId={caseRecord.id} csrf={data.csrf} onChanged={onRefresh}/></div>}
    </div>
  </>;
}

function ConversationView({data}:{data:Bootstrap}) {
  const messages=data.messages;
  return <section className="conversation-view"><div className="timeline-heading"><div><span className="section-kicker">THE CONVERSATION</span><h3>访谈记录</h3><p>每一次倾听，都为下一步规划留下依据。最终转写将作为事实来源。</p></div><span className="source-pill">{data.capabilities.voiceConfigured?'真实语音已配置':'模拟语音／文字记录'}</span></div>
    <div className="message-history">{messages.length?messages.map(message=><article key={message.id} className={`history-message ${message.role}`}><span className="message-role">{message.role==='assistant'?'Aeconn 助手':'客户'}</span><p>{message.text}</p>{data.user?.role==='advisor'&&message.role==='user'&&message.final&&message.eventId.includes(':voice:')&&<TranscriptHints text={message.text}/>}<footer><time>{new Date(message.createdAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}</time>{message.sourceKind==='advisor_reviewed_recording'&&<span>顾问核对的录音客户发言</span>}{message.responseStatus?<span className="warning-text">{responseStatusLabel(message.responseStatus)}</span>:message.interrupted&&<span>已被打断</span>}{!message.final&&<span className="warning-text">转写待确认</span>}</footer></article>):<EmptyState title="还没有访谈记录" body="进入客户模式，选择一个入口后即可开始。"/>}</div>
  </section>;
}

function ProfileView({data,act,busy,setToast}:{data:Bootstrap;act:ActionFn;busy:string;setToast:(v:Toast)=>void}) {
  const [editing,setEditing]=useState<ProfileField|null>(null);
  const facts=data.facts;
  const missingKeys=Object.keys(factLabels).filter(key=>!facts.some(fact=>fact.key===key));
  return <section><div className="section-heading"><div><h3>画像与来源</h3><p>客户自述不等于顾问核验；修正事实会创建新的报告版本。</p></div><div className="section-actions"><span className="source-pill">{facts.length} 项事实</span>{missingKeys.length>0&&<select aria-label="添加事实" value="" onChange={event=>{const key=event.target.value;if(key)setEditing({key,value:null,currency:null,period:null,factStatus:'unknown',sourceMessageIds:[],confirmedBy:null,confirmedAt:null})}}><option value="">＋ 添加事实</option>{missingKeys.map(key=><option key={key} value={key}>{factLabels[key]}</option>)}</select>}</div></div>
    <div className="fact-grid">{facts.map(fact=><button className={`fact-card fact-${fact.factStatus}`} key={fact.key} onClick={()=>setEditing(fact)}><span>{factLabels[fact.key]||fact.key}</span><b>{formatFactValue(fact)}</b><small>{factStatusNames[fact.factStatus]}</small><footer>{fact.sourceMessageIds.length?`${fact.sourceMessageIds.length} 个来源`:'无消息来源'}</footer></button>)}</div>
    {!facts.length&&<EmptyState title="画像尚未形成" body="完成访谈后，系统会将有来源的事实整理在这里。"/>}
    {editing&&<FactModal fact={editing} busy={busy==='updateFact'} onClose={()=>setEditing(null)} onSave={async value=>{await act({action:'updateFact',caseId:data.activeCase!.id,...value});setEditing(null);setToast({kind:'success',text:'事实已更新，旧报告已标记过时。'});}}/>}
  </section>;
}

function ReportView({data,report,act,busy}:{data:Bootstrap;report?:ReportRecord;act:ActionFn;busy:string}) {
  const reportJob=data.reportJob;
  const jobActive=reportJob?.status==='queued'||reportJob?.status==='generating';
  if(!report&&data.user?.role==='reviewer')return <EmptyState title="尚无报告" body="请等待顾问提交报告。"/>;
  if(!report) return <section className="report-empty"><div className="report-illustration">{jobActive?<div className="loader"/>:<Icon name={reportJob?.status==='failed'?'alert':'file'}/>}</div><h3>{jobActive?'正在后台生成内部报告':reportJob?.status==='failed'?'报告生成未完成':'内部报告尚未生成'}</h3><p>{jobActive?'您可以继续查看访谈记录，报告和 PDF 就绪后会自动更新。':reportJob?.status==='failed'?'访谈资料已经保存，可以安全重试。':'结束访谈后会自动生成绑定确定快照的报告与 PDF。模拟分析会明确标识。'}</p>{!jobActive&&<button className="button button-primary" disabled={busy==='generateReport'} onClick={()=>void act({action:'generateReport',caseId:data.activeCase!.id})}><Icon name="retry"/>{busy==='generateReport'?'正在重试…':reportJob?.status==='failed'?'重试生成报告':'生成报告'}</button>}</section>;
  const reviewer=data.user?.role==='reviewer';
  const sections=presentReport(report).sections;
  return <section className="report-view">
    <div className="report-meta"><div><span className="eyebrow">内部使用 · v{report.version}</span><h2>{report.title}</h2></div>
    <div className="report-actions"><a className="button button-secondary" href={report.pdfUrl} target="_blank" rel="noreferrer"><Icon name="download"/>预览 PDF</a></div></div>
    {report.stale&&<div className="disclosure warning"><b>旧版仅供查看，请由顾问提交最新报告。</b></div>}
    <ApprovalPanel key={report.snapshotId} data={data} report={report} act={act} busy={busy}/>
    {reviewer?<><div className="review-reader">{sections.map((section,i)=><section key={section.title}><h3>{section.title}</h3>
      <p>{section.body}</p>{i===4&&<SourceNotes report={report}/>}</section>)}</div></>:<>
    <p>{report.summary}</p>
    {jobActive&&<div className="disclosure"><div className="loader loader-small"/><p><b>新版本正在后台生成</b><br/>当前报告仍可查看，生成完成后会自动更新。</p></div>}
    {reportJob?.status==='failed'&&<div className="disclosure warning"><Icon name="alert"/><p><b>新版本生成未完成</b><br/>事实与旧报告均已保存，可安全重试。</p><button className="button button-secondary" disabled={busy==='generateReport'} onClick={()=>void act({action:'generateReport',caseId:data.activeCase!.id})}>重试</button></div>}
    <div className="disclosure"><Icon name="alert"/><p><b>{report.provider.includes('mock')?'演示规则，待业务审核':'已配置云端分析'}</b><br/>{report.provider.includes('mock')?'本报告由确定性演示规则生成，不代表保险建议或业务准确率。':`分析来源：${report.provider}`}</p></div>
    <div className="disclosure"><Icon name="file"/><p><b>报告依据 {report.facts.length} 项已保存事实</b><br/>“资料不足”表示本次未采集到足够信息，不代表客户没有需求。语音可能识别有误，未进入事实表的内容请到访谈记录核对。</p></div>
    <div className="report-sections">{presentReport(report).sections.map((section,index)=><details open={index===0} key={section.title}><summary>{section.title}</summary><p>{section.body}</p></details>)}<details><summary>来源编号与版本信息</summary><p>客户事实来源和知识资料来源分开保存；下载的 PDF 与邮件预览保留生成时的版本。</p>{presentReport(report).references.map(ref=><p key={ref.id}>{ref.label}：{ref.id}</p>)}{presentReport(report).knowledgeSources.length?<KnowledgeSources sources={report.knowledge!.sources} analyses={report.analyses} allowPrivateLinks={false}/>:<p>本次报告检索未保留片段。访谈时的引用见第五部分。</p>}<p>案例编号：{report.caseId}<br/>客户编号：{report.clientId}<br/>报告版本：{report.version}<br/>快照编号：{report.snapshotId}</p></details></div>
    {report.editorial&&<div className="report-sections"><details className="report-editorial"><summary>报告校对 · {report.editorial.status==='needs_attention'?'有待核对项':'结构检查已完成'}</summary><p>此项仅检查结构与明显矛盾，不能代替事实核验或 Charles 人工复核。历史版本的校对结果不会随新事实重算。</p><p>阅读对象：{report.editorial.brief.audience}<br/>报告用途：{report.editorial.brief.purpose}</p>{report.editorial.checks.map(check=><p key={check.id}><b>{check.question}</b><br/>{check.answer}</p>)}{report.editorial.issues.map((issue,index)=><p key={`${issue.code}-${index}`}>待核对：{issue.message}</p>)}</details></div>}
    <div className="analysis-grid">{report.analyses.map(item=><article key={item.category}><span>{categories.find(c=>c.id===item.category)?.title}</span><b>{statusNames[item.status]||item.status.replaceAll('_',' ')}</b><p>{item.reasonSummary}</p><small>待补充：{[...new Set(item.missingFields.map(key=>factLabels[key]||key))].join('、')||'无列出项'}</small></article>)}</div>
    </>}
  </section>;
}

function KnowledgeSources({sources,analyses,allowPrivateLinks=false}:{allowPrivateLinks?:boolean;sources:NonNullable<Bootstrap['messages'][number]['knowledge']>['sources'];analyses:ReportRecord['analyses']}) {
  const visible=presentKnowledgeSources(sources,analyses).map(source=>({...source,safeUrl:!allowPrivateLinks&&source.safeUrl?.startsWith('/api/')?null:source.safeUrl}));
  if(!visible.length)return null;
  return <details className="knowledge-sources"><summary>检索到的参考资料 · {visible.length}</summary><p className="knowledge-boundary">资料与客户事实分开保存，仍需顾问与 Charles 复核。列入上下文不代表 AI 已实际引用。</p>{visible.map(source=><article key={`${source.id}:${source.revision}`}><div><b>{source.id} · {source.title}</b><span>{source.reviewStatus==='demo_unapproved'?'合成示例／未批准':source.path.startsWith('drive/')?'已复核 · 仅供参考':'参考资料／待人工复核'}</span></div><small>{source.path} · {source.lineLabel} · 版本 {source.revision}</small><small>{source.citedBy.length?`AI 标注用于：${source.citedBy.map(category=>categories.find(item=>item.id===category)?.title||category).join('、')}`:'四类分析中未被模型标注为引用，访谈问答来源见第五部分'}</small>{source.excerpt&&<blockquote>{source.excerpt}</blockquote>}{source.safeUrl?<a href={source.safeUrl} target="_blank" rel="noreferrer">查看固定版本原文</a>:<span className="muted-source">来源摘录已保存在报告中；原文件按访问权限查看</span>}</article>)}</details>;
}

function ApprovalPanel({data,report,act,busy}:{data:Bootstrap;report:ReportRecord;act:ActionFn;busy:string}){
  const [returning,setReturning]=useState(false);
  const [reason,setReason]=useState('');
  const binding={caseId:report.caseId,version:report.version,snapshotId:report.snapshotId};
  const task=data.notifications.find(job=>job.type==='review_request'&&job.reportVersion===report.version&&job.snapshotId===report.snapshotId);
  const decision=data.reviews.find(item=>item.reportVersion===report.version&&(!item.snapshotId||item.snapshotId===report.snapshotId));
  const previous=data.reviews.at(-1);
  const send=(action:string,values:Record<string,string>={})=>void act({action,...binding,...values}).catch(()=>undefined);
  const disabled=!!busy||report.stale||!!data.reportJob&&data.reportJob.status!=='ready';
  const reviewer=data.user?.role==='reviewer';
  if(data.publicAccess)return null;
  if(decision)return <div className="approval-panel" role="status"><b>{decision.decision==='approved'?'Charles 已批准':decision.decision==='returned'?'Charles 已退回补充':'Charles 已复核'} · v{report.version}</b>
    <span>{new Date(decision.createdAt).toLocaleString('zh-CN')}</span><p>{decision.reason}</p></div>;
  if(report.stale)return null;
  if(reviewer){
    if(!task||data.activeCase?.status!=='pending_review')return <p className="disclosure">此版本尚未提交审批。</p>;
    return <div className="approval-panel">
      <div className="approval-buttons"><button type="button" className="button button-primary" disabled={disabled} onClick={()=>send('review',{decision:'approved'})}><Icon name="check"/>批准这份报告</button>
        <span>我已核对这份报告，同意批准</span>
        <button type="button" className="button button-secondary" disabled={disabled} aria-expanded={returning} onClick={()=>setReturning(!returning)}>退回补充</button></div>
      {returning&&<form onSubmit={e=>{e.preventDefault();if(reason.trim())send('review',{decision:'returned',reason:reason.trim()})}}>
        <label>哪一项需要补充？<textarea autoFocus rows={3} maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label>
        <button className="button button-primary" disabled={disabled||!reason.trim()}>确认退回</button></form>}
    </div>;
  }
  if(task)return <div className="approval-panel" role="status"><b>已交给 Charles，等待批准</b>
    {task.status==='dry_run'&&<span>演示模式，邮件未寄出</span>}
    {task.status==='pending'&&<span>审批邮件正在排队</span>}
    {task.status==='accepted'&&<span>邮件服务已接收</span>}
    {task.status==='unknown'&&<span>邮件投递待核实，请勿重复发送</span>}
    {task.status==='failed'&&<div className="approval-buttons"><span>站内已提交，邮件未发出</span><button className="button button-secondary" disabled={disabled} onClick={()=>send('retryReviewMail')}>补发邮件</button></div>}
  </div>;
  return <div className="approval-panel">
    {previous&&<p>上次审批 · v{previous.reportVersion} · {previous.decision==='returned'?'退回补充':'已复核'} · {new Date(previous.createdAt).toLocaleString('zh-CN')}<br/>{previous.reason}</p>}
    <div className="approval-buttons"><button className="button button-primary" disabled={disabled} onClick={()=>send('submitReview')}><Icon name="send"/>发给 Charles 审批</button><span>Charles 会在系统和邮件中收到这份报告</span></div>
    {data.capabilities.reviewMailDemo!==false&&<small>演示模式，邮件未寄出</small>}
  </div>;
}

function SourceNotes({report}:{report:ReportRecord}){
  if(!report.reviewedSources?.length)return null;
  return <section className="review-source-notes"><h3>本次回答参考了什么</h3>{report.reviewedSources.map(s=><article key={s.label}>
    <b>{s.label} · {s.title}</b><small>{s.location}</small><p>{s.text}</p>
  </article>)}</section>;
}

function MailView({data,report,act,busy}:{data:Bootstrap;report?:ReportRecord;act:ActionFn;busy:string}) {
  if(!report)return <EmptyState title="没有可预览的通知" body="先生成内部报告与实际 PDF 附件。"/>;
  const jobs=data.notifications.filter(job=>job.type!=='review_request'&&job.reportVersion===report.version);
  return <section><div className="section-heading"><div><h3>通知预览</h3><p>公司与归属顾问分别收到完整正文及同版本 PDF。</p></div><span className="source-pill source-warning">MAIL_MODE · DRY RUN</span></div>
    <div className="mail-policy"><Icon name="alert"/><div><b>当前仅预览，不会实际发送</b><p>未复核草稿政策：{data.settings?.unreviewedSendPolicy||'pending'}。发送批准与 Charles 复核保持独立。</p></div></div>
    <div className="recipient-row">{report.recipients.map(recipient=><div key={recipient.email}><span className="avatar avatar-soft">{recipient.name.slice(0,1)}</span><p><b>{recipient.name}</b><small>{recipient.email}</small></p><span className={`verification ${recipient.verified?'verified':''}`}>{recipient.verified?'已核验':'未核验'}</span></div>)}</div>
    <article className="email-preview"><header><div><span>主题</span><b>{report.title}｜v{report.version}</b></div><span className="demo-pill">完整正文</span></header><pre>{jobs[0]?.body||report.fullText}</pre><footer><a href={report.pdfUrl} target="_blank" rel="noreferrer"><Icon name="file"/><span><b>Aeconn_Report_v{report.version}.pdf</b><small>实际生成附件 · 点击预览</small></span></a></footer></article>
    {jobs.length?<div className="delivery-list">{jobs.map(job=><div key={job.id}><span>{job.recipient}</span><b>{job.status==='previewed'?'已生成预览':job.status}</b>{job.error&&<button onClick={()=>void act({action:'retryNotification',jobId:job.id})}>重试</button>}</div>)}</div>:<div className="send-confirm"><p>是否确认将 v{report.version} 报告发送给公司和您本人？</p><div><button className="button button-secondary" disabled={busy==='cancelSend'} onClick={()=>void act({action:'cancelSend',caseId:report.caseId,version:report.version})}>暂不发送</button><button className="button button-primary" disabled={busy==='approveSend'||report.stale} onClick={()=>void act({action:'approveSend',caseId:report.caseId,version:report.version,snapshotId:report.snapshotId,recipientFingerprint:report.recipientFingerprint})}>{busy==='approveSend'?'正在生成预览…':'确认发送（仅预览）'}</button></div></div>}
  </section>;
}

function UserSettings({user}:{user:NonNullable<Bootstrap['user']>}) {return <div className="settings-card"><span className="avatar avatar-xlarge">{user.name.slice(0,1)}</span><div><span className="eyebrow">当前账户</span><h2>{user.name}</h2><p>{user.email}</p><span className="source-pill">{roleNames[user.role]}</span></div></div>}

function AdminScreen({data,busy,act,refresh,logout,toast}:{data:Bootstrap;busy:string;act:ActionFn;refresh:(caseId?:string)=>Promise<Bootstrap>;logout:()=>Promise<void>;toast:Toast}) {
  const settings=data.settings!; const [companyEmail,setCompanyEmail]=useState(settings.companyEmail); const [policy,setPolicy]=useState(settings.unreviewedSendPolicy);
  return <main className="admin-page"><header><Brand/><div><span className="demo-pill">管理员无业务资料权限</span><button className="text-button" onClick={()=>void logout()}><Icon name="exit"/>退出</button></div></header><section className="admin-content"><div className="section-heading"><div><span className="eyebrow">系统配置</span><h1>账户与发送策略</h1><p>管理员管理账户和配置，不自动获得客户案例访问权。</p></div></div>
    <div className="admin-grid"><form className="panel" onSubmit={e=>{e.preventDefault();void act({action:'updateSettings',companyEmail,companyVerified:settings.companyVerified,unreviewedSendPolicy:policy})}}><h2>公司通知地址</h2><label>Charles 管理的公司邮箱<input type="email" value={companyEmail} onChange={e=>setCompanyEmail(e.target.value)}/></label><label>未复核草稿发送策略<select value={policy} onChange={e=>setPolicy(e.target.value as typeof policy)}><option value="pending">pending · 待决定</option><option value="reviewed_only">reviewed_only · 仅已复核</option><option value="allow">allow · 允许草稿</option></select></label><p className="helper">Demo 始终使用 dry-run。策略生效后仍需归属顾问逐版本确认。</p><button className="button button-primary" disabled={busy==='updateSettings'}>保存配置</button></form>
    <div className="panel"><h2>合成测试账户</h2><div className="user-list">{data.users?.map(user=><AdminUserRow key={user.id} user={user} busy={busy==='updateUserEmail'} act={act}/>)}</div></div></div>
    {data.reconciliation&&<UsageReconciliationPanel csrf={data.csrf} overview={data.reconciliation} onRefresh={()=>refresh()}/>}
  </section><ToastView toast={toast}/></main>;
}

function AdminUserRow({user,busy,act}:{user:NonNullable<Bootstrap['users']>[number];busy:boolean;act:ActionFn}) {
  const [editing,setEditing]=useState(false); const [email,setEmail]=useState(user.email); const [verified,setVerified]=useState(user.emailVerified);
  if(editing)return <form className="user-edit" onSubmit={async event=>{event.preventDefault();await act({action:'updateUserEmail',userId:user.id,email,verified});setEditing(false)}}><label>邮箱<input type="email" value={email} onChange={e=>setEmail(e.target.value)} required/></label><label className="check-label"><input type="checkbox" checked={verified} onChange={e=>setVerified(e.target.checked)}/>已人工核验</label><div><button type="button" className="button button-secondary" onClick={()=>setEditing(false)}>取消</button><button className="button button-primary" disabled={busy}>保存</button></div></form>;
  return <div><span className="avatar avatar-soft">{user.name.slice(0,1)}</span><p><b>{user.name}</b><small>{user.email} · {roleNames[user.role]}</small></p><span className={`verification ${user.emailVerified?'verified':''}`}>{user.emailVerified?'已核验':'未核验'}</span>{user.role==='advisor'&&<button className="text-button" onClick={()=>setEditing(true)}>编辑</button>}</div>;
}

function NewClientModal({busy,onClose,onSubmit}:{busy:boolean;onClose:()=>void;onSubmit:(v:Record<string,string>)=>Promise<void>}) {
  const [form,setForm]=useState({name:'',birthday:'',gender:'',phone:'',email:'',maritalStatus:'',state:'CA',language:'中文'});
  const dialogRef=useRef<HTMLElement>(null);
  useEffect(()=>{
    const opener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    dialogRef.current?.querySelector<HTMLInputElement>('input')?.focus();
    return()=>{if(opener?.isConnected)opener.focus();};
  },[]);
  const update=(key:string,value:string)=>setForm(prev=>({...prev,[key]:value}));
  return <div className="modal-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)onClose()}}><section role="dialog" aria-modal="true" aria-labelledby="new-client-title" className="modal modal-wide" ref={dialogRef} onKeyDown={event=>{
    if(event.key==='Escape'&&!busy){event.stopPropagation();onClose();}
    if(event.key==='Tab'){
      const controls=Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),select:not([disabled])'));
      const first=controls[0],last=controls.at(-1);
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
    }
  }}><header><div><span className="eyebrow">合成资料</span><h2 id="new-client-title">建立客户档案</h2><p>六项基础资料齐全后才能开始访谈。</p></div><button className="icon-button" onClick={onClose} aria-label="关闭"><Icon name="close"/></button></header><form onSubmit={e=>{e.preventDefault();void onSubmit(form)}}><div className="form-grid"><label>姓名 *<input value={form.name} onChange={e=>update('name',e.target.value)} required/></label><label>生日 *<input type="date" value={form.birthday} onChange={e=>update('birthday',e.target.value)} required/></label><label>性别 *<select value={form.gender} onChange={e=>update('gender',e.target.value)} required><option value="">请选择</option><option>女性</option><option>男性</option><option>非二元／其他</option></select></label><label>电话号码 *<input type="tel" value={form.phone} onChange={e=>update('phone',e.target.value)} pattern="[+() 0-9-]{7,20}" required/></label><label>邮箱 *<input type="email" value={form.email} onChange={e=>update('email',e.target.value)} required/></label><label>婚姻状态 *<select value={form.maritalStatus} onChange={e=>update('maritalStatus',e.target.value)} required><option value="">请选择</option><option>单身</option><option>已婚</option><option>伴侣关系</option><option>离异</option><option>丧偶</option></select></label><label>居住州<input value={form.state} onChange={e=>update('state',e.target.value)} maxLength={2}/></label><label>访谈语言<select value={form.language} onChange={e=>update('language',e.target.value)}><option>中文</option><option>English</option></select></label></div><div className="modal-actions"><button type="button" className="button button-secondary" onClick={onClose}>取消</button><button className="button button-primary" disabled={busy}>{busy?'正在建立…':'建立档案与案例'}</button></div></form></section></div>;
}

function DeleteCaseModal({caseRecord,busy,onClose,onConfirm}:{caseRecord:Case;busy:boolean;onClose:()=>void;onConfirm:()=>Promise<void>}) {
  return <div className="modal-backdrop" role="presentation" onMouseDown={event=>{if(!busy&&event.target===event.currentTarget)onClose()}}><section role="dialog" aria-modal="true" aria-labelledby="delete-case-title" aria-describedby="delete-case-description" className="modal delete-case-modal"><header><div><span className="eyebrow">案例管理</span><h2 id="delete-case-title">删除当前案例？</h2><p id="delete-case-description">此操作会将“{caseRecord.clientName||'当前案例'}”从案例列表移除，历史资料会保留。</p></div><button className="icon-button" onClick={onClose} aria-label="关闭" disabled={busy}><Icon name="close"/></button></header><div className="modal-actions"><button type="button" className="button button-secondary" onClick={onClose} disabled={busy}>取消</button><button type="button" className="button button-danger button-danger-solid" onClick={()=>void onConfirm()} disabled={busy}>{busy?'正在移除…':'移除案例'}</button></div></section></div>;
}

function FactModal({fact,busy,onClose,onSave}:{fact:ProfileField;busy:boolean;onClose:()=>void;onSave:(v:Record<string,unknown>)=>Promise<void>}) {
  const isMoney=moneyFactKeys.has(fact.key); const [value,setValue]=useState(String(fact.value??'')); const [currency,setCurrency]=useState(fact.currency||'USD'); const [period,setPeriod]=useState(fact.period||'year'); const [status,setStatus]=useState(fact.factStatus); const [reason,setReason]=useState(''); const noValue=status==='unknown'||status==='declined';
  return <div className="modal-backdrop"><section className="modal"><header><div><span className="eyebrow">修正事实</span><h2>{factLabels[fact.key]||fact.key}</h2></div><button className="icon-button" onClick={onClose}><Icon name="close"/></button></header><form onSubmit={e=>{e.preventDefault();void onSave({key:fact.key,value:noValue?null:isMoney?Number(value):value,currency:isMoney&&!noValue?currency:null,period:isMoney&&!noValue?period:null,factStatus:status,reason})}}><label>内容<input type={isMoney?'number':'text'} min={isMoney?'0':undefined} value={noValue?'':value} onChange={e=>setValue(e.target.value)} disabled={noValue} required={!noValue}/></label>{isMoney&&!noValue&&<div className="form-grid"><label>币种<select value={currency} onChange={e=>setCurrency(e.target.value)}><option>USD</option><option>CNY</option><option>CAD</option><option>EUR</option><option>HKD</option></select></label><label>周期<select value={period} onChange={e=>setPeriod(e.target.value)}><option value="month">每月</option><option value="year">每年</option><option value="once">一次性／余额</option></select></label></div>}<label>事实状态<select value={status} onChange={e=>setStatus(e.target.value as FactStatus)}>{Object.entries(factStatusNames).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label><label>修正理由 *<textarea value={reason} onChange={e=>setReason(e.target.value)} required/></label><div className="modal-actions"><button type="button" className="button button-secondary" onClick={onClose}>取消</button><button className="button button-primary" disabled={busy}>{busy?'正在保存…':'保存并创建新版本'}</button></div></form></section></div>;
}

function HandbackBanner({onClose}:{onClose:()=>void}) {return <div className="handoff-banner handback-banner" role="status"><span className="success-ring"><Icon name="check"/></span><div><b>设备已回到顾问模式</b><p>请确认手机已交还。报告会在服务端后台生成，内部内容不会自动展开或朗读。</p></div><button onClick={onClose} className="icon-button" aria-label="关闭提示"><Icon name="close"/></button></div>}

function ClientAssistant({data,busy,act,refresh,setHandback,setToast}:{data:Bootstrap;busy:string;act:ActionFn;refresh:(caseId?:string)=>Promise<Bootstrap>;setHandback:(value:boolean)=>void;setToast:(v:Toast)=>void}) {
  const session=data.clientSession!; const [draft,setDraft]=useState(''); const [muted,setMuted]=useState(false); const [ending,setEnding]=useState(false); const [interim,setInterim]=useState<{role:'user'|'assistant';text:string}|null>(null); const [voiceState,setVoiceState]=useState<BrowserVoiceState>('idle'); const [voiceError,setVoiceError]=useState(''); const messagesEnd=useRef<HTMLDivElement>(null); const voiceRef=useRef<BrowserVoiceClient|null>(null);
  const [pendingText,setPendingText]=useState<{text:string;eventId:string;saved:boolean}|null>(null);
  const [replayEventId,setReplayEventId]=useState<string|null>(null);
  const [replaying,setReplaying]=useState(false);
  const [liveMessages,setLiveMessages]=useState(data.messages);
  useEffect(()=>setLiveMessages(data.messages),[data.messages]);
  useEffect(()=>()=>{void voiceRef.current?.stopAll()},[]);
  useEffect(()=>{
    const pauseOnLeave=()=>{void voiceRef.current?.stopAll();void fetch('/api/action',{method:'POST',credentials:'same-origin',cache:'no-store',keepalive:true,headers:{'content-type':'application/json','x-csrf-token':data.csrf},body:JSON.stringify({action:'pause'})}).catch(()=>undefined)};
    window.addEventListener('pagehide',pauseOnLeave);
    return()=>window.removeEventListener('pagehide',pauseOnLeave);
  },[data.csrf]);
  const started=Boolean(session.entry); const voiceConfigured=data.capabilities.voiceConfigured;
  const stateLabel:Record<BrowserVoiceState,string>={idle:'等待开始',connecting:'正在连接',listening:'正在听您说',thinking:'正在思考',speaking:'正在回答',reconnecting:'连接恢复中',paused:'访谈已暂停',ended:'访谈已结束',error:'语音不可用'};
  async function choose(entry:Category){await act({action:'chooseEntry',entry});setVoiceError('');setVoiceState('idle');}
  async function startVoice(){
    setVoiceError('');
    if(!voiceRef.current) voiceRef.current=new BrowserVoiceClient({csrf:data.csrf,onState:setVoiceState,onReplayAvailable:setReplayEventId,onReplayState:setReplaying,onInterim:event=>setInterim(event),onError:text=>{setVoiceError(text);setToast({kind:'error',text});},onInterrupted:()=>setInterim(null),onFinal:event=>{
      setInterim(null);const eventId=event.eventId??crypto.randomUUID();
      setLiveMessages(previous=>previous.some(message=>message.eventId===eventId&&message.role===event.role)?previous:[...previous,{id:eventId,caseId:'client-safe',sessionId:session.id,turnId:eventId,eventId,role:event.role,text:event.text,final:true,interrupted:event.interrupted,createdAt:new Date().toISOString(),knowledge:event.knowledge,responseStatus:event.responseStatus}]);
    }});
    try{await voiceRef.current.start();setToast({kind:'info',text:voiceConfigured?'正在建立实时语音连接。':'实时服务未配置；请使用文字完成演示。'});}catch{/* client reports a safe error through callbacks */}
  }
  async function submitText(message:{text:string;eventId:string;saved:boolean}){
    setPendingText(message);setVoiceState('thinking');
    try{await act({action:'message',text:message.text,eventId:message.eventId});setPendingText(null);setVoiceState('idle');}
    catch(error){const saved=error instanceof Error&&error.message.includes('已保存');setPendingText({...message,saved});setVoiceState('idle');if(saved)await refresh().catch(()=>undefined);}
  }
  function sendMessage(e:FormEvent){e.preventDefault();if(!draft.trim()||pendingText||replaying)return;const text=draft.trim();setDraft('');if(voiceRef.current?.sendText(text)){setVoiceState('thinking');return;}void submitText({text,eventId:crypto.randomUUID(),saved:false});}
  async function togglePause(){
    setInterim(null);
    if(session.state==='paused'){
      await act({action:'resume'});voiceRef.current=null;
      setMuted(false);setVoiceError('');setVoiceState('idle');
    }else{
      await voiceRef.current?.stopAll();voiceRef.current=null;await act({action:'pause'});
    }
  }
  function toggleMute(){const next=!muted;setMuted(next);voiceRef.current?.setMuted(next)}
  async function end(){setEnding(true);setInterim(null);await voiceRef.current?.stopAll();let caseId:string|undefined;try{const result=await act({action:'end'},{noRefresh:true});caseId=result?.caseId;setHandback(true);await refresh(caseId);}catch{setEnding(false);await refresh(caseId).catch(()=>undefined)}}
  if(ending)return <main className="client-page"><section className="generating-state"><div className="loader"/><span className="eyebrow">访谈已结束</span><h1>请将手机交还给顾问</h1><p>正在保存最后的确定转写。内部报告将在顾问界面后台生成，不会向客户展示或朗读。</p></section></main>;
  return <main className={`client-page ${started?'client-page-active':'client-page-welcome'}`}>
    <section className="assistant-panel" aria-label="客户访谈"><header><div className="assistant-identity"><span className="assistant-avatar" aria-hidden="true">A</span><div><b>Aeconn</b><span>受限客户模式</span></div></div><div className="interview-header-actions"><span className="interview-status"><i className={`state-dot state-${voiceState}`}/>{started?(session.state==='paused'?'访谈已暂停':stateLabel[voiceState]):'准备访谈'}</span>{started&&<button className="icon-button" aria-label={session.state==='paused'?'恢复访谈':'暂停访谈'} onClick={()=>void togglePause()}><Icon name={session.state==='paused'?'play':'pause'}/></button>}</div></header>
      <div className="assistant-content">{!started?<WelcomeAssistant onChoose={choose} busy={busy==='chooseEntry'}/>:<><div className="privacy-intro"><Icon name="check"/><p>我们一次聊一件事。您可以随时回答“不知道”或“不愿提供”，也可以暂停对话。</p></div><InterviewGuide/><span className="source-pill interview-source">{data.capabilities.interview?.includes('云端 AI')?'文字访谈 · 真实 API（待验收）':data.capabilities.interview==='云端配置不完整'?'文字访谈 · 云端配置不完整':'文字访谈 · 本地演示逻辑'}</span>{session.state==='paused'&&<div className="paused-card"><Icon name="pause"/><b>访谈已暂停</b><p>采集与播音均已停止。点击右上角按钮后才会恢复。</p></div>}<div className="chat-stream">{liveMessages.map(message=><div key={message.id} className={`bubble-row ${message.role}`}><div className="bubble"><span className="bubble-speaker">{message.role==='assistant'?'Aeconn AI 助手':'您'}</span><p>{message.text}</p>{message.responseStatus&&<small className="warning-text">{responseStatusLabel(message.responseStatus)}</small>}{!data.sharedDemo&&message.role==='assistant'&&replayEventId===message.eventId&&<button aria-label="重播这条回答" disabled={replaying||voiceState!=='listening'} onClick={()=>void voiceRef.current?.replayLast(message.eventId)}><Icon name="speaker"/>重播</button>}</div></div>)}{interim&&<div className={`bubble-row ${interim.role} interim-row`} aria-live="polite"><div className="bubble"><span>实时字幕</span><p>{interim.text}</p></div></div>}<div ref={messagesEnd}/></div></>}</div>
      {started&&<footer className="assistant-controls">{pendingText&&<div className="pending-message" role="status"><Icon name={pendingText.saved?'check':'alert'}/><div><b>{pendingText.saved?'回答已保存，云端回复未完成':'发送未完成'}</b><p>{pendingText.text}</p></div><button className="button button-secondary" disabled={busy==='message'} onClick={()=>void submitText(pendingText)}>用原回答重试</button></div>}{voiceState==='error'&&<div className="inline-error"><Icon name="alert"/><span>{voiceError||'实时语音暂时不可用，您仍可用文字继续。'}</span></div>}{!data.sharedDemo&&voiceState==='idle'&&session.state!=='paused'&&<button className="voice-start" onClick={()=>void startVoice()}><Icon name="mic"/><span><b>开始连续语音对话</b><small>授权后无需每句话点发送</small></span></button>}<div className="voice-row"><button disabled={data.sharedDemo||replaying} className={`voice-button ${voiceState==='listening'?'listening':''}`} onClick={()=>voiceState==='idle'||voiceState==='error'?void startVoice():toggleMute()} aria-label={muted?'取消静音':'麦克风静音'}><Icon name={muted?'mute':'mic'}/></button><div><b>{session.state==='paused'?'访谈已暂停':replaying?'正在重播':muted?'已静音':stateLabel[voiceState]}</b></div><button className="end-button" disabled={busy==='end'} onClick={()=>void end()}>结束对话</button></div><form className="message-form" onSubmit={sendMessage}><input aria-label="文字回答" value={draft} onChange={e=>setDraft(e.target.value)} disabled={Boolean(pendingText)||replaying} placeholder={pendingText?'请先重试已保存的回答':'输入文字回答，或说‘不知道’…'}/><button aria-label="发送" disabled={!draft.trim()||busy==='message'||Boolean(pendingText)||replaying}><Icon name="send"/></button></form><p className="voice-service-note">{voiceConfigured?'真实服务已配置 · 待目标手机验证':'模拟界面 · 未调用实时语音服务'}</p></footer>}
    </section><ToastView toast={null}/>
  </main>;
}

function InterviewGuide() {
  return <details className="interview-guide">
    <summary>访谈怎么进行</summary>
    <ol>
      <li><b>先聊目标</b>，从您最在意的事开始。</li>
      <li><b>补充关键情况</b>，已有回答会供后续问题参考；不确定的内容留待核对。</li>
      <li><b>交还顾问</b>，开始访谈后，您可以随时点击“结束对话”停止音频并交还设备。</li>
    </ol>
    <p>访谈中，您可以说“为什么问这个”，也可以回答“不知道”或“不愿提供”。想先和顾问聊时，可以说“我想找顾问”；请点击“结束对话”完成交还。</p>
  </details>;
}

function TopicIcon({category}:{category:Category}) {
  const paths:Record<Category,React.ReactNode>={
    life:<><path d="m3 11 9-8 9 8M5 10v11h14V10"/><path d="M9 21v-7h6v7"/></>,
    disability_income:<><rect x="3" y="7" width="18" height="14" rx="2"/><path d="M8 7V3h8v4M3 12a20 20 0 0 0 18 0M12 11v4"/></>,
    annuity:<><circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2M3 12h2M19 12h2"/></>,
    ltc:<><path d="M12 19 4.5 12a4.5 4.5 0 0 1 7.5-5 4.5 4.5 0 0 1 7.5 5Z"/><path d="M12 8v6M9 11h6"/></>,
  };
  return <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">{paths[category]}</svg>;
}

function WelcomeAssistant({onChoose,busy}:{onChoose:(v:Category)=>Promise<void>;busy:boolean}) {
  return <div className="assistant-welcome">
    <p className="interview-greeting">您好，我是 Aeconn AI 助手。</p>
    <h2>从您最在意的事，<br/>慢慢聊起。</h2>
    <p>选一个方向开始，我们按您的节奏聊。</p>
    <div className="category-grid">{categories.map(category=><button key={category.id} disabled={busy} onClick={()=>void onChoose(category.id)}>
      <span><TopicIcon category={category.id}/></span>
      <div><b>{category.title}</b><small>{category.caption}</small></div>
    </button>)}</div>
    <p className="interview-welcome-note">可以说，也可以打字。不确定的地方，留给顾问一起核对。</p>
    <InterviewGuide/>
    <div className="client-disclaimer"><Icon name="alert"/><span>本 Demo 不选择具体产品、不报价、不保证收益，也不会提交申请。</span></div>
  </div>;
}
