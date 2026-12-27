import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../src/server.js';
import {client} from '../src/client.js';
import {launchBrowser} from './helpers/browser.js';

const actor={kind:'human',id:'studio'};
async function setup(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'menu-test-'));
  const srv=await startServer({home,port:0,writeInfo:false});
  t.after(async()=>{await srv.close();fs.rmSync(home,{recursive:true,maxRetries:5,force:true});});
  const c=client(srv.info);
  await c.create('ppt-001','听潮记');
  await c.apply('ppt-001',{actor,ops:[{op:'add_slide',slide_id:'s'}]});
  return {srv,c};
}
test('projects move to a recoverable collection, with stale, busy and non-studio actions rejected',async t=>{
  const {srv,c}=await setup(t);
  const p=srv.store.get('ppt-001'),rev=p.deck.revision;
  const original=fs.readFileSync(p.deckFile);
  const change=(cmd,body,origin=srv.info.url)=>fetch(srv.info.url+'/api/projects/ppt-001/'+cmd,{
    method:'POST',headers:{origin,'x-zppt-token':srv.info.token,'x-zppt-client':'studio','content-type':'application/json'},
    body:JSON.stringify({confirm:'ppt-001',...body})
  });
  assert.equal((await change('trash',{revision:rev},'http://example.invalid')).status,403);
  assert.equal((await change('trash',{revision:rev-1})).status,409);
  assert.equal((await change('trash',{revision:rev,confirm:'another'})).status,400);
  const job=await c.createJob('ppt-001',{instruction:'检查',scope_kind:'deck'});
  assert.equal((await change('trash',{revision:rev})).status,409);
  await c.cancelJob('ppt-001',job.id);
  const before=fs.readFileSync(p.deckFile);
  const r=await change('trash',{revision:rev});
  assert.equal(r.status,200);
  const {key}=await r.json();
  assert.deepEqual(srv.store.list(),[]);
  assert.throws(()=>srv.store.get(p.id));
  assert.throws(()=>srv.store.create({id:p.id}));
  assert.equal((await change('restore',{key:'stale'})).status,404);
  assert.equal((await change('restore',{key})).status,200);
  assert.equal(srv.store.get(p.id).deck.title,'听潮记');
  assert.equal(srv.store.get(p.id).deck.revision,JSON.parse(original).revision);
  assert.deepEqual(fs.readFileSync(p.deckFile),before);
});
test('permanent deletion needs the same-origin Studio action and exact current trash key, even with duplicate titles',async t=>{
  const {srv,c}=await setup(t),store=srv.store;
  await c.create('ppt-002','听潮记');
  const a=store.get('ppt-001'),b=store.get('ppt-002');
  const untouched=fs.readFileSync(b.deckFile);
  const change=(id,body,client='studio',origin=srv.info.url)=>fetch(srv.info.url+'/api/projects/'+encodeURIComponent(id)+'/purge',{
    method:'POST',headers:{origin,'x-zppt-token':srv.info.token,'x-zppt-client':client,'content-type':'application/json'},
    body:JSON.stringify({confirm:id,permanent:true,...body})
  });
  const first=store.trash(a.id,a.deck.revision);
  const {key}=first;
  assert.equal((await change(a.id,{key},'cli')).status,403);
  assert.equal((await change(a.id,{key},'studio','http://other.invalid')).status,403);
  assert.equal((await change(a.id,{key,confirm:b.id})).status,400);
  assert.equal((await change(a.id,{key,permanent:false})).status,400);
  assert.equal((await change(a.id,{})).status,404);
  assert.equal((await change(b.id,{key})).status,404);
  assert.equal((await change('../ppt-001',{key})).status,404);
  store.restore(a.id,key);
  assert.equal((await change(a.id,{key})).status,404);
  const second=store.trash(a.id,a.deck.revision);
  assert.equal((await change(a.id,{key})).status,404);
  assert.ok(fs.existsSync(a.deckFile));
  // Records created before the permanent-delete action was introduced lack revision.
  const marker=path.join(a.dir,'.zuvo-trash');
  delete second.revision;
  fs.writeFileSync(marker,JSON.stringify(second));
  const responses=await Promise.all([change(a.id,second),change(a.id,second)]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,404]);
  assert.ok(!fs.existsSync(a.dir));
  assert.deepEqual(store.trashed(),[]);
  assert.deepEqual(fs.readFileSync(b.deckFile),untouched);
  assert.throws(()=>store.restore(a.id,second.key));
  await c.create(a.id,'新文稿');
  assert.equal((await change(a.id,second)).status,404);
  assert.equal(store.get(a.id).deck.title,'新文稿');
});
test('purge refuses a changed deck, preview, project junction or nested link and keeps external files',async t=>{
  const {srv,c}=await setup(t),store=srv.store;
  await c.create('ppt-002','另一份');
  const a=store.get('ppt-001'),b=store.get('ppt-002');
  const original=fs.readFileSync(a.deckFile),external=fs.readFileSync(b.deckFile);
  const {key}=store.trash(a.id,a.deck.revision);
  const purge=()=>store.purge(a.id,key);
  fs.writeFileSync(a.deckFile,JSON.stringify({...a.deck,revision:a.deck.revision+1}));
  assert.throws(purge,{code:'NOT_FOUND'});
  fs.writeFileSync(a.deckFile,original);
  const preview=path.join(a.dir,'.tutorial-preview');
  fs.writeFileSync(preview,'');
  assert.throws(purge,{code:'NOT_FOUND'});
  fs.unlinkSync(preview);
  const parked=path.join(path.dirname(store.root),'external'),alias=path.join(store.root,'alias');
  fs.mkdirSync(parked);
  fs.writeFileSync(path.join(parked,'deck.json'),JSON.stringify({...a.deck,id:'alias'}));
  fs.writeFileSync(path.join(parked,'.zuvo-trash'),JSON.stringify({...store.trashed()[0],id:'alias'}));
  const linkType=process.platform==='win32'?'junction':'dir';
  fs.symlinkSync(parked,alias,linkType);
  assert.throws(()=>store.purge('alias',key),{code:'NOT_FOUND'});
  fs.unlinkSync(alias);
  assert.ok(fs.existsSync(path.join(parked,'deck.json')));
  const link=path.join(a.assetsDir,'linked');
  fs.symlinkSync(b.dir,link,linkType);
  assert.throws(purge,{code:'FORBIDDEN'});
  fs.unlinkSync(link);
  fs.writeFileSync(path.join(a.dir,'.zuvo-materials.json'),JSON.stringify({path:b.dir}));
  purge();
  assert.deepEqual(fs.readFileSync(b.deckFile),external);
});
test('localised toolbar and permanent delete confirmation on a real canvas',async t=>{
  const {srv,c}=await setup(t),store=srv.store;
  await c.create('ppt-002','听潮记');
  store.trash('ppt-002',store.get('ppt-002').deck.revision);
  const browser=await launchBrowser({width:1510,height:850});
  if(!browser)return t.skip('Chromium unavailable');
  const p=browser.page;
  try{
    await p.goto(srv.info.url+'/?project=ppt-001');
    await p.waitFor("document.querySelector('#projName')?.textContent==='听潮记'");
    const labels=()=>p.eval("[...document.querySelectorAll('#insertBar button')].map(b=>b.lastChild.textContent)");
    const zh=['文字','字体库','题字','视频','图片','图表','交互','设计库','背景'];
    assert.deepEqual(await labels(),zh);
    assert.equal(await p.eval("!!document.querySelector('[data-ins=shape]')"),false);
    await p.clickSel('.top [data-lang-switch]');
    assert.deepEqual(await labels(),['Text','Font library','Title','Video','Image','Chart','Interact','Design library','Background']);
    for (const width of [1510,1010,810,740]){
      await p.resize(width,850);
      await p.waitFor("(()=>{const bar=document.querySelector('#insertBar');return bar.offsetWidth<=bar.parentElement.offsetWidth&&bar.scrollWidth<=bar.clientWidth+1&&[...bar.querySelectorAll('button')].every(b=>b.offsetWidth>0&&b.scrollWidth<=b.clientWidth+1)})()");
    }
    await p.resize(1510,850);
    await p.clickSel('#projBtn');
    await p.waitFor("[...document.querySelectorAll('#menu.on button')].some(b=>b.textContent.includes('Recently deleted'))");
    const pos=await p.boxByText('#menu.on button','Recently deleted');
    await p.click(pos.cx,pos.cy);
    await p.waitFor("!!document.querySelector('#sheet.on [data-purge]')");
    assert.deepEqual(await p.eval("[...document.querySelectorAll('.trash-item button')].map(b=>b.textContent)"),['Restore','Delete permanently']);
    if(process.env.ZUVO_PURGE_SHOT){
      await p.waitFor("getComputedStyle(document.querySelector('#sheet.on')).opacity==='1'");
      await p.screenshot(process.env.ZUVO_PURGE_SHOT);
    }
    await p.clickSel('[data-purge]');
    await p.waitFor("document.querySelector('#sheet.on .project-confirm-name')?.textContent==='听潮记'");
    assert.match(await p.eval("document.querySelector('#sheet').textContent"),/ppt-002.*cannot be undone/);
    await p.press('Escape');
    await p.waitFor("!!document.querySelector('#sheet.on [data-purge]')");
    assert.equal(store.trashed().length,1);
    await p.clickSel('[data-purge]');
    await p.clickSel('[data-confirm-purge]');
    await p.waitFor("!document.querySelector('#sheet.on')");
    assert.deepEqual(store.trashed(),[]);
    assert.deepEqual(store.list().map(p=>p.id),['ppt-001']);
    await p.clickSel('.top [data-lang-switch]');
    assert.deepEqual(await labels(),zh);
    assert.deepEqual(p.errors,[]);
  }finally{await browser.close();}
});
test('menu displays titles, rename, cancel, delete the current or last deck, and restore after reload',async t=>{
  const {srv,c}=await setup(t);
  await c.create('ppt-002','海上日出');
  const browser=await launchBrowser({width:1370,height:850});
  if(!browser)return t.skip('Chromium unavailable');
  const p=browser.page;
  const waitTitle=s=>p.waitFor("document.querySelector('#projName')?.textContent==="+JSON.stringify(s));
  const menu=async()=>{await p.clickSel('#projBtn');await p.waitFor("!!document.querySelector('#menu.on .menu-action')");};
  const remove=async()=>{await p.clickSel('.menu-row .menu-action');await p.waitFor("!!document.querySelector('#sheet.on .project-trash')");};
  try{
    await p.goto(srv.info.url+'/?project=ppt-001');
    await waitTitle('听潮记');await menu();
    assert.deepEqual(await p.eval("[...document.querySelectorAll('.menu-row .mi-label')].map(n=>n.textContent)"),['听潮记','海上日出']);
    if(process.env.ZUVO_MENU_SHOT)await p.screenshot(process.env.ZUVO_MENU_SHOT);
    await remove();await p.clickSel('#sheet [data-close]');
    assert.equal(srv.store.list().length,2);
    await p.clickSel('#renameDeck');
    await p.eval("(()=>{const t=document.querySelector('#deckTitle');t.value='新标题';t.dispatchEvent(new Event('change'));t.blur();return true})()");
    await waitTitle('新标题');await menu();await remove();
    await p.clickSel('.project-trash');await waitTitle('海上日出');
    assert.equal(srv.store.list().length,1);
    await menu();await remove();await p.clickSel('.project-trash');
    await p.waitFor("!!document.querySelector('#sheet.on [data-restore-list]')");
    assert.equal(srv.store.list().length,0);
    await p.clickSel('[data-restore-list]');await p.clickSel('[data-restore="1"]');
    await waitTitle('新标题');
    assert.equal(srv.store.list()[0].slides,1);
    assert.deepEqual(p.errors,[]);
  }finally{await browser.close();}
});
