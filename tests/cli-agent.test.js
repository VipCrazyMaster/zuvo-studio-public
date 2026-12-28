import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { ApiAgent } from '../src/bridge/api-agent.js';
import { cliWriter,findCli } from '../src/bridge/cli-agent.js';
import { Store } from '../src/runtime/store.js';
import { startServer } from '../src/server.js';
import { launchBrowser } from './helpers/browser.js';

const actor={kind:'human',id:'studio'};
function fixture(t) {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'zuvo-cli-test-'));
  const script=path.join(home,'fake CLI & writer.cjs');
  fs.writeFileSync(script,'('+mockCli.toString()+')()');
  const env={...process.env,ZUVO_DOUBAO_EXE:script,ZUVO_WORKBUDDY_EXE:script,
    ZPPT_TOKEN:'private-token',CODEBUDDY_API_KEY:'private-key',OPENAI_API_KEY:'private-key'};
  t.after(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:6}));
  return {env,home,script,calls:()=>fs.existsSync(script+'.log')?fs.readFileSync(script+'.log','utf8').trim().split('\n').map(JSON.parse):[]};
}

// Real subprocess with the two vendors' distinct JSON envelopes. No account,
// network or command interpreter is involved. Only synthetic test data is logged.
function mockCli(){
  const fs=require('node:fs'),args=process.argv.slice(2);
  if(args[0]==='--version')return console.log('2.17.4');
  if(args[0]==='--help')return console.log('--print --output-format --permission-mode --tools --strict-mcp-config --setting-sources --no-session-persistence --max-turns');
  if(args[0]==='--acp'){
    const rl=require('node:readline').createInterface({input:process.stdin});
    rl.on('line',s=>{
      const {method,id}=JSON.parse(s);
      const result=method==='initialize'?{protocolVersion:1,authMethods:[{id:'internal'}]}:method==='session/new'?{sessionId:'temporary'}:{};
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    });return;
  }
  const prompt=fs.readFileSync(0,'utf8');
  const doubao=args[args.indexOf('-p')+1]==='-';
  fs.appendFileSync(__filename+'.log',JSON.stringify({args,prompt,dir:process.cwd(),
    leaked:!!(process.env.ZPPT_TOKEN || process.env.OPENAI_API_KEY || process.env.CODEBUDDY_API_KEY || process.env.ZUVO_DOUBAO_EXE)})+'\n');
  if(prompt.includes('Connection test.'))return console.log(JSON.stringify({summary:'OK',ops:[]}));
  if(prompt.includes('hang-test'))return setInterval(()=>{},5000);
  if(prompt.includes('simulate-offline'))return console.error('socket hang up ECONNRESET private-key');
  if(prompt.includes('plain conversation')){
    if(!prompt.includes('你好'))throw Error('Missing greeting');
    const result='你好！<em>ready</em>';
    if(doubao)return console.log(JSON.stringify({result:{type:'text',content:result}}));
    return console.log(JSON.stringify([{type:'reasoning',content:'not-for-display'},{type:'result',result}]));
  }
  if(prompt.includes('question-only'))return console.log(JSON.stringify({summary:'请提供更多信息',ops:[]}));
  if(prompt.includes('event-log')){
    const events=[{type:'system',subtype:'init'},{type:'user',message:{content:'private-key'}},
      {type:'assistant',message:{content:'{"summary":"ignore","ops":[]}'}}];
    if(!prompt.includes('partial-event-log'))events.push({type:'result',subtype:'success',result:'{"summary":"final","ops":[]}'});
    if(prompt.includes('denied-event-log'))events[2].permission_denials=[{tool_name:'private-key'}];
    return console.log(JSON.stringify(events,null,2));
  }
  if(prompt.includes('silent-denial'))return console.error('HTTP 401 Auth login needed private-key');
  if(prompt.includes('notice-test'))return console.log('CLI update available\n'+JSON.stringify({result:'{"summary":"OK","ops":[]}'}));
  if(prompt.includes('auth-test')){console.error('login required private-key');process.exitCode=1;return;}
  if(prompt.includes('malformed-test'))return console.log('private-key');
  if(prompt.includes('large-test'))return console.log('a'.repeat(2100000));
  if(prompt.includes('quota-test'))return console.log(JSON.stringify({is_error:true,errors:['quota private-key']}));
  if(prompt.includes('permission-test'))return console.log(JSON.stringify({permission_denials:[{tool_name:'private-key'}]}));
  const content=doubao?'豆包修改':'WorkBuddy edit';
  const ops=prompt.includes('create-test') ? [
    {op:'add_slide',slide_id:'s',title:'Sky',background:'FFFFFF'},
    {op:'add_element',slide_id:'s',element:{id:'one',type:'text',x:80,y:90,w:580,h:80,fontSize:36,text:'Sky'}},
    ...['part-arrow','part-chevrons'].map((kind,i)=>({op:'add_component',id:'item'+i,kind,slide_id:'s',data:{x:300+i*400,y:260}})),
  ] : [{op:'update_element',element_id:prompt.includes('bad-target')?'two':'one',props:{text:content}}];
  const plan=JSON.stringify({summary:content,ops});
  const result=doubao?{type:'text',content:plan}:'\x60\x60\x60json\n'+plan+'\n\x60\x60\x60';
  console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result}));
}

