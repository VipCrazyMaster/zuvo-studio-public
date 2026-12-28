import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {startServer} from '../src/server.js';
import {launchBrowser,findChrome} from './helpers/browser.js';

const skip=!findChrome()&&'Chromium unavailable';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function fixture(t,{existing=false,english=false,width=1360,height=860}={}){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'zuvo-first-'));
  let connections=0;
  const trip=()=>{connections++;throw Error('No live credentials or agents in this test');};
  const server=await startServer({home,port:0,writeInfo:false,createCodex:trip,createDsh:trip,
    studio:{target_agent_id:'codex',target_name:'Codex'}});
  const browser=await launchBrowser({width,height}),p=browser.page;
  const sent=[];
  t.after(async()=>{
    await browser.close();await server.close();
    fs.rmSync(home,{recursive:true,maxRetries:5,force:true});
    assert.equal(connections,0);
    assert.deepEqual(sent,[]);
    assert.deepEqual(p.errors,[]);
  });
  await p.send('Network.enable');
  await p.send('Network.setBlockedURLs',{urls:['https://*','file://*']});
  p.on('Network.requestWillBeSent',({request})=>{
    const pathname=new URL(request.url).pathname;
    if(request.method==='POST' && (/\/(codex-session|dsh-session|jobs|api-agent)$/.test(pathname) ||
      pathname.endsWith('/materials')&&JSON.parse(request.postData||'{}').action!=='list'))sent.push(pathname);
  });
  if(existing){
    const project=server.store.create({id:'original',title:'My original'});
    project.apply({actor:{kind:'human',id:'owner'},ops:[
      {op:'set_deck',props:{theme:{competition:true}}},{op:'add_slide',slide_id:'s'},
      {op:'add_element',slide_id:'s',element:{type:'text',id:'copy',x:110,y:200,w:480,h:64,text:'Keep this text'}},
    ]});
  }
  const url=server.info.url+(existing?'/?project=original':'/');
  if(english){
    await p.goto(server.info.url+'/studio/style.css');
    await p.eval("localStorage.setItem('zuvo.ui.language','en')");
  }
  await p.goto(url);
  const phase=name=>p.waitFor(`!!document.querySelector('.tour-card.ob-card.on[data-phase="${name}"]')`,{what:name});
  const click=async(selector,next)=>{await p.clickSel(selector);if(next)await phase(next);};
  const progress=()=>p.eval("JSON.parse(localStorage.getItem('zppt.tours')).onboarding");
  const close=()=>p.waitFor("!document.querySelector('.ob-card.on,.ob-spot.on')");
  return {p,url,server,phase,click,progress,close};
}

