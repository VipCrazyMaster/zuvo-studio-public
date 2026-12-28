import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../src/server.js';
import {TemplateLibrary} from '../src/hub/library.js';
import {createPreset} from '../src/hub/presets.js';
import {digest,pack,unpack,replay,sceneOf,user} from '../src/hub/codec.js';
import {instantiate} from '../src/hub/template.js';
import {newDeck} from '../src/runtime/deck.js';
import {Store} from '../src/runtime/store.js';
import {launchBrowser} from './helpers/browser.js';

const base={primary:'04324A',accent:'AC4020',text:'192A32',muted:'395661',background:'F9F6F0'};
function template(swatches={}){
  const {template:t}=createPreset({kind:'font',name:'山色',style:{fontFace:'Arial'}});
  t.scene.theme.colors={...base,...swatches};
  t.manifest.palette=Array.from(new Set([...Object.values(t.scene.theme.colors),...t.manifest.palette]));
  t.preview.digest=digest(t.scene);
  return t;
}
function workspace(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'zuvo-template-compat-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:5}));
  return home;
}

test('old palettes retain exactly their original swatches, objects and package digest on replay and fresh use',()=>{
  for(const extra of [{},{jade:'185046',onAccent:'EEEACE',ink:'08151C'},{ink:'ABCDEF',bg:'445566',accent2:'123456'}]){
    const t=template(extra),bytes=pack(t),checked=unpack(bytes);
    const result=replay(checked.scene,checked.workflow.steps,checked.workflow.phases);
    assert.deepEqual(sceneOf(result.deck),t.scene);
    assert.deepEqual(instantiate(checked,{},newDeck({id:'blank'})).preview.theme,t.scene.theme);
    assert.deepEqual(pack(checked),bytes);
    const v1=structuredClone(t);v1.version=1;v1.fields=v1.variables;delete v1.variables;
    assert.deepEqual(unpack(pack(v1)),t);
  }
});

test('palette compatibility does not waive the package, preview, workflow, palette or exact replay checks',()=>{
  const t=template({jade:'005A54'});
  const changed=JSON.parse(pack(t));changed.template.manifest.name='Altered';
  assert.throws(()=>unpack(Buffer.from(JSON.stringify(changed))),/模板指纹不匹配/);
  const stale=structuredClone(t);stale.scene.theme.colors.jade='345678';
  assert.throws(()=>unpack(pack(stale)),/预览指纹不一致/);
  for(const mutate of [
    ...Object.keys(base).map(key=>x=>delete x.scene.theme.colors[key]),
    x=>x.scene.theme.colors.jade=null,
    x=>x.scene.theme.colors.jade='not-a-color',
    x=>x.workflow.steps[0].slide='s99',
    x=>x.scene.slides[0].elements[0].onclick='alert()',
  ]){
    const q=structuredClone(t);mutate(q);q.preview.digest=digest(q.scene);
    assert.throws(()=>unpack(pack(q)));
  }
  // These valid hex strings normalize to uppercase at runtime. The saved
  // snapshot must still compare exactly, both in the palette and on objects.
  for(const field of [x=>x.scene.theme.colors.jade='abcdef',x=>x.scene.slides[0].elements[0].color='abcdef']){
    const q=structuredClone(t);field(q);q.preview.digest=digest(q.scene);
    assert.throws(()=>unpack(pack(q)),/重放后页面结构不一致/);
  }
});