test('CLI discovery accepts only known providers, explicit paths or official Windows npm entries',t=>{
  const {script,home}=fixture(t);
  assert.throws(()=>cliWriter('cmd'),/CLI/);
  assert.throws(()=>cliWriter(['doubao']),/CLI/);
  assert.equal(findCli('workbuddy',{PATH:home}),null);
  assert.equal(findCli('doubao',{ZUVO_DOUBAO_EXE:'relative.js'}),null);
  assert.deepEqual(findCli('doubao',{ZUVO_DOUBAO_EXE:script}),{file:process.execPath,args:[script]});
  const shim=path.join(home,'codebuddy.cmd');
  fs.writeFileSync(shim,'exit 1');
  assert.equal(findCli('workbuddy',{ZUVO_WORKBUDDY_EXE:shim}),null);
  const entry=path.join(home,'node_modules','@tencent-ai','codebuddy-code','bin','codebuddy');
  fs.mkdirSync(path.dirname(entry),{recursive:true});fs.writeFileSync(entry,'');
  assert.deepEqual(findCli('workbuddy',{ZUVO_WORKBUDDY_EXE:shim}),{file:process.execPath,args:[entry]});
  if(process.platform==='win32'){
    const native=path.join(home,'doubao_cli','app','current','doubao.exe');
    fs.mkdirSync(path.dirname(native),{recursive:true});fs.writeFileSync(native,'');
    assert.deepEqual(findCli('doubao',{LOCALAPPDATA:home}),{file:native,args:[]});
    assert.deepEqual(findCli('workbuddy',{PATH:home}),{file:process.execPath,args:[entry]});
  }
});

