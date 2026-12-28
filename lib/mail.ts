/** Mail transport boundary. There is deliberately no configured live sender in this demo. */
export type DeliveryState='pending'|'dry_run'|'accepted'|'delivered'|'failed'|'unknown';
export interface MailSnapshot { idempotencyKey:string;recipient:string;recipientVerified:boolean;body:string;pdf:Uint8Array;version:number;snapshotId:string;approvedSnapshotId:string|null;reviewed:boolean;policy:'pending'|'allow'|'reviewed_only' }
export interface MailPreview { recipient:string;body:string;pdf:Uint8Array;label:'未发送 · dry-run' }
export interface MailProvider { preview(snapshot:MailSnapshot):MailPreview;send(snapshot:MailSnapshot):Promise<{status:DeliveryState;providerId?:string}>;reconcile?(idempotencyKey:string):Promise<DeliveryState> }
export class DryRunMailProvider implements MailProvider {
  preview(snapshot:MailSnapshot):MailPreview {validateMailSnapshot(snapshot,false);return {recipient:snapshot.recipient,body:snapshot.body,pdf:snapshot.pdf,label:'未发送 · dry-run'};}
  async send(snapshot:MailSnapshot){this.preview(snapshot);return {status:'dry_run' as const};}
}

export interface ReviewMailSnapshot {
  idempotencyKey:string;
  recipient:string;
  recipientVerified:boolean;
  caseNumber:string;
  reportVersion:number;
  snapshotId:string;
  pdf:Uint8Array;
  reviewUrl:string;
}
export interface ReviewMailMessage {
  subject:'有一份报告等您批准';
  text:string;
  html:string;
  attachment:{filename:string;content:Uint8Array;contentType:'application/pdf'};
}
export interface ReviewMailProvider {
  preview(snapshot:ReviewMailSnapshot):ReviewMailMessage&{label:'演示模式，邮件未寄出'};
  send(snapshot:ReviewMailSnapshot):Promise<{status:DeliveryState;providerId?:string}>;
}

function safeReviewUrl(value:string,live:boolean){
  let url:URL;
  try{url=new URL(value);}catch{throw new Error('审批链接必须是有效地址。')}
  const host=url.hostname.toLowerCase();
  const privateIpv4=/^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host);
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('审批链接必须是无凭证的 HTTP(S) 地址。');
  if(live&&(url.protocol!=='https:'||host==='localhost'||host.endsWith('.local')||privateIpv4||host==='::1'||host==='[::1]'||host==='0.0.0.0'))throw new Error('真实审批邮件必须使用公网 HTTPS 链接。');
  return url;
}

