import { expect, test, type Page } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bootstrap } from '../../lib/domain';
import { anningAnswers, anningGuide } from '../fixtures/anning';

// The approved variant uses a dedicated service/database, not mocked chat or report responses.
// Only Google metadata and document bytes are fixtures. No access to a real account.
async function syntheticDrive(page:Page,withdrawBeforeInterview:boolean) {
  Object.assign(process.env,{
    DATABASE_PATH:join(mkdtempSync(join(tmpdir(),'aeconn-ltc-')),'local.sqlite'),
    LLM_PROVIDER:'mock',VOICE_PROVIDER:'mock',RECORDING_PROVIDER:'mock',MAIL_MODE:'dry_run',
    KNOWLEDGE_REMOTE:'off',KNOWLEDGE_LOCAL_DIR:'./tests/fixtures/knowledge',GOOGLE_DRIVE_ENABLED:'off',
    DEMO_PASSWORD:'AeconnDemo!2026',
  });
  const service=await import('../../lib/service');
  const {db}=await import('../../lib/db');
  const {importDriveDocument,editDriveDocument}=await import('../../lib/google-drive-library');
  const {loadCaseKnowledge}=await import('../../lib/material-knowledge');
  const reviewer={id:'charles',name:'Charles',email:'charles@aeconn.example',role:'reviewer' as const,orgId:'org-demo',emailVerified:false};
  const file={id:'qa-only-anning',name:'QA-private-guide',mimeType:'text/plain',version:'1',modifiedTime:'2026-12-01T00:00:00Z',size:String(Buffer.byteLength(anningGuide)),trashed:false,webViewLink:null,canDownload:true};
  const drive={accessToken:'test-only',client:{async getFile(){return file},async readText(){return {text:anningGuide,version:'1'}}}};
  const read=(caseId:string,query:string)=>loadCaseKnowledge(caseId,query,{drive});
  db().prepare("UPDATE cases SET reviewer_id='charles' WHERE id='case-2'").run();
  const doc=await importDriveDocument(reviewer,'case-2',file.id,'仅供合成测试',drive);
  const matched=async()=> (await read('case-1','居家照护费用 询价')).sources.filter(s=>s.path.startsWith('drive/')).length;
  expect(await matched()).toBe(0);
  const approved=editDriveDocument(reviewer,{action:'approve',id:doc.id,version:doc.version,confirmed:true,allowAcrossCases:true});
  expect(await matched()).toBe(1);
  const withdraw=()=>editDriveDocument(reviewer,{action:'withdraw',id:doc.id,version:approved.version,confirmed:true});
  if(withdrawBeforeInterview)withdraw();
  await page.route(/\/api\/(bootstrap|action|report)(\?|$)/,async route=>{
    const request=route.request(),url=new URL(request.url());
    const req=new Request(url,{method:request.method(),headers:await request.allHeaders(),body:request.postData()});
    let res:Response;
    try{
      if(url.pathname==='/api/action'){
        res=await service.action(req,read);
        if(request.postDataJSON().action==='end')await service.processReportJobs(read);
      }else res=url.pathname==='/api/bootstrap'?service.bootstrap(req):service.reportDownload(req);
    }catch(error){res=service.errorResponse(error)}
    await route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:Buffer.from(await res.arrayBuffer())});
  });
  return async()=>{
    if(!withdrawBeforeInterview)withdraw();
    expect(await matched()).toBe(0);
    expect(db().prepare('SELECT count(*) AS n FROM ai_usage_calls').get()?.n).toBe(0);
    return withdrawBeforeInterview?undefined:approved.revision!;
  };
}

