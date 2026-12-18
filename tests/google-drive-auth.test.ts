import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { beginDriveAuthorization, DRIVE_READONLY_SCOPE, driveAccessToken, driveConnectionStatus, driveCredentialStore, parseDriveClientConfig, type DriveCredential, type DriveCredentialStore } from '../lib/google-drive-auth';

const client={clientId:'synthetic-client.apps.googleusercontent.com',clientSecret:'synthetic-secret'};
function memoryStore(){let value:DriveCredential|null=null;return {async read(){return value;},async write(_org:string,row:DriveCredential){value=structuredClone(row);}} satisfies DriveCredentialStore;}
function callback(authUrl:string,overrides:Record<string,string>={}){const url=new URL(authUrl),redirect=new URL(url.searchParams.get('redirect_uri')!);redirect.search=new URLSearchParams({code:'synthetic-code',state:url.searchParams.get('state')!,...overrides}).toString();return redirect;}
const tokenResponse=()=>new Response(JSON.stringify({access_token:'synthetic-access',refresh_token:'synthetic-refresh',scope:DRIVE_READONLY_SCOPE,expires_in:3600,token_type:'Bearer'}));

test('desktop config only accepts downloaded installed Google endpoints',()=>{
  const installed={client_id:client.clientId,client_secret:client.clientSecret,auth_uri:'https://accounts.google.com/o/oauth2/auth',token_uri:'https://oauth2.googleapis.com/token'};
  assert.deepEqual(parseDriveClientConfig({installed}),client);
  assert.throws(()=>parseDriveClientConfig({web:installed}));
  assert.throws(()=>parseDriveClientConfig({installed:{...installed,token_uri:'https://attacker.invalid/token'}}));
});
test('loopback validates state, uses PKCE offline readonly, and saves only after verified grant',async()=>{
  const store=memoryStore();let calls=0;
  const fake:typeof fetch=async(input,init)=>{
    assert.equal(String(input),'https://oauth2.googleapis.com/token');assert.equal(init?.redirect,'error');
    const params=new URLSearchParams(String(init?.body));const verifier=params.get('code_verifier')!;
    assert.equal(createHash('sha256').update(verifier).digest('base64url'),new URL(auth.url).searchParams.get('code_challenge'));
    assert.equal(params.get('code'),'synthetic-code');calls++;return tokenResponse();
  };
  const auth=await beginDriveAuthorization(client,'synthetic-org',store,fake);
  try{
    const url=new URL(auth.url);assert.equal(url.hostname,'accounts.google.com');assert.equal(url.searchParams.get('scope'),DRIVE_READONLY_SCOPE);assert.equal(url.searchParams.get('access_type'),'offline');assert.equal(url.searchParams.get('code_challenge_method'),'S256');assert.equal(new URL(url.searchParams.get('redirect_uri')!).hostname,'127.0.0.1');
    assert.equal((await fetch(callback(auth.url,{state:'x'.repeat(43)}))).status,400);assert.equal(calls,0);assert.equal(await store.read(),null);
    assert.equal((await fetch(callback(auth.url))).status,200);await auth.finished;assert.equal(calls,1);
    assert.deepEqual(await driveConnectionStatus('synthetic-org',store),{configured:true,connected:true,needsReconnect:false});
    assert.equal((await store.read())?.refreshToken,'synthetic-refresh');assert(!JSON.stringify(await store.read()).includes('synthetic-access'));
  }finally{auth.cancel();}
});
test('denied, broader-scope and missing offline grants never persist credentials',async()=>{
  for(const payload of [null,{scope:DRIVE_READONLY_SCOPE+' https://www.googleapis.com/auth/drive'}, {refresh_token:''}]){
    const store=memoryStore();const auth=await beginDriveAuthorization(client,randomUUID(),store,async()=>new Response(JSON.stringify({...await tokenResponse().json(),...payload})));
    try{await fetch(callback(auth.url,payload===null?{error:'access_denied'}:{}));await assert.rejects(auth.finished);assert.equal(await store.read(),null);}finally{auth.cancel();}
  }
});
test('refresh deduplicates, keeps Bearer token in memory, revocation fails closed without exposing body',async()=>{
  const store=memoryStore(),org=randomUUID();await store.write(org,{client,refreshToken:randomUUID(),scope:DRIVE_READONLY_SCOPE,needsReconnect:false});
  let calls=0;const fake:typeof fetch=async(_url,init)=>{assert.equal(new URLSearchParams(String(init?.body)).get('grant_type'),'refresh_token');calls++;return tokenResponse();};
  assert.deepEqual(await Promise.all([driveAccessToken(org,store,fake),driveAccessToken(org,store,fake)]),['synthetic-access','synthetic-access']);assert.equal(calls,1);
  const org2=randomUUID();await store.write(org2,{client,refreshToken:randomUUID(),scope:DRIVE_READONLY_SCOPE,needsReconnect:false});
  await assert.rejects(()=>driveAccessToken(org2,store,async()=>new Response('private-vendor-response',{status:400})),error=>error instanceof Error&&!error.message.includes('private-vendor'));
  assert.equal((await driveConnectionStatus(org2,store)).needsReconnect,true);
  await assert.rejects(()=>driveAccessToken(org2,store,fake));assert.equal(calls,1);
});
test('authorization timeout closes listener without saving credentials',async()=>{
  const store=memoryStore();const auth=await beginDriveAuthorization(client,randomUUID(),store,async()=>{throw new Error('not called');},20);
  await assert.rejects(auth.finished,/超时/);assert.equal(await store.read(),null);await assert.rejects(()=>fetch(callback(auth.url)));
});
test('Windows DPAPI stores only encrypted synthetic credentials and round-trips for current user',{skip:process.platform!=='win32'},async()=>{
  const org='synthetic-dpapi-'+randomUUID(),value={client,refreshToken:'synthetic-token-'+randomUUID(),scope:DRIVE_READONLY_SCOPE,needsReconnect:false};
  const path=join(process.env.LOCALAPPDATA!,'Aeconn','GoogleDrive',createHash('sha256').update(org).digest('hex')+'.dpapi');
  try{await driveCredentialStore.write(org,value);const encrypted=await readFile(path,'utf8');assert(!encrypted.includes(value.refreshToken));assert(!encrypted.includes(client.clientSecret));assert.deepEqual(await driveCredentialStore.read(org),value);}
  finally{await unlink(path).catch(()=>undefined);}
});
test('setup validates the intended Google account before persisting a grant',async()=>{
  for(const email of ['expected@example.invalid','wrong@example.invalid']){
    const store=memoryStore();let identityReads=0;
    const fake:typeof fetch=async(url,init)=>{
      if(String(url).includes('/drive/v3/about?')){identityReads++;assert.equal(new Headers(init?.headers).get('authorization'),'Bearer synthetic-access');assert.equal(init?.redirect,'error');return new Response(JSON.stringify({user:{emailAddress:email}}));}
      return tokenResponse();
    };
    const auth=await beginDriveAuthorization(client,randomUUID(),store,fake,5000,'expected@example.invalid');
    try{await fetch(callback(auth.url));if(email.startsWith('expected')){await auth.finished;assert.equal((await store.read())?.account,email);}else{await assert.rejects(auth.finished,/账号.*不一致/);assert.equal(await store.read(),null);}assert.equal(identityReads,1);}
    finally{auth.cancel();}
  }
});
test('runtime rejects a mismatched or unidentified account before refreshing or reusing credentials',async()=>{
  const store=memoryStore(),org=randomUUID(),target='company@example.invalid';let calls=0;
  const fake:typeof fetch=async()=>{calls++;return tokenResponse();};
  for(const account of ['previous@example.invalid',undefined]){
    await store.write(org,{client,refreshToken:'synthetic-refresh',scope:DRIVE_READONLY_SCOPE,needsReconnect:false,...(account?{account}:{})});
    await assert.rejects(()=>driveAccessToken(org,store,fake,target),/账号/);
    const status=await driveConnectionStatus(org,store,target);assert.equal(status.connected,false);assert.equal(status.needsReconnect,true);
  }
  assert.equal(calls,0);
  await store.write(org,{client,refreshToken:'synthetic-refresh',scope:DRIVE_READONLY_SCOPE,needsReconnect:false,account:target});
  assert.equal(await driveAccessToken(org,store,fake,target),'synthetic-access');assert.equal(calls,1);
  await store.write(org,{client,refreshToken:'synthetic-refresh',scope:DRIVE_READONLY_SCOPE,needsReconnect:false,account:'previous@example.invalid'});
  await assert.rejects(()=>driveAccessToken(org,store,fake,target),/账号/);assert.equal(calls,1,'cached access token cannot bypass account fencing');
});
test('production setup requires project account policy and cannot override it with a CLI account',async t=>{
  const previous=process.env.GOOGLE_DRIVE_EXPECTED_ACCOUNT;
  t.after(()=>{if(previous===undefined)delete process.env.GOOGLE_DRIVE_EXPECTED_ACCOUNT;else process.env.GOOGLE_DRIVE_EXPECTED_ACCOUNT=previous;});
  const fake:typeof fetch=async()=>{throw new Error('must not call Google');};
  delete process.env.GOOGLE_DRIVE_EXPECTED_ACCOUNT;
  await assert.rejects(()=>beginDriveAuthorization(client,randomUUID(),undefined,fake,100,'company@example.invalid'),/配置项目指定/);
  process.env.GOOGLE_DRIVE_EXPECTED_ACCOUNT='company@example.invalid';
  await assert.rejects(()=>beginDriveAuthorization(client,randomUUID(),undefined,fake,100,'previous@example.invalid'),/账号.*不一致/);
});