test('a template insertion undoes and redoes as one gesture after reopening, with per-object history still available',t=>{
  const home=workspace(t),root=path.join(home,'projects'),store=new Store(root),lib=new TemplateLibrary(home,store);
  const id=lib.import(pack(template({brand:'882211'}))).id;
  const doc=store.create({id:'existing'});
  doc.apply({actor:user,ops:[{op:'set_deck',props:{theme:{colors:{brand:'E6FEE4',faint:'445566'}}}},{op:'add_slide',slide_id:'first'},{op:'add_slide',slide_id:'last'}]});
  const before=structuredClone(doc.deck);
  const result=lib.use(id,{project:doc.id,revision:before.revision,index:1});
  assert.deepEqual(doc.deck.theme,before.theme);
  assert.equal(doc.deck.slides.length,3);
  const tx='r'+result.revision;
  assert.equal(doc.previewRevert({tx_ids:[tx]}).parts.length,3);
  const p=new Store(root).get(doc.id);
  p.undo(user,{single:true});
  assert.deepEqual(p.deck.slides,before.slides);
  assert.deepEqual(p.deck.theme,before.theme);
  assert.deepEqual(p.history.items.at(-1).reverts,[tx]);
  p.redo(user);
  assert.equal(p.deck.slides[1].elements.length,2);
  p.undo(user,{single:true});
  assert.deepEqual(p.deck.slides,before.slides);
  const fresh=store.get(lib.use(id,{create:true}).project);
  fresh.undo(user,{single:true});
  assert.deepEqual(fresh.deck.slides,[]);
  assert.deepEqual(fresh.deck.theme,newDeck({id:'blank'}).theme);
  const into=store.create({id:'component'});
  into.apply({actor:user,ops:[{op:'add_slide',slide_id:'s'}]});
  lib.use(id,{project:into.id,revision:into.deck.revision,into:'s'});
  assert.equal(into.deck.slides[0].elements.length,2);
  into.undo(user,{single:true});
  assert.equal(into.deck.slides[0].elements.length,0);
  // The same summary and untrusted fields on a normal batch do not opt in.
  into.apply({actor:user,summary:'插入模板 山色',templateInsert:true,template_insert:true,
    ops:['a','b'].map(id=>({op:'add_element',slide_id:'s',element:{id,type:'text',text:id,x:100,y:100,w:100,h:42}}))});
  into.undo(user,{single:true});
  assert.deepEqual(into.deck.slides[0].elements.map(e=>e.id),['a']);
});

test('a failed local preview reports the validation error and retries the same thumbnail and reader', {timeout:50000},async t=>{
  const browser=await launchBrowser();
  if(!browser)return t.skip('Chromium unavailable');
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'zuvo-template-reader-'));
  const server=await startServer({home,port:0,writeInfo:false,communityUrl:''});
  t.after(async()=>{await browser.close();await server.close();fs.rmSync(home,{recursive:true,force:true,maxRetries:5});});
  const bytes=pack(template());
  // Simulate a damaged file only in the temporary workspace.
  const {url,token}=server.info;
  const response=await fetch(url+'/api/templates/import',{method:'POST',headers:{
    'x-zppt-client':'studio','x-zppt-token':token,'content-type':'application/octet-stream',origin:url,
  },body:bytes});
  assert.equal(response.status,201);
  const {id}=await response.json();
  const filename=path.join(home,'.zppt','templates',id+'.ztemplate');
  fs.writeFileSync(filename,'corrupt');
  const doc=server.store.create({id:'existing'});
  doc.apply({actor:user,ops:[{op:'add_slide',slide_id:'s'}]});
  const p=browser.page;
  await p.goto(url+'/studio/style.css');
  await p.eval("localStorage.setItem('zppt.guide.seen','1');localStorage.setItem('zppt.tour.offered','1');localStorage.setItem('zuvo.ui.language','zh-CN')");
  await p.goto(url+'/?project=existing');
  await p.waitFor("(async()=>{window.S=(await import('/studio/core.js')).S;return !!S.connected})()");
  await p.clickSel('#hubBtn');
  await p.waitFor("document.querySelector('[data-hb=retryLocal]') && document.querySelector('.hb-file [data-failed]')");
  assert.match(await p.eval("document.querySelector('.hb-reader-bottom [role=alert]').textContent"),/校验失败/);
  assert.equal(await p.eval("!!document.querySelector('[data-hb=quickUse]')"),false);
  fs.writeFileSync(filename,bytes);
  await p.clickSel('[data-hb=retryLocal]');
  await p.waitFor("document.querySelector('.hb-file .zp-stage') && document.querySelector('.hb-proof .zp-el') && document.querySelector('[data-hb=quickUse]')");
  assert.equal(await p.eval("!!document.querySelector('.hb-file [data-failed],.hb-reader-bottom [role=alert]')"),false);
  await p.clickSel('[data-hb=info]');
  await p.waitFor("document.querySelector('.hb-film')?.contentDocument?.querySelector('#stage .zp-el')");
  assert.deepEqual(p.errors,[]);
});