test('both writers isolate inputs, preserve locks, bind proposals to the project, writer and revision',async t=>{
  const {home,env,calls}=fixture(t), store=new Store(home), project=store.create({id:'test',title:'private-title'});
  project.apply({actor,ops:[{op:'add_slide',slide_id:'s',title:'private-slide-title'},
    {op:'add_element',slide_id:'s',element:{type:'text',id:'one',x:80,y:90,w:560,h:80,text:'Chosen'}},
    {op:'add_element',slide_id:'s',element:{type:'text',id:'two',x:80,y:300,w:560,h:80,text:'private-other',locked:true}},
    {op:'add_slide',slide_id:'s2',title:'private-page'}]});
  const request={action:'propose',scope:{kind:'selection',slide_id:'s',element_ids:['one']},
    instruction:'Change this & "item" | echo %SECRET% 中文',revision:project.deck.revision};
  const agent=new ApiAgent(()=>assert.fail('never use an API model'));
  const doubao=cliWriter('doubao',{env,token:'private-token'}), work=cliWriter('workbuddy',{env});
  const send=(writer,input=request,target=project)=>agent.handle(target,input,undefined,writer);
  assert.equal((await send(doubao,{action:'status'})).installed,true);
  for(const input of [{...request,key:'private-key'},{...request,image_generation:{key:'private-key'}},
    {...request,attachments:['a']},{...request,instruction:'private-token'},{action:'models'}])
    await assert.rejects(send(doubao,input));
  assert.equal(calls().length,0);
  for(const writer of [doubao,work]){
    const reply=await send(writer,{action:'chat',instruction:'你好'});
    assert.equal(reply.reply,'你好！<em>ready</em>');
    assert.doesNotMatch(calls().at(-1).prompt,/private-|Chosen|propose_edits|add_slide|slide proposal/);
    await assert.rejects(send(writer,{action:'chat',instruction:'你好',attachments:['a']}));
  }
  const beforeEdits=calls().length;
  const plan=await send(doubao);
  assert.equal(project.deck.slides[0].elements[0].text,'Chosen');
  assert.equal(plan.slides[0].elements[0].text,'豆包修改');
  const apply={action:'apply',id:plan.id,ops:[{op:'delete_slide',slide_id:'s'}]};
  await assert.rejects(send(work,apply),/失效/);
  await assert.rejects(send(null,apply),/失效/);
  await assert.rejects(send(doubao,apply,store.create({id:'another'})),/失效/);
  await send(doubao,apply);
  assert.equal(project.deck.slides[0].elements[0].text,'豆包修改');
  await assert.rejects(send(doubao,apply),/失效/);
  request.revision=project.deck.revision;
  const discard=await send(work);
  assert.equal(discard.slides[0].elements[0].text,'WorkBuddy edit');
  await send(work,{action:'discard',id:discard.id});
  await assert.rejects(send(work,{action:'apply',id:discard.id}),/失效/);
  await assert.rejects(send(work,{...request,instruction:'bad-target'}),/没有写入/);
  assert.equal(project.deck.slides[0].elements[1].text,'private-other');
  const stale=await send(work);
  project.undo(actor);
  await assert.rejects(send(work,{action:'apply',id:stale.id}),/变化/);
  const logs=calls().slice(beforeEdits);
  assert.equal(logs.length,5);
  assert.deepEqual(logs[0].args,['-p','-','--output-format','json','--permission-mode','ask_always']);
  assert.match(logs[0].prompt,/Chosen/);
  assert.ok(logs[0].prompt.includes(JSON.stringify(request.instruction)));
  assert.ok(logs[1].args.includes('--strict-mcp-config'));
  assert.equal(logs[1].args[logs[1].args.indexOf('--tools')+1],'');
  for(const log of logs){
    assert.equal(log.leaked,false);
    assert.doesNotMatch(log.prompt,/private-|api-key|private-title/);
    assert.doesNotMatch(log.args.join(' '),/dangerous|bypass|allow|Chosen|中文/);
    assert.equal(fs.existsSync(log.dir),false);
  }
});

test('CLI errors, oversized results, timeouts and cancellation are bounded and redact provider output',async t=>{
  const {env}=fixture(t);
  const request=(content,timeout,signal)=>cliWriter('workbuddy',{env,timeout}).request([{role:'user',content}],signal);
  for (const [prompt,pattern] of [['auth-test',/登录/],['quota-test',/额度/],['permission-test',/权限/],['malformed-test',/JSON/],['large-test',/输出过大/]])
    await assert.rejects(request(prompt),e=>pattern.test(e.message)&&!e.message.includes('private-key'));
  assert.deepEqual(await request('event-log'),{summary:'final',ops:[]});
  await assert.rejects(request('partial-event-log'),/JSON/);
  await assert.rejects(request('denied-event-log'),/权限/);
  await assert.rejects(request('silent-denial'),e=>e.details.cliReason==='login'&&e.details.providerStatus===401&&e.message.includes('401')&&!e.message.includes('private-key'));
  assert.deepEqual(await request('notice-test'),{summary:'OK',ops:[]});
  await assert.rejects(request('hang-test',100),/超时/);
  const controller=new AbortController();
  const task=request('hang-test',8000,controller.signal);
  setTimeout(()=>controller.abort(),120);
  await assert.rejects(task,/取消/);
  await assert.rejects(cliWriter('doubao',{env:{PATH:''}}).request([]),/未找到/);
});