test('first blank deck uses the actual controls, optional directory, connection disclosure, pitch restore and a real preview',{skip,timeout:40000},async t=>{
  const {p,server,phase,click,progress,close}=await fixture(t);
  await p.waitFor("!!document.querySelector('#sheet.on #npGo')");
  await click('#npGo','materials');
  const id=await p.eval("new URLSearchParams(location.search).get('project')");
  const current=server.store.get(id);
  assert.equal(current.deck.revision,0);
  assert.equal(await p.eval("document.querySelector('.ob-card').dataset.target"),'#materialsFolder');
  assert.match(await p.eval("getComputedStyle(document.querySelector('.ob-spot')).boxShadow"),/rgba/);
  await p.clickSel('#pitchMode');await sleep(220);
  assert.equal(current.deck.revision,0);
  assert.equal((await progress()).step,0);
  await click('#materialsFolder','folder');
  await p.clickSel('#matBind input');await p.type('C:\\No access requested');
  assert.equal(await p.eval("document.querySelector('#matBind input').value"),'C:\\No access requested');
  await click('.mat-dialog [data-close]','agent');
  assert.equal(current.materials.publicInfo(),null);
  await sleep(350);
  assert.equal(await p.eval("document.querySelector('.ob-card').dataset.phase"),'agent');
  await click('#agentChoice [data-provider=codex]','connection');
  await click('#routeStatus .cx-more','settings');
  assert.equal(await p.eval("document.querySelector('#wakeBar').hidden"),false);
  await click('#routeStatus .cx-more','pitch');
  assert.equal(current.deck.revision,0);
  await click('#pitchMode','restore');
  assert.equal(current.deck.theme.competition,true);
  await click('#pitchMode','library');
  assert.equal(current.deck.theme.competition,undefined);
  await click('[data-ins=library]','choose');
  await p.waitFor("document.querySelectorAll('#libBody .lib-card').length>2");
  const third='#libBody .study-tile:nth-child(3) .lib-card';
  const b=await p.box(third);await p.mouseMove(b.cx,b.cy);await sleep(350);
  assert.equal(await p.eval("document.querySelector('.ob-card').dataset.phase"),'choose');
  await click(third,'done');
  assert.ok(await p.eval("!!document.querySelector('.lib-detail:not([hidden]) .lib-art iframe')"));
  assert.deepEqual(await progress(),{step:0,done:true,skipped:[]});
  await click('.ob-card [data-t=exit]');await close();
  assert.equal(current.deck.slides.length,0);
  assert.deepEqual(current.jobs,[]);
  assert.equal(current.deck.revision,2);
  await p.goto(server.info.url+'/?project='+id);
  await sleep(800);
  assert.equal(await p.eval("!!document.querySelector('.ob-card.on')"),false);
});

test('English first use pauses, exits and resumes at Help without changing an existing deck',{skip,timeout:40000},async t=>{
  const {p,url,server,phase,click,progress,close}=await fixture(t,{existing:true,english:true,width:1050,height:740});
  const project=server.store.get('original');
  const snapshot=()=>JSON.stringify({...project.deck,seq:0});
  const original=snapshot();
  await phase('materials');
  assert.match(await p.eval("document.querySelector('.ob-card').textContent"),/Start with project media/);
  await click('.ob-card [data-t=skip]','agent');
  await click('.ob-card [data-t=later]');await close();
  assert.deepEqual(await progress(),{step:1,done:false,skipped:[0]});
  await p.goto(url);await sleep(800);
  assert.equal(await p.eval("!!document.querySelector('.ob-card.on')"),false);
  await click('#helpBtn');
  await click('[data-tour=onboarding][data-resume=true]','agent');
  await click('#agentChoice [data-provider=api]','connection');
  await click('#configApi','settings');
  assert.ok(await p.eval("!!document.querySelector('#sheet.on #apiSettings')"));
  await click('#apiSettings [data-close]','pitch');
  await click('.ob-card [data-t=skip]','library');
  await click('.ob-card [data-t=exit]');await close();
  await p.press('?',{with:['Shift']});
  await click('[data-tour=onboarding][data-resume=true]','library');
  await click('[data-ins=library]','choose');
  await click('.lib-tabs [data-tab=dirs]');
  await p.waitFor("!!document.querySelector('#libBody .lib-card[data-key=\"bench-white\"]')");
  await click('#libBody .lib-card[data-key="bench-white"]','done');
  assert.ok(await p.eval("!!document.querySelector('.lib-detail .lib-viewer .zp-stage')"));
  assert.deepEqual((await progress()).skipped,[0,2]);
  assert.equal(snapshot(),original);
  await click('.ob-card [data-t=exit]');await close();
  await click('.lib [data-close]');await click('#helpBtn');
  await click('[data-tour=onboarding][data-from="0"]','materials');
  await click('[data-lang-switch]');
  await p.waitFor("document.querySelector('.ob-card h3').textContent.includes('素材')");
  await p.press('Escape');await close();
  await p.clickSel('#composerInput');await p.type('Unsent input');
  assert.equal(await p.eval("document.querySelector('#composerInput').value"),'Unsent input');
  assert.equal(snapshot(),original);
});