function validateReviewSnapshot(snapshot:ReviewMailSnapshot,live=false){
  if(live&&(!snapshot.recipientVerified||!/^[a-z0-9._%+\-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(snapshot.recipient)||/@(?:.+\.)?(?:example\.(?:com|org|net)|example|invalid|test)$/i.test(snapshot.recipient)))throw new Error('Charles 审批邮箱尚未核验。');
  if(!snapshot.idempotencyKey||snapshot.idempotencyKey.length>256)throw new Error('审批邮件幂等键无效。');
  if(!snapshot.caseNumber.trim()||/[\r\n]/.test(snapshot.caseNumber)||snapshot.caseNumber.length>100||!Number.isSafeInteger(snapshot.reportVersion)||snapshot.reportVersion<1||!snapshot.snapshotId.trim())throw new Error('审批邮件未绑定有效的案例、版本和快照。');
  if(snapshot.pdf.length<500||Buffer.from(snapshot.pdf).subarray(0,4).toString()!=='%PDF')throw new Error('审批邮件缺少同版本 PDF 附件。');
  safeReviewUrl(snapshot.reviewUrl,live);
}

export function buildReviewMail(snapshot:ReviewMailSnapshot):ReviewMailMessage {
  validateReviewSnapshot(snapshot);
  const caseNumber=snapshot.caseNumber.trim();
  const safeName=caseNumber.replace(/[^A-Za-z0-9_-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,80)||'case';
  const escape=(value:string)=>value.replace(/[&<>'"]/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[char]!));
  return {
    subject:'有一份报告等您批准',
    text:`案例编号：${caseNumber}\n报告版本：v${snapshot.reportVersion}\n\n查看并审批：${snapshot.reviewUrl}`,
    html:`<p>案例编号：${escape(caseNumber)}</p><p>报告版本：v${snapshot.reportVersion}</p><p><a href="${escape(snapshot.reviewUrl)}">查看并审批</a></p>`,
    attachment:{filename:`aeconn-${safeName}-v${snapshot.reportVersion}.pdf`,content:snapshot.pdf,contentType:'application/pdf'},
  };
}

export class DryRunReviewMailProvider implements ReviewMailProvider {
  preview(snapshot:ReviewMailSnapshot){return {...buildReviewMail(snapshot),label:'演示模式，邮件未寄出' as const};}
  async send(snapshot:ReviewMailSnapshot){this.preview(snapshot);return {status:'dry_run' as const};}
}

/** Resend transport for the dedicated Charles approval email. The caller owns
 * durable unknown/accepted state and must never blindly retry an unknown send. */
export class ResendReviewMailProvider implements ReviewMailProvider {
  private static readonly endpoint='https://api.resend.com/emails';
  constructor(private options:{apiKey:string;from:string;fetcher?:typeof fetch}){
    if(!options.apiKey.trim())throw new Error('审批邮件服务缺少 API Key。');
    if(!/^\S+@\S+\.\S+$/.test(options.from))throw new Error('审批邮件发件地址无效。');
  }
  preview(snapshot:ReviewMailSnapshot){return new DryRunReviewMailProvider().preview(snapshot);}
  async send(snapshot:ReviewMailSnapshot){
    validateReviewSnapshot(snapshot,true);
    const message=buildReviewMail(snapshot),fetcher=this.options.fetcher??fetch;
    let response:Response;
    try{response=await fetcher(ResendReviewMailProvider.endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(20_000),headers:{
      Authorization:`Bearer ${this.options.apiKey}`,'Content-Type':'application/json','Idempotency-Key':snapshot.idempotencyKey,
    },body:JSON.stringify({from:this.options.from,to:[snapshot.recipient],subject:message.subject,text:message.text,html:message.html,
      attachments:[{filename:message.attachment.filename,content:Buffer.from(message.attachment.content).toString('base64'),content_type:message.attachment.contentType}]})});}
    catch{return {status:'unknown' as const};}
    if(!response.ok)return {status:'failed' as const};
    let value:{id?:unknown};try{value=await response.json() as {id?:unknown};}catch{return {status:'unknown' as const};}
    if(typeof value.id!=='string'||!value.id)return {status:'unknown' as const};
    return {status:'accepted' as const,providerId:value.id};
  }
}
export function validateMailSnapshot(snapshot:MailSnapshot,live:boolean){
  if(!snapshot.approvedSnapshotId||snapshot.snapshotId!==snapshot.approvedSnapshotId)throw new Error('发送批准未绑定当前快照。');
  if(snapshot.body.length<200||snapshot.pdf.length<500||Buffer.from(snapshot.pdf).subarray(0,4).toString()!=='%PDF')throw new Error('完整正文与真实 PDF 附件缺一不可。');
  if(live&&(!snapshot.recipientVerified||/\.(example|invalid)$/.test(snapshot.recipient)))throw new Error('真实收件人未核验。');
  if(live&&!snapshot.reviewed&&snapshot.policy!=='allow')throw new Error('未复核草稿真实发送政策不允许。');
}
/** Implementations must use a vendor idempotency key and return accepted separately from delivered. */
export class GuardedLiveMailProvider implements MailProvider {
  constructor(private transport:(snapshot:MailSnapshot)=>Promise<{status:DeliveryState;providerId?:string}>,private lookup:(key:string)=>Promise<DeliveryState>){}
  preview(snapshot:MailSnapshot){return new DryRunMailProvider().preview(snapshot);}
  async send(snapshot:MailSnapshot){validateMailSnapshot(snapshot,true);return this.transport(snapshot);}
  reconcile(key:string){return this.lookup(key);}
}
/** Caller persists `unknown` BEFORE the network call; restart must reconcile it, never blindly retry. */
export async function deliverTarget(provider:MailProvider,snapshot:MailSnapshot,current:DeliveryState,persist:(state:DeliveryState)=>void):Promise<DeliveryState>{
  if(['accepted','delivered','dry_run'].includes(current))return current;
  if(current==='unknown'){const state=await provider.reconcile?.(snapshot.idempotencyKey)??'unknown';persist(state);return state;}
  persist('unknown');
  try{const result=await provider.send(snapshot);persist(result.status);return result.status;}catch{persist('unknown');return 'unknown';}
}
