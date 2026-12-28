import {test,expect,type Page} from '@playwright/test';
import {mkdtempSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {Bootstrap} from '../../lib/domain';

test('顾问送审 → 本地邮箱捕获 → Charles 登录后批准或退回 → 顾问收到结果',async({browser,baseURL})=>{
  test.setTimeout(110000);
  const dir=join(process.cwd(),'tmp/validation/charles-approval');
  mkdirSync(dir,{recursive:true});
  const root=mkdtempSync(join(tmpdir(),'aeconn-approval-ui-'));
  const address='charles@local-capture.demo';
  const previous={...process.env};
  const runtime=globalThis as typeof globalThis & {aeconnDb?:import('node:sqlite').DatabaseSync};
  const previousDb=runtime.aeconnDb;delete runtime.aeconnDb;
  Object.assign(process.env,{DATABASE_PATH:join(root,'ui.sqlite'),LLM_PROVIDER:'mock',VOICE_PROVIDER:'mock',RECORDING_PROVIDER:'mock',
    DEMO_PASSWORD:'AeconnDemo!2026',GOOGLE_DRIVE_ENABLED:'off',KNOWLEDGE_REMOTE:'off',MAIL_MODE:'dry_run',
    REVIEW_MAIL_MODE:'resend',REVIEW_APP_ORIGIN:'https://approval.test',MAIL_RESEND_API_KEY:'capture-only',MAIL_FROM:'from@local-capture.demo',CHARLES_REVIEW_EMAIL:address});
  const service=await import('../../lib/service');
  const {processReviewMail}=await import('../../lib/review-delivery');
  const {db}=await import('../../lib/db');
  const captures:{html:string;text:string;subject:string;attachments:{content:string}[];to:string[]}[]=[];
  let fail=false;
  const realFetch=globalThis.fetch;
  globalThis.fetch=async(input,init)=>{
    if(String(input)!=='https://api.resend.com/emails')throw Error('External requests prohibited');
    if(fail)return new Response('{}',{status:422});
    captures.push(JSON.parse(String(init?.body)));
    return Response.json({id:'captured-'+captures.length});
  };
  const advisor=await browser.newPage({viewport:{width:1460,height:1100}});
  const charles=await browser.newPage({viewport:{width:1210,height:1050}});
  const boot=(p:Page):Promise<Bootstrap>=>p.evaluate(()=>fetch('/api/bootstrap').then(r=>r.json()));
  const action=(p:Page,body:Record<string,unknown>)=>p.evaluate(async body=>{
    const {csrf}=await fetch('/api/bootstrap').then(r=>r.json());
    const r=await fetch('/api/action',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify(body)});
    if(!r.ok)throw Error((await r.json()).error);return r.json();
  },body);
  async function login(p:Page,account:string){
    await p.getByLabel('工作邮箱').fill(account+'@aeconn.example');await p.getByLabel('密码').fill('AeconnDemo!2026');
    await p.getByRole('button',{name:'登录工作台'}).click();
    await expect(p.getByLabel('工作邮箱')).toHaveCount(0);
  }
  try{
    expect(db().prepare('pragma database_list').get()?.file).toBe(process.env.DATABASE_PATH);
    for(const p of [advisor,charles]){
      // Run the real handlers with two independent session cookies and an isolated database.
      await p.route('**/api/**',async route=>{
        const req=route.request(),url=new URL(req.url());
        const request=new Request(url,{method:req.method(),headers:await req.allHeaders(),body:req.postData()??undefined});
        let res:Response;
        try{
          if(url.pathname==='/api/bootstrap')res=service.bootstrap(request);
          else if(url.pathname==='/api/action')res=await service.action(request);
          else if(url.pathname==='/api/report')res=service.reportDownload(request);
          else return route.abort();
        }catch(error){res=service.errorResponse(error)}
        await route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:Buffer.from(await res.arrayBuffer())});
      });
    }
    await charles.route('https://approval.test/**',route=>route.fulfill({status:302,headers:{Location:baseURL+'/' +new URL(route.request().url()).search}}));
    await advisor.goto('/');await login(advisor,'admin');
    await action(advisor,{action:'updateSettings',companyEmail:address,companyVerified:true,unreviewedSendPolicy:'pending'});
    await action(advisor,{action:'logout'});await advisor.reload();await login(advisor,'advisor1');
    const {caseId}=await action(advisor,{action:'createClient',name:'审批演练（合成）',birthday:'1972-05-16',gender:'女性',phone:'+1 555 010 2233',email:'example@example.invalid',maritalStatus:'已婚',state:'CA',language:'中文'});
    await action(advisor,{action:'updateFact',caseId,key:'care',value:'我希望居家照护',factStatus:'confirmed',reason:'合成访谈核对'});
    const open=async()=>{await advisor.reload();await advisor.getByRole('button',{name:/内部报告 v/}).click()};
    await open();
    for(const version of [1,2]){
      const send=advisor.getByRole('button',{name:'发给 Charles 审批'});
      await expect(send).toBeEnabled();
      await send.dblclick();
      await expect(advisor.getByText('已交给 Charles，等待批准')).toBeVisible();
      expect((await boot(advisor)).notifications.filter(n=>n.reportVersion===version&&n.type==='review_request')).toHaveLength(1);
      fail=version===2;
      await processReviewMail();
      if(fail){
        await open();await expect(advisor.getByText('站内已提交，邮件未发出')).toBeVisible();
        await advisor.screenshot({path:join(dir,'delivery-failure.png')});
        fail=false;await advisor.getByRole('button',{name:'补发邮件'}).click();
        await expect(advisor.getByText('审批邮件正在排队')).toBeVisible();await processReviewMail();
      }
      expect(captures).toHaveLength(version);
      const mail=captures.at(-1)!;
      expect(mail.subject).toBe('有一份报告等您批准');expect(mail.to).toEqual([address]);
      await charles.goto('about:blank');
      await charles.setContent(mail.html);
      await charles.getByRole('link',{name:'查看并审批'}).click();
      if(version===1)await login(charles,'charles');
      const approve=charles.getByRole('button',{name:'批准这份报告'});
      await expect(approve).toBeVisible();await expect(charles.getByText('内部使用 · v'+version)).toBeVisible();
      const pdf=await charles.getByRole('link',{name:'预览 PDF'}).getAttribute('href');
      const bytes=await charles.evaluate(async url=>Array.from(new Uint8Array(await (await fetch(url!)).arrayBuffer())),pdf);
      expect(Buffer.from(bytes).equals(Buffer.from(mail.attachments[0].content,'base64'))).toBe(true);
      await charles.screenshot({path:join(dir,'charles-v'+version+'.png')});
      if(version===1){
        await approve.click();await expect(charles.getByText('Charles 已批准 · v1')).toBeVisible();
        await open();await expect(advisor.getByText('我已核对这份报告，同意批准')).toBeVisible();
        await action(advisor,{action:'updateFact',caseId,key:'care',value:'希望家人协助，白天居家照护',factStatus:'confirmed',reason:'客户补充'});
        await charles.reload();await expect(charles.getByText(/旧版仅供查看/)).toBeVisible();await expect(approve).toHaveCount(0);
        await expect(charles.getByText('内部使用 · v1')).toBeVisible();await open();
      }else{
        await charles.setViewportSize({width:390,height:844});
        await charles.getByRole('button',{name:'退回补充'}).click();
        await charles.getByLabel('哪一项需要补充？').fill('请补充夜间照护安排。');
        await charles.screenshot({path:join(dir,'charles-return.png')});
        await charles.getByRole('button',{name:'确认退回'}).click();
        await expect(charles.getByText('Charles 已退回补充 · v2')).toBeVisible();
        await charles.getByRole('button',{name:'返回工作台'}).click();
        await expect(charles.getByRole('heading',{name:/等我批准/})).toBeVisible();
        await open();await expect(advisor.getByText('请补充夜间照护安排。')).toBeVisible();
        await advisor.screenshot({path:join(dir,'advisor-result.png')});
      }
    }
    expect(db().prepare('SELECT COUNT(*) n FROM ai_usage_calls').get()?.n).toBe(0);
  }finally{
    globalThis.fetch=realFetch;process.env=previous;
    db().close();runtime.aeconnDb=previousDb;
    await advisor.close();await charles.close();
  }
});
