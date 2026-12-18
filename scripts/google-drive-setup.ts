import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import nextEnv from '@next/env';
import { beginDriveAuthorization, parseDriveClientConfig, DriveAuthError, type DriveAuthorization } from '../lib/google-drive-auth';

// Run in a local terminal; never print client JSON, authorization codes or tokens.
nextEnv.loadEnvConfig(process.cwd());
const args=process.argv.slice(2);
const option=(name:string)=>{const index=args.indexOf(name);return index<0?'':args[index+1]||'';};
const clientPath=option('--client-json'),orgId=option('--org'),output=option('--authorization-page'),account=option('--account')||process.env.GOOGLE_DRIVE_EXPECTED_ACCOUNT||'';
if(!clientPath||!orgId||!output||!account)throw new Error('Usage: npm run drive:authorize -- --client-json <local JSON> --org <organization id> --account <expected Google email> --authorization-page <private local HTML path>');
let authorization:DriveAuthorization|undefined;
try{
  const info=await stat(resolve(clientPath));if(!info.isFile()||info.size>32_000)throw new Error();
  const client=parseDriveClientConfig(JSON.parse(await readFile(resolve(clientPath),'utf8')));
  authorization=await beginDriveAuthorization(client,orgId,undefined,undefined,15*60_000,account);
  const escape=(value:string)=>value.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');
  const page=resolve(output);await mkdir(dirname(page),{recursive:true});
  await writeFile(page,`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Aeconn Google Drive 只读授权</title><style>body{max-width:660px;margin:10vh auto;padding:24px;background:#f5f3ed;color:#203c37;font:18px/1.8 system-ui}a{display:inline-block;padding:12px 22px;background:#203c37;color:white;border-radius:8px}small{display:block;margin-top:24px}</style><h1>连接 Google Drive</h1><p>请用存放参考资料的 Google 账号登录，核对权限为只读。授权不会自动批准资料，Charles 仍需逐份复核。</p><a href="${escape(authorization.url)}" rel="noreferrer">在 Google 官方页面授权</a><small>此链接十五分钟有效。不要分享此临时页面。授权完成后关闭本页，返回 Demo 资料库查看状态。</small></html>`,{mode:0o600});
  console.log('已生成本机授权页面，等待你在 Google 官方页面完成登录与只读授权（十五分钟有效）。');
  await authorization.finished;
  // Replace the one-time URL once it is no longer useful.
  await writeFile(page,'<!doctype html><meta charset="utf-8"><title>Aeconn 授权结果</title><p>Google Drive 只读授权已安全保存。请返回 Demo 复核账号的资料库。</p>',{mode:0o600});
  console.log('Google Drive 只读授权已安全保存到当前 Windows 用户的加密凭证目录。未调用 AI 或邮件。');
}catch(error){
  console.error(error instanceof DriveAuthError?error.message:'Google Drive 只读授权未完成。请核对桌面 OAuth JSON、测试用户、授权范围和网络后重新开始。凭证内容未输出。');
  process.exitCode=1;
}finally{authorization?.cancel();}