for(const scenario of ['baseline','approved','withdrawn'])test('安宁六轮长期护理 '+scenario,async({page},info)=>{
  const approved=scenario==='approved';
  const finish=scenario==='baseline'?null:await syntheticDrive(page,!approved);
  const output=(name:string)=>info.outputPath(scenario+'-'+name);
  await page.setViewportSize({width:1440,height:1024});
  await page.goto('/');
  await page.getByLabel('工作邮箱').fill('advisor1@aeconn.example');
  await page.getByLabel('密码').fill('AeconnDemo!2026');
  await page.getByRole('button',{name:'登录工作台'}).click();
  await expect(page.getByRole('button',{name:'新建客户'})).toBeVisible();
  const name='安宁 · 长期护理试访（合成）';
  const caseId=await page.evaluate(async name=>{
    const {csrf}=await fetch('/api/bootstrap').then(r=>r.json());
    const response=await fetch('/api/action',{method:'POST',headers:{'x-csrf-token':csrf,'content-type':'application/json'},
      body:JSON.stringify({action:'createClient',name,birthday:'1972-05-16',gender:'女性',phone:'+1 555 010 2233',
        email:'anning@example.invalid',maritalStatus:'已婚',state:'CA',language:'中文'})});
    return (await response.json()).caseId as string;
  },name);
  await page.reload();
  await expect(page.getByRole('heading',{name})).toBeVisible();
  await page.getByRole('button',{name:'开始客户访谈'}).click();
  await page.getByRole('button',{name:/长期护理/}).click();
  const replies=page.locator('.chat-stream .bubble-row.assistant p');
  await expect(replies).toHaveCount(1);
  const bootstrap=async():Promise<Bootstrap>=>page.evaluate(()=>fetch('/api/bootstrap').then(r=>r.json()));
  for(const [index,answer] of anningAnswers.entries()){
    await page.getByLabel('文字回答').fill(answer);
    await page.getByRole('button',{name:'发送',exact:true}).click();
    await expect(replies).toHaveCount(index+2);
    console.log('R'+(index+1),await replies.last().innerText());
  }
  const customer=await bootstrap();
  expect(JSON.stringify(customer)).not.toMatch(/qa-only-anning|QA-private-guide|drive\/|合成测试材料|最低服务时长、夜班和周末加费/);
  await page.setViewportSize({width:620,height:3200});
  await page.locator('.chat-stream').screenshot({path:output('conversation.png')});
  for(const n of [3,6]){
    const user=await page.locator('.chat-stream .bubble-row.user').nth(n-1).boundingBox();
    const reply=await page.locator('.chat-stream .bubble-row.assistant').nth(n).boundingBox();
    if(!user||!reply)throw new Error('缺少客户或助手气泡');
    await page.screenshot({path:output('r'+n+'.png'),clip:{x:0,y:user.y-4,width:620,height:reply.y+reply.height-user.y+8}});
  }
  await page.setViewportSize({width:1440,height:1024});
  await page.getByRole('button',{name:'结束对话'}).click();
  await expect(page.getByRole('heading',{name})).toBeVisible({timeout:30000});
  const reportTab=page.getByRole('button',{name:/内部报告 v1/});
  await expect(reportTab).toBeVisible({timeout:30000});
  await reportTab.click();
  const data=await bootstrap();
  expect(data.notifications).toHaveLength(0);
  expect(data.activeCase?.id).toBe(caseId);
  const report=data.reports[0];
  const bytes=await page.evaluate(async url=>Array.from(new Uint8Array(await (await fetch(url)).arrayBuffer())),report.pdfUrl);
  expect(Buffer.from(bytes.slice(0,5)).toString()).toBe('%PDF-');
  await writeFile(output('report.pdf'),Buffer.from(bytes));
  await page.locator('.report-sections details').nth(4).locator('summary').click();
  await page.locator('.report-sections details').nth(4).screenshot({path:output('sources.png')});
  await page.locator('.report-view').screenshot({path:output('report.png')});
  const revision=await finish?.();
  expect(data.messages.filter(m=>m.role==='user').map(m=>m.text)).toEqual(anningAnswers);
  await writeFile(output('results.json'),JSON.stringify({messages:data.messages,facts:data.facts,report:report.fullText,revision,provider:report.provider},null,2));
  const assistant=data.messages.filter(m=>m.role==='assistant');
  expect(assistant[3].text).toMatch(/^居家照护.*护理机构/);
  expect(assistant[6].text).toMatch(/四个小时.*整夜/);
  expect(assistant[6].text).not.toBe(assistant[5].text);
  for(const n of [3,6]){
    expect(assistant[n].knowledgeRefs).toHaveLength(approved?1:0);
    expect(assistant[n].text.includes('周末')).toBe(approved);
  }
  expect(data.facts).toHaveLength(17);
  expect(data.facts.every(f=>f.sourceMessageIds.length&&f.sourceMessageIds.every(id=>data.messages.some(m=>m.id===id&&m.role==='user'&&m.final)))).toBe(true);
  for(const item of ['四个小时','女儿辞职','3800美元','10万美元','一部分工资','没决定要不要买保险','不包括房子','没专门存过护理费'])expect(report.fullText).toContain(item);
  expect(report.fullText).not.toMatch(/访谈中未完整回应|您说明的现有伤残保障我记下了/);
  expect(JSON.stringify(data)).not.toMatch(/qa-only-anning|QA-private-guide|合成测试材料/);
  expect(report.fullText.includes('通用询价框架')).toBe(!approved);
  expect(report.fullText).not.toMatch(/QA-private-guide|qa-only-anning|合成测试材料/);
  expect(report.fullText.includes('Google Drive')).toBe(approved);
  if(revision){
    expect(report.fullText).not.toContain(revision.slice(0,8));
    expect(report.citedDrive?.map(item=>item.revision)).toContain(revision);
  }
});
