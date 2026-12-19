import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export interface DriveClientConfig { clientId:string; clientSecret:string }
export interface DriveCredential { client:DriveClientConfig; refreshToken:string; scope:string; needsReconnect:boolean; account?:string }
export interface DriveCredentialStore { read(orgId:string):Promise<DriveCredential|null>; write(orgId:string,value:DriveCredential):Promise<void> }
export class DriveAuthError extends Error { constructor(message='Google Drive 只读授权未完成或已失效，请在本机重新授权。',public reconnect=false){super(message);} }

/** Parse in memory; callers must never print the downloaded credential object. */
export function parseDriveClientConfig(value:unknown):DriveClientConfig {
  const installed=(value as {installed?:Record<string,unknown>}|null)?.installed;
  if(!installed || typeof installed.client_id!=='string' || !/^[A-Za-z0-9._-]{8,250}\.apps\.googleusercontent\.com$/.test(installed.client_id)
    || typeof installed.client_secret!=='string' || installed.client_secret.length<8 || installed.client_secret.length>300
    || installed.auth_uri!=='https://accounts.google.com/o/oauth2/auth' || installed.token_uri!==TOKEN_ENDPOINT) {
    throw new DriveAuthError('需要 Google 下载的“桌面应用”OAuth JSON；配置类型或官方端点不正确。');
  }
  return {clientId:installed.client_id,clientSecret:installed.client_secret};
}

/** Windows CurrentUser DPAPI. Plaintext travels through stdin/stdout only, never arguments or logs. */
async function protect(value:string,decrypt=false):Promise<string>{
  if(process.platform!=='win32')throw new DriveAuthError('此本机授权存储需要 Windows 当前用户安全存储。');
  const script=`$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $s=[Console]::In.ReadToEnd(); $e=[Text.Encoding]::UTF8.GetBytes('Aeconn.GoogleDrive.v1'); `+(decrypt
    ? "$b=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($s),$e,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Text.Encoding]::UTF8.GetString($b));"
    : "$b=[Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($s),$e,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($b));");
  return new Promise((resolve,reject)=>{
    const child=execFile('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:10_000,maxBuffer:64_000},(error,stdout)=>error?reject(new DriveAuthError('本机凭证安全存储不可用，请勿改用明文令牌。')):resolve(stdout));
    child.stdin?.on('error',()=>undefined);child.stdin?.end(value);
  });
}
function vaultPath(orgId:string){
  if(!process.env.LOCALAPPDATA)throw new DriveAuthError('找不到当前 Windows 用户的安全配置目录。');
  return join(process.env.LOCALAPPDATA,'Aeconn','GoogleDrive',`${createHash('sha256').update(orgId).digest('hex')}.dpapi`);
}
export const driveCredentialStore:DriveCredentialStore={
  async read(orgId){
    let encrypted:string;
    try{encrypted=await readFile(/* turbopackIgnore: true */ vaultPath(orgId),'utf8');}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw new DriveAuthError('无法读取本机 Google 授权配置。');}
    if(encrypted.length>64_000)throw new DriveAuthError();
    try{
      const row=JSON.parse(await protect(encrypted,true)) as DriveCredential;
      if(!row.client?.clientId || !row.client?.clientSecret || !row.refreshToken || row.scope!==DRIVE_READONLY_SCOPE || typeof row.needsReconnect!=='boolean')throw new Error();
      return row;
    }catch{throw new DriveAuthError('无法解锁 Google 只读授权，请使用原 Windows 用户重新授权。');}
  },
  async write(orgId,value){
    const path=vaultPath(orgId);await mkdir(dirname(path),{recursive:true});
    const encrypted=await protect(JSON.stringify(value));
    const temporary=`${path}.${randomBytes(8).toString('hex')}.tmp`;
    await writeFile(temporary,encrypted,{encoding:'utf8',mode:0o600});await rename(temporary,path);
  },
};

