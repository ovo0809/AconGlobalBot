import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

test.use({permissions:['microphone'],launchOptions:{args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']}});

test('会谈录音：假麦克风、暂停刷新、核对来源、后台报告和 PDF', async ({page}) => {
  const requests:string[]=[];
  page.on('websocket', socket=>requests.push(socket.url()));
  await page.addInitScript(()=>{
    const state={starts:0,stops:0,plays:0};Object.defineProperty(window,'__recordingMedia',{value:state});
    const play=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=function(){state.plays++;return play.call(this);};
    const original=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia=async constraints=>{
      state.starts++;const stream=await original(constraints);
      for(const track of stream.getTracks()){const stop=track.stop.bind(track);track.stop=()=>{state.stops++;stop();};}
      return stream;
    };
  });
  await page.goto('/');
  await page.getByLabel('工作邮箱').fill('advisor1@aeconn.example');
  await page.getByLabel('密码').fill('AeconnDemo!2026');
  await page.getByRole('button',{name:'登录工作台'}).click();
  await expect(page.getByRole('button',{name:'退出'})).toBeVisible();
  const clientName='会谈录音合成验收-'+test.info().repeatEachIndex;
  const caseId=await page.evaluate(async name=>{
    const {csrf}=await fetch('/api/bootstrap').then(r=>r.json());
    const response=await fetch('/api/action',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify({action:'createClient',name,birthday:'1985-01-01',gender:'女性',phone:'+12025550199',email:'recording-e2e@example.invalid',maritalStatus:'已婚',state:'CA',language:'普通话'})});
    if(!response.ok)throw new Error(await response.text());
    return (await response.json()).caseId as string;
  },clientName);
  await page.reload();
  await page.locator('.case-item').filter({hasText:clientName}).click();
  await page.getByRole('button',{name:'录音转写＋会后报告',exact:true}).click();
  await expect(page.getByRole('button',{name:'开始录音',exact:true})).toBeDisabled();
  await page.getByLabel('客户已知情并同意本次录音与转写').check();
  await page.getByRole('button',{name:'开始录音',exact:true}).click();
  await expect(page.getByRole('button',{name:'暂停并保存'})).toBeVisible();
  await expect(page.locator('.recording-meter')).toContainText('00:02');
  // Other case tabs must not unmount the ongoing recorder.
  await page.getByRole('button',{name:'画像与来源',exact:true}).click();
  await page.getByRole('button',{name:'会谈录音',exact:true}).click();
  await page.getByRole('button',{name:'暂停并保存'}).click();
  await expect(page.locator('.recording-meter')).toContainText('已保存 1 段');
  expect(await page.evaluate(()=>(window as unknown as {__recordingMedia:{starts:number;stops:number}}).__recordingMedia)).toMatchObject({starts:1,stops:1});
  await page.reload();
  await expect(page.locator('.recording-meter')).toContainText('已保存 1 段');
  const poll=page.waitForResponse(response=>response.url().includes('progress=1')&&response.url().includes(caseId));
  await page.getByRole('button',{name:'结束并开始转写'}).click();
  expect((await poll).status()).toBe(200);
  await expect(page.getByRole('heading',{name:'核对转写和说话人'})).toBeVisible();
  expect(await page.evaluate(()=>(window as unknown as {__recordingMedia:{starts:number}}).__recordingMedia.starts)).toBe(0);
  expect(requests.filter(url=>/\/voice\?/.test(url))).toEqual([]);
  // A slow audio download must not start playback after the advisor leaves this case.
  let releaseAudio!:()=>void;
  const audioGate=new Promise<void>(resolve=>{releaseAudio=resolve;});
  await page.route('**/api/recording?*audioIndex=0',async route=>{
    const response=await route.fetch();await audioGate;await route.fulfill({response}).catch(()=>undefined);
  });
  const downloading=page.waitForRequest(request=>request.url().includes('audioIndex=0'));
  await page.getByRole('button',{name:'播放此段'}).first().click();await downloading;
  await page.getByRole('button',{name:'设置',exact:true}).click();
  await expect(page.getByRole('heading',{name:'账户设置'})).toBeVisible();
  releaseAudio();
  await page.getByRole('button',{name:'客户',exact:true}).click();
  await page.locator('.case-item').filter({hasText:clientName}).click();
  await expect(page.getByRole('heading',{name:'核对转写和说话人'})).toBeVisible();
  expect(await page.evaluate(()=>(window as unknown as {__recordingMedia:{plays:number}}).__recordingMedia.plays)).toBe(0);
  await expect(page.getByLabel('说话人').first()).toHaveValue('unclear');
  await expect(page.getByRole('button',{name:'确认客户原话并生成报告'})).toBeDisabled();
  await page.getByLabel('说话人').first().selectOption('customer');
  await page.getByLabel('核对后的文字').first().fill('我计划明年开始准备家庭保障。');
  await page.setViewportSize({width:390,height:844});
  await expect(page.getByLabel('核对后的文字').first()).toHaveValue('我计划明年开始准备家庭保障。');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.getByLabel('我已核对说话人和文字；只有客户亲自陈述的内容被标为“客户”').check();
  mkdirSync(join(process.cwd(),'tmp','recording-validation'),{recursive:true});
  await page.screenshot({path:join(process.cwd(),'tmp','recording-validation','review-mobile.png'),fullPage:true});
  await page.getByRole('button',{name:'确认客户原话并生成报告'}).click();
  await expect(page.getByText('客户原话已保存，报告正在后台处理',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:/内部报告 v1/})).toBeVisible({timeout:30_000});
  const saved=await page.evaluate(async id=>{
    const response=await fetch(`/api/bootstrap?caseId=${id}`).then(r=>r.json());
    const recording=await fetch(`/api/recording?caseId=${id}`).then(r=>r.json());
    const audio=await fetch(`/api/recording?caseId=${id}&audioIndex=0`);
    return {message:response.messages[0],facts:response.facts,job:response.reportJob,recording,audioStatus:audio.status,notifications:response.notifications};
  },caseId);
  expect(saved.message).toMatchObject({sourceKind:'advisor_reviewed_recording',source:'customer',text:'我计划明年开始准备家庭保障。'});
  expect(saved.facts).toEqual([]); // Mock transcribes a fixture; it must not invent extracted client facts.
  expect(saved.job.status).toBe('ready');
  expect(saved.recording.session.state).toBe('confirmed');
  expect(saved.audioStatus).toBe(404);
  expect(saved.notifications).toHaveLength(0);
  await page.getByRole('button',{name:/内部报告 v1/}).click();
  const pdfLink=await page.getByRole('link',{name:'预览 PDF'}).getAttribute('href');
  const pdf=await page.request.get(pdfLink!);
  expect(pdf.status()).toBe(200);expect((await pdf.body()).subarray(0,4).toString()).toBe('%PDF');
});

test('疑似漏转段保留空白和待确认，回听从所在分片的正确位置开始',async({page})=>{
  await page.goto('/');
  await page.getByLabel('工作邮箱').fill('advisor1@aeconn.example');
  await page.getByLabel('密码').fill('AeconnDemo!2026');
  await page.getByRole('button',{name:'登录工作台'}).click();
  await expect(page.getByRole('button',{name:'退出'})).toBeVisible();
  const caseId=await page.evaluate(async()=>{
    const {csrf}=await fetch('/api/bootstrap').then(r=>r.json());
    const response=await fetch('/api/action',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify({action:'createClient',name:'录音缺口合成验收',birthday:'1985-01-01',gender:'女性',phone:'+12025550197',email:'recording-gap@example.invalid',maritalStatus:'已婚',state:'CA',language:'普通话'})});
    return (await response.json()).caseId as string;
  });
  const {encodeRecordingWav}=await import('../../lib/recording-audio');
  const wav=encodeRecordingWav(new Int16Array(8*16000).fill(2000));
  await page.route('**/api/recording?*',async route=>{
    const params=new URL(route.request().url()).searchParams;
    if(params.get('caseId')!==caseId)return route.continue();
    if(params.has('audioIndex')){
      expect(params.get('audioIndex')).toBe('1');
      return route.fulfill({contentType:'audio/wav',body:Buffer.from(wav)});
    }
    return route.fulfill({json:{
      provider:'mock',configured:true,
      session:{id:'gap-test',caseId,state:'review',provider:'mock',durationSeconds:67,chunkCount:2,transcribedChunks:2},
      chunks:[{index:0,offsetSeconds:0,durationSeconds:59},{index:1,offsetSeconds:59,durationSeconds:8}],
      segments:[{id:'missing',chunkIndex:1,startSeconds:62,endSeconds:65,originalText:'',text:'',speaker:'unclear'}]
    }});
  });
  await page.reload();
  await page.locator('.case-item').filter({hasText:'录音缺口合成验收'}).click();
  await page.getByRole('button',{name:'录音转写＋会后报告',exact:true}).click();
  await expect(page.getByText(/这段有声音，未转出文字/)).toBeVisible();
  await expect(page.getByLabel('核对后的文字')).toHaveValue('');
  await expect(page.getByRole('combobox',{name:'说话人'})).toHaveValue('unclear');
  await expect(page.getByRole('button',{name:'确认客户原话并生成报告'})).toBeDisabled();
  await page.evaluate(()=>{
    const original=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=function(){
      this.addEventListener('playing',()=>document.body.dataset.started=String(this.currentTime),{once:true});
      this.addEventListener('pause',()=>document.body.dataset.ended=String(this.currentTime),{once:true});
      return original.call(this);
    };
  });
  await page.getByRole('button',{name:'播放此段'}).click();
  await expect.poll(()=>page.evaluate(()=>Number(document.body.dataset.started))).toBeGreaterThanOrEqual(2.74);
  expect(await page.evaluate(()=>Number(document.body.dataset.started))).toBeLessThan(3.25);
  await expect.poll(()=>page.evaluate(()=>Number(document.body.dataset.ended))).toBeGreaterThanOrEqual(6.24);
  expect(await page.evaluate(()=>Number(document.body.dataset.ended))).toBeLessThan(7.5);
  await page.setViewportSize({width:390,height:844});
  await expect(page.getByText(/这段有声音，未转出文字/)).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const card=page.locator('.recording-segment');
  await card.evaluate(node=>node.scrollIntoView({block:'center',behavior:'instant'}));
  await expect(page.getByText(/这段有声音，未转出文字/)).toBeInViewport();
  await card.screenshot({path:join(process.cwd(),'tmp','recording-validation','gap-mobile.png')});
});

