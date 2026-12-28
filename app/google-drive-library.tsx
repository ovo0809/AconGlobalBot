'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Case } from '../lib/domain';
import type { DriveDocument, DriveDocumentState, DriveFile } from '../lib/google-drive-types';
import type { KnowledgeContext } from '../lib/knowledge';

type ConnectionState={configured:boolean;connected:boolean;needsReconnect:boolean};
type LibraryResponse={connection:ConnectionState;items:DriveDocument[]};
type DrivePage={files:DriveFile[];nextPageToken?:string|null;incompleteSearch:boolean};
type Notice={kind:'error'|'success'|'info';text:string};

const stateLabels:Record<DriveDocumentState,string>={needs_review:'待复核',approved:'已允许参考',withdrawn:'已撤回',deleted:'已删除'};
const scopeLabels:Record<DriveDocument['scope'],string>={case:'仅关联案例',organization:'公司通用资料'};
const readableTypes=new Set(['application/vnd.google-apps.document','application/vnd.google-apps.presentation','text/plain','text/markdown','text/csv']);

async function responseJson<T>(response:Response):Promise<T>{
  const value=await response.json().catch(()=>({})) as T&{error?:string};
  if(!response.ok)throw new Error(value.error||'Google Drive 资料操作未完成，请重试。');
  return value;
}
function readable(file:DriveFile){return readableTypes.has(file.mimeType);}
function fileKind(file:DriveFile){
  if(file.mimeType==='application/vnd.google-apps.document')return 'Google 文档';
  if(file.mimeType==='application/vnd.google-apps.presentation')return 'Google 幻灯片';
  if(file.mimeType==='text/csv')return 'CSV';
  if(file.mimeType==='text/markdown')return 'Markdown';
  if(file.mimeType==='text/plain')return '文本';
  return '当前不支持';
}
function textBytes(value:string){return new TextEncoder().encode(value).byteLength;}