async function tokenRequest(params:URLSearchParams,fetcher:typeof fetch):Promise<Record<string,unknown>>{
  let response:Response;
  try{response=await fetcher(TOKEN_ENDPOINT,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:params,redirect:'error',signal:AbortSignal.timeout(15_000)});}
  catch{throw new DriveAuthError('Google 授权服务暂时不可用，请稍后重试。');}
  // Do not echo upstream error bodies, which may contain credentials or codes.
  if(!response.ok){await response.body?.cancel().catch(()=>undefined);throw new DriveAuthError(undefined,response.status===400||response.status===401);}
  return readAuthJson(response);
}
async function readAuthJson(response:Response):Promise<Record<string,unknown>>{
  const reader=response.body?.getReader();if(!reader)throw new DriveAuthError();
  const chunks:Uint8Array[]=[];let bytes=0;
  try{while(true){const item=await reader.read();if(item.done)break;bytes+=item.value.byteLength;if(bytes>32_000){await reader.cancel();throw new DriveAuthError();}chunks.push(item.value);}}
  finally{reader.releaseLock();}
  try{const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!value||typeof value!=='object'||Array.isArray(value))throw new Error();return value;}catch{throw new DriveAuthError();}
}
function verifyTokenResponse(value:Record<string,unknown>,requireScope:boolean){
  if(typeof value.access_token!=='string'||!value.access_token||value.access_token.length>8_000||value.token_type!=='Bearer'
    || typeof value.expires_in!=='number'||value.expires_in<=0||value.expires_in>86_400
    || (requireScope||value.scope!==undefined)&&value.scope!==DRIVE_READONLY_SCOPE)throw new DriveAuthError('Google 未授予预期的 Drive 只读权限，请重新核对授权范围。');
}
function requiredAccount(store:DriveCredentialStore,requested?:string):string{
  const configured=process.env.GOOGLE_DRIVE_EXPECTED_ACCOUNT?.trim().toLowerCase()||'';
  if(store===driveCredentialStore&&!configured)throw new DriveAuthError('请先配置项目指定的 Google 账号，再进行授权。');
  const account=requested?.trim().toLowerCase()||configured;
  if(!account){if(store===driveCredentialStore)throw new DriveAuthError('请先配置项目指定的 Google 账号，再进行授权。');return '';}
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account))throw new DriveAuthError('项目指定的 Google 账号邮箱格式不正确。');
  if(store===driveCredentialStore&&configured&&account!==configured)throw new DriveAuthError('授权账号与项目指定账号不一致，本次不会发起授权。');
  return account;
}
function accountMatches(value:DriveCredential,expected:string){return !expected||value.account?.trim().toLowerCase()===expected;}
export async function driveConnectionStatus(orgId:string,store=driveCredentialStore,expectedAccount?:string){
  if(store===driveCredentialStore&&process.env.GOOGLE_DRIVE_ENABLED!=='on')return {configured:false,connected:false,needsReconnect:false};
  try{const expected=requiredAccount(store,expectedAccount),value=await store.read(orgId),mismatch=Boolean(value&&!accountMatches(value,expected));return {configured:Boolean(value),connected:Boolean(value&&!value.needsReconnect&&!mismatch),needsReconnect:Boolean(value?.needsReconnect||mismatch)};}
  catch{return {configured:true,connected:false,needsReconnect:true};}
}
const tokens=new Map<string,{token:string;expires:number}>();
const refreshing=new Map<string,Promise<string>>();
export async function driveAccessToken(orgId:string,store=driveCredentialStore,fetcher:typeof fetch=fetch,expectedAccount?:string):Promise<string>{
  if(store===driveCredentialStore&&process.env.GOOGLE_DRIVE_ENABLED!=='on')throw new DriveAuthError('Google Drive 接入尚未启用，请先完成本机只读授权。');
  const expected=requiredAccount(store,expectedAccount);
  // Read the vault first, so a reconnect or local disable is not bypassed by a cached access token.
  const credential=await store.read(orgId);if(!credential||credential.needsReconnect)throw new DriveAuthError();
  if(!accountMatches(credential,expected))throw new DriveAuthError('已保存的 Google 授权账号与项目指定账号不一致，请重新授权。',true);
  const key=createHash('sha256').update(orgId+'\0'+credential.refreshToken).digest('hex');
  const cached=tokens.get(key);if(cached&&cached.expires>Date.now())return cached.token;
  const pending=refreshing.get(key);if(pending)return pending;
  const work=(async()=>{
    let value:Record<string,unknown>;
    try{value=await tokenRequest(new URLSearchParams({client_id:credential.client.clientId,client_secret:credential.client.clientSecret,refresh_token:credential.refreshToken,grant_type:'refresh_token'}),fetcher);}
    catch(error){if(error instanceof DriveAuthError&&error.reconnect){const current=await store.read(orgId);if(current?.refreshToken===credential.refreshToken)await store.write(orgId,{...current,needsReconnect:true});}throw error;}
    verifyTokenResponse(value,false);
    // Another setup may replace credentials while the refresh is in flight.
    const current=await store.read(orgId);if(current?.refreshToken!==credential.refreshToken||current.needsReconnect||!accountMatches(current,expected))throw new DriveAuthError('Google 授权状态或账号已变化，请重新授权。');
    const token=String(value.access_token);tokens.set(key,{token,expires:Date.now()+Math.max(0,Number(value.expires_in)-60)*1000});return token;
  })();refreshing.set(key,work);
  try{return await work;}finally{refreshing.delete(key);}
}

