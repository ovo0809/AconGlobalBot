import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DriveDocument } from '../../lib/google-drive-types';

const createdAt='2026-11-10T20:00:00.000Z';
const reviewer={id:'reviewer-drive',name:'Charles',email:'reviewer-drive@example.invalid',role:'reviewer' as const,orgId:'org-drive',emailVerified:true};
const caseRecord={id:'case-drive',clientId:'client-drive',ownerAgentId:'advisor-drive',status:'pending_review',entry:'ltc' as const,createdAt,updatedAt:createdAt,assignedReviewerId:reviewer.id,reportVersion:1,clientName:'Drive 合成客户',caseNumber:1};
function bootstrap(){return{csrf:'drive-csrf',mode:'advisor',user:reviewer,clients:[],cases:[caseRecord],deletedCases:[],activeCase:caseRecord,messages:[],facts:[],reports:[],notifications:[],reviews:[],settings:{companyEmail:'company@example.invalid',companyVerified:true,unreviewedSendPolicy:'pending',mailMode:'dry_run'},capabilities:{analysis:'mock',interview:'mock',voice:'mock',voiceConfigured:false,mail:'dry-run'},demo:true,publicAccess:false,sharedDemo:false};}
const screenshotDirectory=join(process.cwd(),'tmp','validation','google-drive');
test.beforeAll(()=>mkdirSync(screenshotDirectory,{recursive:true}));

test('reviewer sees an honest disabled Drive state and the catalog is not read automatically',async({page})=>{
  let catalogReads=0,connectionReads=0;
  await page.route('**/api/bootstrap*',route=>route.fulfill({json:bootstrap()}));
  await page.route('**/api/material-imports*',route=>route.fulfill({json:{available:true,items:[]}}));
  await page.route('**/api/materials*',route=>route.fulfill({json:{items:[],provider:'mock',configured:true}}));
  await page.route('**/api/google-drive*',route=>{
    const url=new URL(route.request().url());
    if(url.searchParams.get('catalog')==='1'){catalogReads+=1;return route.fulfill({status:503,json:{error:'Google Drive 接入尚未启用，请先完成本机只读授权。'}});}
    connectionReads+=1;return route.fulfill({json:{connection:{configured:false,connected:false,needsReconnect:false},items:[]}});
  });
  await page.goto('/');await page.getByRole('button',{name:'资料库',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Google Drive 参考资料',exact:true})).toBeVisible();
  await expect(page.getByText('等待本机只读配置',{exact:true})).toBeVisible();
  await expect(page.getByText(/尚未配置 Demo 的 Google Drive 只读授权/)).toBeVisible();
  await expect(page.getByRole('button',{name:'读取 Drive 目录',exact:true})).toBeDisabled();
  expect(connectionReads).toBeGreaterThan(0);expect(connectionReads).toBeLessThanOrEqual(2);expect(catalogReads).toBe(0);
});

test('real isolated API hides Drive library and endpoint from an advisor',async({page})=>{
  await page.goto('/');await page.getByLabel('工作邮箱').fill('advisor1@aeconn.example');await page.getByLabel('密码').fill('AeconnDemo!2026');await page.getByRole('button',{name:'登录工作台'}).click();
  await expect(page.getByRole('button',{name:'退出'})).toBeVisible();
  await expect(page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'资料库'})).toHaveCount(0);
  const result=await page.evaluate(async()=>{const response=await fetch('/api/google-drive',{cache:'no-store'});return{status:response.status,body:await response.json()};});
  expect(result.status).toBe(403);expect(result.body.error).toContain('仅复核账号');
});