export function GoogleDriveLibrary({csrf,cases,activeCaseId}:{csrf:string;cases:Case[];activeCaseId?:string}){
  const [connection,setConnection]=useState<ConnectionState>({configured:false,connected:false,needsReconnect:false});
  const [documents,setDocuments]=useState<DriveDocument[]>([]),[selected,setSelected]=useState<DriveDocument|null>(null);
  const [catalog,setCatalog]=useState<DriveFile[]>([]),[nextPageToken,setNextPageToken]=useState<string|null>(null),[incompleteSearch,setIncompleteSearch]=useState(false),[catalogLoaded,setCatalogLoaded]=useState(false);
  const [catalogFile,setCatalogFile]=useState<DriveFile|null>(null),[caseId,setCaseId]=useState(activeCaseId||cases[0]?.id||''),[sourceNote,setSourceNote]=useState(''),[importConfirmed,setImportConfirmed]=useState(false);
  const [reviewedText,setReviewedText]=useState(''),[reviewNote,setReviewNote]=useState(''),[reviewConfirmed,setReviewConfirmed]=useState(false),[allowAcrossCases,setAllowAcrossCases]=useState(false),[deleteConfirmed,setDeleteConfirmed]=useState(false);
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(''),[notice,setNotice]=useState<Notice|null>(null);
  const [query,setQuery]=useState(''),[matches,setMatches]=useState<KnowledgeContext|null>(null);

  const loadLibrary=useCallback(async()=>{
    const result=await responseJson<LibraryResponse>(await fetch('/api/google-drive',{credentials:'same-origin',cache:'no-store'}));
    setConnection(result.connection);setDocuments(result.items.filter(item=>item.state!=='deleted'));return result;
  },[]);
  const open=useCallback(async(id:string)=>{
    setBusy('detail');setNotice(null);
    try{
      const result=await responseJson<DriveDocument>(await fetch(`/api/google-drive?id=${encodeURIComponent(id)}`,{credentials:'same-origin',cache:'no-store'}));
      setSelected(result);setReviewedText(result.reviewedText||result.originalText);setReviewNote('');setReviewConfirmed(false);setAllowAcrossCases(false);setDeleteConfirmed(false);
    }catch(error){setNotice({kind:'error',text:error instanceof Error?error.message:'无法读取 Drive 资料。'});}
    finally{setBusy('');}
  },[]);

  useEffect(()=>{void loadLibrary().catch(error=>setNotice({kind:'error',text:error instanceof Error?error.message:'无法读取 Drive 连接状态。'})).finally(()=>setLoading(false));},[loadLibrary]);

  async function loadCatalog(pageToken?:string){
    setBusy(pageToken?'catalog-more':'catalog');setNotice(null);
    try{
      const query=new URLSearchParams({catalog:'1'});if(pageToken)query.set('pageToken',pageToken);
      const result=await responseJson<DrivePage>(await fetch(`/api/google-drive?${query}`,{credentials:'same-origin',cache:'no-store'}));
      setCatalog(value=>pageToken?[...value,...result.files.filter(file=>!value.some(item=>item.id===file.id))]:result.files);
      setNextPageToken(result.nextPageToken||null);setIncompleteSearch(result.incompleteSearch);setCatalogLoaded(true);
      if(result.incompleteSearch)setNotice({kind:'info',text:'Google Drive 表示本页目录可能不完整，可继续加载下一页或稍后刷新。'});
    }catch(error){setNotice({kind:'error',text:error instanceof Error?error.message:'无法读取 Drive 目录。'});}
    finally{setBusy('');}
  }

  async function importFile(){
    if(!catalogFile||!caseId||!importConfirmed||busy)return;
    setBusy('import');setNotice(null);
    try{
      const result=await responseJson<DriveDocument>(await fetch('/api/google-drive',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify({action:'import',caseId,fileId:catalogFile.id,sourceNote:sourceNote.trim(),confirmed:true})}));
      setDocuments(value=>[result,...value.filter(item=>item.id!==result.id)]);setSelected(result);setReviewedText(result.reviewedText||result.originalText);setCatalogFile(null);setSourceNote('');setImportConfirmed(false);setReviewNote('');setReviewConfirmed(false);setAllowAcrossCases(false);setDeleteConfirmed(false);
      setNotice({kind:'success',text:'资料正文已导入待复核区。人工复核通过前，AI 不会参考。'});
    }catch(error){setNotice({kind:'error',text:error instanceof Error?error.message:'Drive 资料导入未完成。'});}
    finally{setBusy('');}
  }

  async function search(){
    if(!query.trim()||!caseId||busy)return;setBusy('search');setNotice(null);setMatches(null);
    try{setMatches(await responseJson<KnowledgeContext>(await fetch(`/api/google-drive?${new URLSearchParams({caseId,search:query.trim()})}`,{credentials:'same-origin',cache:'no-store'})));}
    catch(error){setNotice({kind:'error',text:error instanceof Error?error.message:'检索未完成。'});}finally{setBusy('');}
  }

  async function act(action:'save'|'approve'|'withdraw'|'delete'){
    if(!selected||busy)return;
    if(textBytes(reviewedText)>64_000){setNotice({kind:'error',text:'复核文字不能超过 64 KB。'});return;}
    setBusy(action);setNotice(null);
    try{
      const result=await responseJson<DriveDocument>(await fetch('/api/google-drive',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify({action,id:selected.id,version:selected.version,reviewedText,note:reviewNote.trim(),confirmed:action==='approve'?reviewConfirmed:action==='delete'?deleteConfirmed:undefined,allowAcrossCases:action==='approve'?allowAcrossCases:undefined})}));
      if(action==='delete'){
        setDocuments(value=>value.filter(item=>item.id!==selected.id));setSelected(null);setReviewedText('');setNotice({kind:'success',text:'资料已从处理列表移除，之后不会再供 AI 检索；既有报告来源记录保持不变。'});return;
      }
      setDocuments(value=>[result,...value.filter(item=>item.id!==result.id)]);setSelected(result);setReviewedText(result.reviewedText||result.originalText);setReviewNote('');setReviewConfirmed(false);setAllowAcrossCases(false);setDeleteConfirmed(false);
      setNotice({kind:'success',text:action==='approve'?'资料已复核，之后可供 AI 按客户问题检索。':action==='withdraw'?'资料已撤回，之后不再供 AI 检索。':'复核稿已保存；需要再次复核通过后才能供 AI 参考。'});
    }catch(error){setNotice({kind:'error',text:error instanceof Error?error.message:'Drive 资料操作未完成。'});}
    finally{setBusy('');}
  }

  if(loading)return <div className="material-loading">正在读取 Google Drive 资料状态…</div>;
  return <section className="material-upload panel" aria-labelledby="google-drive-library-title"><header><div><span className="eyebrow">GOOGLE DRIVE · READ ONLY</span><h2 id="google-drive-library-title">Google Drive 参考资料</h2><p>目录只在点击后读取；选定资料导入并经人工复核通过后，AI 才能按客户问题检索。文档与幻灯片仅提取文字，嵌入图片和视频不在此范围。</p></div><span className="source-pill">{connection.connected?'本机已保存只读授权':connection.needsReconnect?'需要重新授权':connection.configured?'等待只读授权':'等待本机只读配置'}</span></header>
    {!connection.configured&&<p className="material-warning">尚未配置 Demo 的 Google Drive 只读授权。请先完成本机授权脚本；此页面不会要求输入 Google 密码，也不会假装已连接。</p>}
    {connection.needsReconnect&&<p className="material-warning">Google 授权账号不匹配、已失效或尚未核实。请用项目指定账号重新授权后刷新目录；现有已复核快照仍保留来源记录。</p>}
    {notice&&<p role={notice.kind==='error'?'alert':'status'} className={`material-message ${notice.kind}`}>{notice.text}</p>}
    <div className="material-upload-actions"><button type="button" className="button button-secondary" disabled={Boolean(busy)||!connection.connected} onClick={()=>void loadCatalog()}>{busy==='catalog'?'正在读取目录…':catalogLoaded?'刷新 Drive 目录':'读取 Drive 目录'}</button><small>此操作只读取目录元数据，不会读取文件正文。</small></div>
    <details className="material-events"><summary>测试问题检索（不调用 AI）</summary><div className="material-form-grid"><label>检索案例<select value={caseId} onChange={event=>{setCaseId(event.target.value);setMatches(null);}}><option value="">请选择已分配案例</option>{cases.map(record=><option key={record.id} value={record.id}>{record.clientName||record.id}</option>)}</select></label><label>客户可能问的问题<input value={query} maxLength={500} onChange={event=>setQuery(event.target.value)} placeholder="例如：长期护理有哪些照顾安排？"/></label></div><button type="button" className="button button-secondary" disabled={Boolean(busy)||!caseId||!query.trim()} onClick={()=>void search()}>{busy==='search'?'正在检索…':'查看可用参考片段'}</button>{matches&&<div role="status">{matches.notices.map((item,index)=><p key={index}>{item}</p>)}<p>找到 {matches.sources.length} 个相关片段；这是本地检索结果，不是 AI 回答。</p>{matches.sources.map(source=><details key={source.id}><summary>{source.title} · {source.path.startsWith('drive/')?'Drive 已复核资料':source.path.startsWith('uploads/')?'已复核上传资料':'GitHub／本地资料'}</summary><p>来源：{source.path} · 版本 {source.revision.slice(0,12)} · 第 {source.startLine}–{source.endLine} 行</p><pre>{source.excerpt}</pre></details>)}</div>}</details>
    {catalogLoaded&&<section className="material-events" aria-label="Google Drive 目录"><h3>Drive 目录</h3>{catalog.length?<div>{catalog.map(file=><div key={file.id} className="material-list-row"><div className="material-list-open"><span className="material-kind" aria-hidden="true">D</span><span><b>{file.name}</b><small>{fileKind(file)}{file.modifiedTime?` · ${new Date(file.modifiedTime).toLocaleString('zh-CN')}`:''}</small></span><span className={`status ${readable(file)?'material-state-approved':'material-state-failed'}`}>{readable(file)?'可导入':'暂不支持'}</span></div><button type="button" className="button button-secondary material-delete" disabled={Boolean(busy)||!readable(file)} onClick={()=>{setCatalogFile(file);setImportConfirmed(false);setSourceNote('');}}>选择</button></div>)}</div>:<p className="material-empty">目录中没有可显示的文件。</p>}{nextPageToken&&<button type="button" className="button button-secondary" disabled={Boolean(busy)} onClick={()=>void loadCatalog(nextPageToken)}>{busy==='catalog-more'?'正在加载…':'加载下一页'}</button>}{incompleteSearch&&<p className="material-warning">Google Drive 返回不完整目录标记；当前列表不能视为整个账号的完整清单。</p>}</section>}
    {catalogFile&&<section className="material-events" aria-label="导入 Drive 资料"><h3>导入“{catalogFile.name}”</h3><div className="material-form-grid"><label>关联复核案例<select value={caseId} onChange={event=>setCaseId(event.target.value)} required><option value="">请选择已分配案例</option>{cases.map(record=><option key={record.id} value={record.id}>{record.clientName||record.id}</option>)}</select></label><label>来源说明<textarea value={sourceNote} onChange={event=>setSourceNote(event.target.value)} rows={3} maxLength={1000} placeholder="来源机构、发布日期、用途或授权范围"/></label></div>{!cases.length&&<p className="material-warning">当前没有分配给 Charles 的案例，暂时不能导入资料。</p>}<label className="check-label material-consent"><input type="checkbox" checked={importConfirmed} onChange={event=>setImportConfirmed(event.target.checked)}/><span>我确认有权将这份资料导入 Aeconn；导入时只读取所选文件正文，且必须人工复核后才允许 AI 参考。</span></label><div className="material-upload-actions"><button type="button" className="button button-primary" disabled={Boolean(busy)||!caseId||!importConfirmed||!cases.length} onClick={()=>void importFile()}>{busy==='import'?'正在导入…':'导入到待复核区'}</button><button type="button" className="button button-secondary" disabled={Boolean(busy)} onClick={()=>setCatalogFile(null)}>取消</button></div></section>}
    <div className="material-workspace"><section className="material-list panel" aria-label="Google Drive 已导入文件"><header><div><span className="eyebrow">DRIVE REVIEW LOG</span><h2>Drive 资料处理列表</h2></div><span>{documents.length} 项</span></header>{documents.length?<div>{documents.map(item=><div key={item.id} className={`material-list-row${selected?.id===item.id?' selected':''}`}><button type="button" className="material-list-open" disabled={Boolean(busy)} onClick={()=>void open(item.id)}><span className="material-kind" aria-hidden="true">D</span><span><b>{item.title}</b><small>{item.file.name}</small></span><span className={`status material-state-${item.state}`}>{stateLabels[item.state]}</span></button></div>)}</div>:<p className="material-empty">暂无 Drive 导入资料。</p>}</section>
      <section className="material-detail panel" aria-label="Drive 资料复核">{selected?<><header><div><span className="eyebrow">DRIVE SOURCE REVIEW</span><h2>{selected.title}</h2><p>{selected.file.name} · {stateLabels[selected.state]}</p></div></header>{selected.notice&&<p className="material-warning">{selected.notice}</p>}<dl className="material-meta"><div><dt>来源说明</dt><dd>{selected.sourceNote||'未填写'}</dd></div><div><dt>Drive 文件版本</dt><dd>{selected.file.version||'未提供'}</dd></div><div><dt>Drive 修改时间</dt><dd>{selected.file.modifiedTime?new Date(selected.file.modifiedTime).toLocaleString('zh-CN'):'未提供'}</dd></div><div><dt>参考范围</dt><dd>{scopeLabels[selected.scope]}</dd></div>{selected.revision&&<div><dt>批准快照</dt><dd>{selected.revision}</dd></div>}</dl><label>{selected.researchExcerpt?'研究原文摘录（仅限所列片段，批准前在线核对）':'Drive 原始提取'}<textarea value={selected.originalText} readOnly rows={8}/></label><label>人工复核稿<textarea value={reviewedText} onChange={event=>setReviewedText(event.target.value)} rows={12} maxLength={64_000}/><small>{textBytes(reviewedText).toLocaleString()} / 64,000 bytes</small></label><label>复核备注<textarea value={reviewNote} onChange={event=>setReviewNote(event.target.value)} rows={3} maxLength={1000}/></label>{selected.state==='approved'&&reviewedText!==selected.reviewedText&&<p className="material-warning">修改已批准资料后，保存会撤回当前 AI 参考资格，待重新复核。</p>}<label className="check-label material-review-check"><input type="checkbox" checked={reviewConfirmed} onChange={event=>setReviewConfirmed(event.target.checked)}/><span>已对照 Drive 原资料核对正文、来源和适用范围</span></label><label className="check-label material-review-check"><input type="checkbox" checked={allowAcrossCases} onChange={event=>setAllowAcrossCases(event.target.checked)}/><span>这是公司通用资料，且不含客户个人信息，可供公司内所有顾问的案例参考</span></label><div className="material-review-actions"><button type="button" className="button button-secondary" disabled={Boolean(busy)} onClick={()=>void act('save')}>保存复核稿</button><button type="button" className="button button-primary" disabled={Boolean(busy)||!reviewConfirmed} onClick={()=>void act('approve')}>复核通过并允许 AI 参考</button>{selected.state==='approved'&&<button type="button" className="button button-danger" disabled={Boolean(busy)} onClick={()=>void act('withdraw')}>撤回参考资格</button>}</div><details className="material-events"><summary>查看来源与处理记录</summary>{selected.events.map((event,index)=><p key={`${event.at}-${index}`}><time>{new Date(event.at).toLocaleString('zh-CN')}</time> · {event.action} · {event.note||'无备注'}</p>)}</details><section className="material-warning"><label className="check-label"><input type="checkbox" checked={deleteConfirmed} onChange={event=>setDeleteConfirmed(event.target.checked)}/><span>确认从处理列表删除；之后不再供 AI 检索，既有报告的来源记录仍保留</span></label><button type="button" className="button button-danger" disabled={Boolean(busy)||!deleteConfirmed} onClick={()=>void act('delete')}>{busy==='delete'?'正在删除…':'删除这份 Drive 资料'}</button></section></>:<div className="material-empty material-empty-detail"><h2>选择一份 Drive 资料</h2><p>查看导入正文、来源版本、复核范围和处理记录。</p></div>}</section></div>
  </section>;
}