export interface DriveAuthorization { url:string; finished:Promise<void>; cancel:()=>void }
/** One-shot loopback OAuth flow. Login and consent are performed by the user in Google's normal browser. */
export async function beginDriveAuthorization(client:DriveClientConfig,orgId:string,store=driveCredentialStore,fetcher:typeof fetch=fetch,timeoutMs=5*60_000,expectedAccount?:string):Promise<DriveAuthorization>{
  expectedAccount=requiredAccount(store,expectedAccount);
  const state=randomBytes(32).toString('base64url'),verifier=randomBytes(48).toString('base64url');
  let complete!:()=>void,fail!:(error:Error)=>void,used=false;
  const finished=new Promise<void>((resolve,reject)=>{complete=resolve;fail=reject;});
  // Attach a handler immediately; the caller may only await after opening a browser.
  void finished.catch(()=>undefined);
  let redirect='';
  const server=createServer((request,response)=>{
    response.setHeader('Cache-Control','no-store');response.setHeader('Content-Type','text/plain; charset=utf-8');response.setHeader('Referrer-Policy','no-referrer');response.setHeader('X-Content-Type-Options','nosniff');
    if(!redirect){response.writeHead(503).end('Authorization starting.');return;}
    const expected=new URL(redirect);
    if(request.method!=='GET'||request.headers.host!==expected.host){response.writeHead(400).end('Invalid callback.');return;}
    const url=new URL(request.url||'/',redirect),received=url.searchParams.get('state')||'';
    if(url.pathname!==expected.pathname||url.searchParams.getAll('state').length!==1||!/^[A-Za-z0-9_-]{43}$/.test(received)||!timingSafeEqual(Buffer.from(received),Buffer.from(state))){response.writeHead(400).end('Invalid callback.');return;}
    if(used){response.writeHead(409).end('Authorization already handled.');return;}
    used=true;clearTimeout(timer);server.close();
    const code=url.searchParams.get('code');
    if(url.searchParams.has('error')||!code||code.length>8_000||url.searchParams.getAll('code').length!==1){response.writeHead(400).end('授权未完成，请返回 Aeconn。');fail(new DriveAuthError());return;}
    response.end('Google 授权已返回，正在核对只读权限。请关闭此页，回到 Aeconn 查看结果。');
    void (async()=>{
      const value=await tokenRequest(new URLSearchParams({client_id:client.clientId,client_secret:client.clientSecret,code,code_verifier:verifier,redirect_uri:redirect,grant_type:'authorization_code'}),fetcher);
      verifyTokenResponse(value,true);
      if(typeof value.refresh_token!=='string'||!value.refresh_token||value.refresh_token.length>8_000)throw new DriveAuthError('Google 未返回离线授权，请重新授权并确认测试用户设置。');
      if(expectedAccount){
        const response=await fetcher('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)',{headers:{Authorization:`Bearer ${value.access_token}`},redirect:'error',signal:AbortSignal.timeout(10_000)});
        if(!response.ok){await response.body?.cancel().catch(()=>undefined);throw new DriveAuthError();}
        const about=await readAuthJson(response),account=(about.user as {emailAddress?:unknown}|undefined)?.emailAddress;
        if(typeof account!=='string'||account.toLowerCase()!==expectedAccount.toLowerCase())throw new DriveAuthError('授权账号与指定账号不一致，本次不会保存连接。');
      }
      await store.write(orgId,{client,refreshToken:value.refresh_token,scope:DRIVE_READONLY_SCOPE,needsReconnect:false,...(expectedAccount?{account:expectedAccount.toLowerCase()}:{})});
      complete();
    })().catch(error=>fail(error instanceof DriveAuthError?error:new DriveAuthError()));
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',()=>reject(new DriveAuthError('无法创建本机授权回调。')));server.listen(0,'127.0.0.1',resolve);});
  const address=server.address();if(!address||typeof address==='string'){server.close();throw new DriveAuthError();}
  redirect=`http://127.0.0.1:${address.port}/google-drive/callback`;
  const timer=setTimeout(()=>{used=true;server.close();fail(new DriveAuthError('Google 授权已超时，请重新开始。'));},timeoutMs);
  const url=new URL(AUTH_ENDPOINT);url.search=new URLSearchParams({client_id:client.clientId,redirect_uri:redirect,response_type:'code',scope:DRIVE_READONLY_SCOPE,access_type:'offline',prompt:'consent select_account',state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',include_granted_scopes:'false'}).toString();
  if(expectedAccount)url.searchParams.set('login_hint',expectedAccount);
  return {url:url.toString(),finished,cancel(){if(!used){used=true;clearTimeout(timer);server.close();fail(new DriveAuthError('Google 授权已取消。'));}}};
}