test('中英保险复核使用同批音频对比，声音提示不自动确认，金额更正可见',async({page})=>{
  const {readFileSync,existsSync}=await import('node:fs');
  const fixture=JSON.parse(readFileSync('tests/fixtures/insurance-review.json','utf8')) as {id:string;replay:string}[];
  const {encodeRecordingWav,validateRecordingWav}=await import('../../lib/recording-audio');
  const selected=['01','02','04','09','13'];
  const source=(id:string)=>join('tmp','insurance-bench','wav',id+'.wav');
  // Portable CI uses tones. The local evidence run explicitly requires the synthetic recordings.
  const actual=process.env.AECONN_SPEECH_FIXTURE==='wav';
  const audio=selected.map((id,index)=>{
    if(actual){expect(existsSync(source(id))).toBe(true);return readFileSync(source(id));}
    return Buffer.from(encodeRecordingWav(Int16Array.from({length:16000},(_,i)=>Math.round(6000*Math.sin(2*Math.PI*(index===0?125:200)*i/16000)))));
  });
  const chunks=audio.map((wav,index)=>({index,durationSeconds:validateRecordingWav(wav).durationSeconds,offsetSeconds:0,audioAvailable:true,status:'transcribed'}));
  let durationSeconds=0;
  const segments=selected.map((id,index)=>{
    const text=fixture.find(item=>item.id===id)!.replay;
    const startSeconds=durationSeconds;
    chunks[index].offsetSeconds=startSeconds;
    durationSeconds+=chunks[index].durationSeconds;
    return {id,chunkIndex:index,startSeconds,endSeconds:durationSeconds,originalText:text,text,speaker:'unclear'};
  });
  await page.goto('/');
  await page.getByLabel('工作邮箱').fill('advisor1@aeconn.example');
  await page.getByLabel('密码').fill('AeconnDemo!2026');
  await page.getByRole('button',{name:'登录工作台'}).click();
  await expect(page.getByRole('button',{name:'退出'})).toBeVisible();
  const caseId=await page.evaluate(async()=>{
    const {csrf}=await fetch('/api/bootstrap').then(r=>r.json());
    const response=await fetch('/api/action',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify({action:'createClient',name:'保险术语合成验收',birthday:'1985-01-01',gender:'女性',phone:'+12025550196',email:'insurance-review@example.invalid',maritalStatus:'已婚',state:'CA',language:'普通话'})});
    return (await response.json()).caseId as string;
  });
  await page.route('**/api/recording?*',async route=>{
    const params=new URL(route.request().url()).searchParams;
    if(params.get('caseId')!==caseId)return route.continue();
    if(params.has('audioIndex'))return route.fulfill({contentType:'audio/wav',body:audio[Number(params.get('audioIndex'))]});
    return route.fulfill({json:{provider:'mock',configured:true,session:{id:'speech',caseId,state:'review',provider:'mock',durationSeconds,chunkCount:5,transcribedChunks:5},chunks,segments}});
  });
  await page.reload();
  await page.locator('.case-item').filter({hasText:'保险术语合成验收'}).click();
  await page.getByRole('button',{name:'录音转写＋会后报告',exact:true}).click();
  const compare=page.getByRole('button',{name:'对比本页声音'});
  const cards=page.locator('.recording-segment');
  await expect(compare).toBeDisabled();
  await cards.nth(0).locator('select').selectOption('advisor');
  await cards.nth(1).locator('select').selectOption('customer');
  let wavReads=0;
  page.on('request',req=>{if(req.url().includes('audioIndex='))wavReads++;});
  await compare.click();
  const example=cards.nth(2);
  await expect(example).toContainText('声音接近客户');
  const initialReads=wavReads;
  expect(initialReads).toBeGreaterThan(0);
  await compare.click();
  await expect(example).toContainText('声音接近客户');
  expect(wavReads).toBe(initialReads);
  await expect(example.locator('select')).toHaveValue('unclear');
  await expect(example).toContainText('IUL（指数型万能寿险）');
  await expect(example).toContainText('300 USD');
  await expect(example).toContainText('每月');
  await expect(cards.nth(3)).toContainText('更正');
  await expect(cards.nth(3).locator('.speech-check')).not.toContainText('500 USD');
  await expect(cards.nth(4)).toContainText('未找到明确缴费周期');
  await expect(page.getByRole('button',{name:'确认客户原话并生成报告'})).toBeDisabled();
  await page.setViewportSize({width:1440,height:1120});
  const capture=async(index:number,filename:string)=>{
    const card=cards.nth(index);
    await card.evaluate(node=>node.scrollIntoView({block:'center',behavior:'instant'}));
    await card.screenshot({path:join('tmp','insurance-bench',filename+'.png')});
  };
  await capture(2,'review');
  await capture(3,'correction');
  if(actual){
    const rows=JSON.parse(readFileSync('tmp/insurance-bench/comparison.json','utf8')) as {id:string;after:string}[];
    const noisy=rows.find(row=>row.id==='09')!;
    await cards.nth(3).locator('textarea').fill(noisy.after);
    await cards.nth(3).locator('textarea').blur();
    await expect(cards.nth(3).locator('.speech-check')).not.toContainText('5000000 USD');
    await capture(3,'dictation');
  }
  await example.getByRole('button',{name:'合并缩写空格'}).click();
  await expect(example.locator('textarea')).toHaveValue('我有一份 IUL，每个月缴三百美元。');
  await example.locator('summary').click();
  await expect(example.locator('details')).toContainText('i u l');
  await cards.nth(0).locator('select').selectOption('unclear');
  await expect(page.locator('.speaker-advice')).toHaveCount(0);
  await page.setViewportSize({width:390,height:844});
  await expect(example.locator('select')).toHaveValue('unclear');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await capture(4,'mobile');
});