for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
  test(`synthetic Drive review, search and deletion flow works at ${viewport.width}px`,async({page})=>{
    const file={id:'drive-file-docs',name:'公司长期护理指南',mimeType:'application/vnd.google-apps.document',version:'7',modifiedTime:createdAt,size:'321',webViewLink:'https://drive.google.com/open?id=drive-file-docs',trashed:false,canDownload:true};
    const events=[{at:createdAt,actorId:reviewer.id,action:'imported',note:'合成 UI 路由导入；未访问 Google。'}];
    let driveDocument:DriveDocument={id:'drive-doc-ui',caseId:caseRecord.id,title:file.name,file,state:'needs_review',version:1,originalText:'长期护理应先了解客户希望由谁照顾、在哪里照顾，以及家庭支持安排。',reviewedText:'长期护理应先了解客户希望由谁照顾、在哪里照顾，以及家庭支持安排。',sourceNote:'',scope:'case',events:[...events],checkedAt:createdAt};
    let catalogReads=0,connectionReads=0,searchReads=0,deleted=false;
    await page.route('**/api/bootstrap*',route=>route.fulfill({json:bootstrap()}));
    await page.route('**/api/material-imports*',route=>route.fulfill({json:{available:true,items:[]}}));
    await page.route('**/api/materials*',route=>route.fulfill({json:{items:[],provider:'mock',configured:true}}));
    await page.route('**/api/google-drive*',route=>{
      const request=route.request(),url=new URL(request.url());
      if(request.method()==='GET'&&url.searchParams.get('catalog')==='1'){
        catalogReads+=1;return route.fulfill({json:{files:[file],nextPageToken:null,incompleteSearch:false}});
      }
      if(request.method()==='GET'&&url.searchParams.has('search')){
        searchReads+=1;expect(url.searchParams.get('caseId')).toBe(caseRecord.id);expect(url.searchParams.get('search')).toBe('客户希望在家里由谁照顾？');
        return route.fulfill({json:{revision:'b'.repeat(64),status:'ready',notices:['合成 UI 路由检索；未调用真实 Google 或 AI。'],sources:[{id:'K_drive_ui',title:file.name,path:`drive/${driveDocument.id}/${file.name}.txt`,url:`/api/google-drive?id=${driveDocument.id}&revision=${driveDocument.revision}`,revision:driveDocument.revision,startLine:1,endLine:2,excerpt:driveDocument.reviewedText,reviewStatus:'reference_only'}]}});
      }
      if(request.method()==='GET'&&url.searchParams.has('id'))return route.fulfill({json:driveDocument});
      if(request.method()==='GET'){
        connectionReads+=1;return route.fulfill({json:{connection:{configured:true,connected:true,needsReconnect:false},items:deleted?[]:[...(driveDocument.state!=='needs_review'||driveDocument.sourceNote?[driveDocument]:[])]}});
      }
      expect(request.headers()['x-csrf-token']).toBe('drive-csrf');const input=request.postDataJSON() as Record<string,unknown>;
      if(input.action==='import'){
        expect(input).toEqual({action:'import',caseId:caseRecord.id,fileId:file.id,sourceNote:'公司培训资料；合成浏览器测试',confirmed:true});
        driveDocument={...driveDocument,sourceNote:String(input.sourceNote)};return route.fulfill({status:201,json:driveDocument});
      }
      if(input.action==='approve'){
        expect(input).toEqual({action:'approve',id:driveDocument.id,version:1,reviewedText:'经复核：先确认客户希望由谁照顾、在哪里照顾，并核对家庭支持。',note:'合成复核备注',confirmed:true,allowAcrossCases:true});
        driveDocument={...driveDocument,state:'approved',version:2,reviewedText:String(input.reviewedText),scope:'organization',revision:'a'.repeat(64),events:[...driveDocument.events,{at:'2026-11-10T20:01:00.000Z',actorId:reviewer.id,action:'approved',note:'合成批准为组织范围。'}]};
        return route.fulfill({json:driveDocument});
      }
      if(input.action==='delete'){
        expect(input).toEqual({action:'delete',id:driveDocument.id,version:2,reviewedText:driveDocument.reviewedText,note:'',confirmed:true});
        deleted=true;driveDocument={...driveDocument,state:'deleted',version:3};return route.fulfill({json:driveDocument});
      }
      return route.fulfill({status:400,json:{error:'合成路由未处理此操作。'}});
    });

    await page.setViewportSize(viewport);await page.goto('/');await page.getByRole('button',{name:'资料库',exact:true}).click();
    await expect(page.getByText('本机已保存只读授权',{exact:true})).toBeVisible();expect(connectionReads).toBeGreaterThan(0);expect(connectionReads).toBeLessThanOrEqual(2);expect(catalogReads).toBe(0);
    await page.getByRole('button',{name:'读取 Drive 目录',exact:true}).click();await expect(page.getByRole('region',{name:'Google Drive 目录'})).toContainText(file.name);expect(catalogReads).toBe(1);
    await page.getByRole('region',{name:'Google Drive 目录'}).getByRole('button',{name:'选择',exact:true}).click();
    const importRegion=page.getByRole('region',{name:'导入 Drive 资料'});await importRegion.getByLabel('来源说明').fill('公司培训资料；合成浏览器测试');await importRegion.getByText(/我确认有权将这份资料导入 Aeconn/).click();await importRegion.getByRole('button',{name:'导入到待复核区'}).click();
    await expect(page.getByText('资料正文已导入待复核区。人工复核通过前，AI 不会参考。')).toBeVisible();await expect(page.getByRole('heading',{name:file.name,exact:true})).toBeVisible();
    await page.getByLabel('人工复核稿').fill('经复核：先确认客户希望由谁照顾、在哪里照顾，并核对家庭支持。');await page.getByLabel('复核备注').fill('合成复核备注');
    await page.getByText('已对照 Drive 原资料核对正文、来源和适用范围').click();await page.getByText('这是公司通用资料，且不含客户个人信息，可供公司内所有顾问的案例参考').click();await page.getByRole('button',{name:'复核通过并允许 AI 参考'}).click();
    await expect(page.getByText('资料已复核，之后可供 AI 按客户问题检索。')).toBeVisible();await expect(page.getByText('公司通用资料',{exact:true})).toBeVisible();await expect(page.getByText('7',{exact:true})).toBeVisible();await expect(page.getByText('a'.repeat(64),{exact:true})).toBeVisible();
    await page.getByText('查看来源与处理记录',{exact:true}).click();await expect(page.getByText(/approved · 合成批准为组织范围/)).toBeVisible();
    await page.getByText('测试问题检索（不调用 AI）',{exact:true}).click();await page.getByLabel('客户可能问的问题').fill('客户希望在家里由谁照顾？');await page.getByRole('button',{name:'查看可用参考片段'}).click();
    await expect(page.getByText('找到 1 个相关片段；这是本地检索结果，不是 AI 回答。')).toBeVisible();await expect(page.getByText('合成 UI 路由检索；未调用真实 Google 或 AI。')).toBeVisible();await page.getByText(`${file.name} · Drive 已复核资料`,{exact:true}).click();await expect(page.locator('pre').filter({hasText:driveDocument.reviewedText})).toBeVisible();expect(searchReads).toBe(1);
    await page.getByText(/确认从处理列表删除/).click();await page.getByRole('button',{name:'删除这份 Drive 资料'}).click();await expect(page.getByText('暂无 Drive 导入资料。')).toBeVisible();await expect(page.getByRole('heading',{name:file.name,exact:true})).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);await page.screenshot({path:join(screenshotDirectory,`drive-${viewport.width}.png`),fullPage:true});
  });
}