test('Studio creates and reviews with Doubao then edits, discards or cancels with WorkBuddy in English', {timeout:60000},async t=>{
  const browser=await launchBrowser({width:1160,height:820});
  if(!browser)return t.skip('Chromium unavailable');
  const p=browser.page, previous={ZUVO_DOUBAO_EXE:process.env.ZUVO_DOUBAO_EXE,ZUVO_WORKBUDDY_EXE:process.env.ZUVO_WORKBUDDY_EXE};
  let server;
  t.after(async()=>{
    await browser.close();await server?.close();
    for(const [k,v] of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;
  });
  const {home,script,calls}=fixture(t);
  process.env.ZUVO_DOUBAO_EXE=script;
  process.env.ZUVO_WORKBUDDY_EXE=script+'.missing';
  server=await startServer({home,port:0,writeInfo:false});
  const {url,token}=server.info;
  const show=selector=>p.waitFor("document.querySelector("+JSON.stringify(selector)+")?.offsetWidth");
  const fill=(selector,value)=>p.eval("(()=>{const node=document.querySelector("+JSON.stringify(selector)+");node.value="+JSON.stringify(value)+";node.dispatchEvent(new Event('input'));node.dispatchEvent(new Event('change'));})()");
  await p.goto(url+'/studio/style.css');
  await p.eval("localStorage.setItem('zppt.guide.seen','1');localStorage.setItem('zppt.tour.offered','1');localStorage.setItem('zuvo.ui.language','zh-CN')");
  await p.goto(url+'/');
  await show('#npAgent');
  await fill('#npAgent','doubao');
  await fill('#npId','cli-test');
  await fill('#npBrief','create-test 静态，只用图形');
  assert.equal(calls().length,0);
  await p.clickSel('#npGo');
  const ready=()=>p.waitFor("document.querySelector('#sheet.on #approveApi')?.offsetWidth",{timeout:10000});
  const idle=()=>p.waitFor("!document.querySelector('#composerInput').readOnly&&!document.querySelector('#sheet.on')");
  try {await ready();}catch(error){throw Error(error.message+' '+JSON.stringify(p.errors)+' '+await p.eval("document.body.innerText.slice(-700)"));}
  const project=server.store.get('cli-test');
  assert.equal(project.deck.slides.length,0);
  assert.match(await p.eval("document.querySelector('.proposal .eyebrow').textContent"),/豆包 CLI/);
  await p.clickSel('#approveApi');await idle();
  assert.equal(project.deck.slides[0].elements.find(e=>e.id==='one').text,'Sky');
  const post=(body,headers={})=>fetch(url+'/api/projects/cli-test/cli-agent',{method:'POST',
    headers:{origin:url,'x-zppt-token':token,'x-zppt-client':'studio',...headers},body:JSON.stringify(body)});
  for(const [headers,code] of [[{'x-zppt-client':'mcp'},403],[{origin:'https://example.invalid'},403],[{'x-zppt-token':''},401]])
    assert.equal((await post({provider:'doubao',action:'status'},headers)).status,code);
  assert.equal((await post({provider:'other',action:'status'})).status,400);
  assert.equal((await post({provider:'doubao',action:'propose',instruction:token,scope:{kind:'deck'},revision:project.deck.revision})).status,400);
  await p.clickSel('.top [data-lang-switch]');
  await show('[data-provider=workbuddy]');
  await p.clickSel('[data-provider=workbuddy]');
  await p.waitFor("document.querySelector('#routeStatus').innerText.includes('Command not found')");
  assert.equal(await p.eval("document.querySelector('[data-provider=doubao]').textContent"),'Doubao CLI');
  assert.ok(await p.eval("[...document.querySelectorAll('#agentChoice button')].every(b=>b.scrollWidth<=b.clientWidth+1)"));
  await p.clickSel('#cliAction');
  await show('#checkCli');
  assert.match(await p.eval("document.querySelector('#cliHelp').innerText"),/@tencent-ai\/codebuddy-code/);
  process.env.ZUVO_WORKBUDDY_EXE=script;
  await p.clickSel('#checkCli');
  await p.waitFor("document.querySelector('#routeStatus').innerText.includes('Command found')");
  assert.equal(calls().length,1,'installer detection never runs either CLI');
  assert.equal(await p.eval("document.querySelector('#imageDock').hidden"),true);
  assert.equal((await post({action:'test',provider:'workbuddy'})).status,400);
  const before=project.deck.revision;
  await p.clickSel('#quickCli');
  await p.waitFor("document.querySelector('#routeStatus').innerText.includes('CLI session ready')&&!document.querySelector('#sheet.on')");
  assert.equal(calls().length,1);
  await p.clickSel('#cliAction');
  await p.clickSel('#testCli');
  await p.waitFor("document.querySelector('#routeStatus').innerText.includes('Connection verified')");
  assert.equal(calls().length,2);
  assert.match(calls()[1].prompt,/Connection test/);
  assert.doesNotMatch(calls()[1].prompt,/Sky|cli-test|create-test/);
  assert.equal(project.deck.revision,before);
  assert.equal(await p.eval("document.querySelector('#materialsFolder').closest('.rail')!==null"),true);
  assert.ok(await p.eval("new Set([...document.querySelectorAll('#agentChoice button')].map(b=>b.getBoundingClientRect().top)).size===1"));
  await p.clickSel('#composerInput');
  await p.type('你好');await p.press('Enter');
  await p.waitFor("document.querySelector('.cli-turn.answer .cli-reply')?.innerText.includes('你好！')");
  await idle();
  assert.equal(await p.eval("document.querySelector('.cli-reply em')"),null);
  assert.equal(await p.eval("document.querySelector('#feed').innerText.includes('not-for-display')"),false);
  assert.equal(await p.eval("document.querySelector('#composerInput').value"),'');
  assert.equal(project.deck.revision,before);
  assert.doesNotMatch(calls().at(-1).prompt,/cli-test|Sky|add_slide|generate_image/);
  await p.clickSel('[data-provider=doubao]');
  await p.waitFor("document.querySelector('[data-provider=doubao]').getAttribute('aria-pressed')==='true' && !document.querySelector('.cli-turn.answer')");
  assert.equal(await p.eval("document.querySelector('#feed').innerText.includes('你好！')"),false);
  await p.clickSel('[data-provider=workbuddy]');
  await p.waitFor("document.querySelector('.cli-turn.answer')?.offsetWidth");
  await fill('#composerInput','question-only');
  await p.clickSel('#composerSend');await idle();
  await p.waitFor("document.querySelector('#feed').innerText.includes('请提供更多信息')");
  assert.equal(await p.eval("document.querySelector('#composerInput').value"),'');
  await fill('#composerInput','simulate-offline');
  await p.clickSel('#composerSend');
  await p.waitFor("document.querySelector('.cli-turn.failure')?.innerText.includes('ECONNRESET')");
  assert.equal(await p.eval("document.querySelector('#feed').innerText.includes('private-key')"),false);
  assert.equal(await p.eval("document.querySelector('#composerInput').value"),'simulate-offline');
  assert.equal(project.deck.revision,before);
  await fill('#composerInput','你好，请把标题改成 WorkBuddy edit');
  await p.clickSel('#composerSend');await ready();
  assert.match(await p.eval("document.querySelector('.proposal .eyebrow').textContent"),/Tencent WorkBuddy CLI · 1 change/);
  await p.clickSel('.proposal [data-close]');await idle();
  assert.equal(project.deck.slides[0].elements.find(e=>e.id==='one').text,'Sky');
  await p.clickSel('#composerSend');await ready();
  await p.clickSel('#approveApi');await idle();
  assert.equal(project.deck.slides[0].elements.find(e=>e.id==='one').text,'WorkBuddy edit');
  await fill('#composerInput','silent-denial');
  await p.clickSel('#composerSend');
  await p.waitFor("document.querySelector('#sheet.on .cli-login .field-err')?.innerText.includes('401')");
  await p.waitFor("!document.querySelector('#sheet.on')&&document.querySelector('#routeStatus').innerText.includes('Signed in')");
  assert.equal(await p.eval("document.querySelector('#composerInput').value"),'silent-denial');
  assert.equal(await p.eval("document.querySelector('#toast').innerText.includes('private-key')"),false);
  const attempts=calls().length;
  await p.clickSel('#cliAction');
  await show('#testCli');
  assert.equal(await p.eval("document.querySelector('#testCli').disabled"),false);
  await p.clickSel('#testCli');
  await p.waitFor("document.querySelector('#routeStatus').innerText.includes('Connection verified')");
  assert.equal(calls().length,attempts+1);
  await fill('#composerInput','hang-test');
  await p.clickSel('#composerSend');
  await p.waitFor("document.querySelector('#cliAction')?.textContent==='Cancel'");
  await p.clickSel('#cliAction');await idle();
  assert.equal(await p.eval("document.querySelector('#composerInput').value"),'hang-test');
  assert.equal(project.jobs.length,0);
  assert.deepEqual(p.errors,[]);
});
