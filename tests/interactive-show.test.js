import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import JSZip from 'jszip';
import {newDeck,applyBatch} from '../src/runtime/deck.js';
import {startServer} from '../src/server.js';
import {exportPptx} from '../src/export/pptx.js';
import {offlineHtml} from '../src/export/offline.js';
import {inspectInteraction} from '../src/export/interactive-package.js';
import {interactionPlan} from '../src/export/interaction.js';
import {defaults,scenarioConfig,profitAt} from '../studio/scenario.js';
import {filmOps} from '../studio/film.js';
import {launchBrowser} from './helpers/browser.js';

const actor={kind:'human',id:'studio'};
const base={op:'add_slide',slide_id:'a'};
const elem={id:'s1',type:'shape',shape:'rect',scenario:defaults,x:220,y:120,w:620,h:460,fill:'0C2131'};
const insert=element=>({op:'add_element',slide_id:'a',element});
const example=()=>applyBatch(newDeck({id:'test'}),{actor,ops:[base,insert(elem),
  {op:'add_slide',slide_id:'b'},insert({type:'shape',id:'next',x:30,y:50,w:140,h:50,text:'下一页',link:{slide:'b'}})]}).deck;

test('profit controls calculate in cents and handle losses, zero and invalid settings',()=>{
  assert.deepEqual(profitAt(defaults),{profit:35000,revenue:128000,total:93000,growth:25,margin:27.34});
  assert.equal(profitAt({...defaults,price:120}).profit,27000);
  assert.equal(profitAt({...defaults,price:120}).growth,-3.57);
  assert.equal(profitAt({...defaults,price:0}).margin,null);
  assert.equal(profitAt({...defaults,baseline:0}).growth,null);
  assert.equal(profitAt({...defaults,price:.2,cost:.1,units:3,fixed:0}).profit,.3);
  for(const v of [{units:-1},{price:Infinity},{price:271},{fixed:0.001},{script:'alert(1)'},{kind:'html'}])
    assert.throws(()=>scenarioConfig({...defaults,...v}));
  for(const v of [{w:20},{rot:30},{scenario:{...defaults,run:'bad'}},{link:{slide:'a'}}])
    assert.throws(()=>applyBatch(newDeck({id:'test'}),{actor,ops:[base,insert({...elem,...v})]}));
});

test('an embedded control round trips with the offline runtime and checks actual PowerPoint links',async()=>{
  const d=example(),html=offlineHtml(d),ppt=await exportPptx(d);
  const plan=await inspectInteraction(ppt,html,d);
  assert.equal(plan.links[0].to,2); assert.equal(plan.widgets.length,1);
  const zip=await JSZip.loadAsync(ppt);
  assert.equal(Object.keys(zip.files).some(k=>/vbaProject|activeX/i.test(k)),false);
  assert.match(await zip.file('ppt/slides/slide1.xml').async('string'),/35,000/);
  const file='ppt/slides/_rels/slide1.xml.rels';
  zip.file(file,(await zip.file(file).async('string')).replace('slide2.xml','slide1.xml'));
  await assert.rejects(inspectInteraction(await zip.generateAsync({type:'nodebuffer'}),html,d),/跳转/);
  d.slides[0].elements[1].x=320;d.slides[0].elements[1].y=300;
  assert.throws(()=>interactionPlan(d),/重叠|盖/);
});

test('a film scene replaces the background and leaves authored content in one undoable batch',()=>{
  const d=applyBatch(newDeck({id:'film'}),{actor,ops:[base,insert({type:'text',text:'保留',x:16,y:12,w:160,h:40,id:'keep'})]}).deck;
  const args={id:'filmA',src:'assets/clip.mp4',poster:'assets/thumb.jpg',aspect:16/9,title:'潮起',line:'船行',delay:800};
  const changed=applyBatch(d,{actor,ops:filmOps({...args,slide:d.slides[0]})});
  const page=changed.deck.slides[0];
  assert.deepEqual(page.elements.map(e=>e.type),['video','shape','text','shape','shape','shape','text','text']);
  assert.equal(page.elements[0].layer,'background');assert.equal(page.elements.at(-1).motion.delay,1330);
  const next=applyBatch(changed.deck,{actor,ops:filmOps({...args,id:'filmB',slide:page})});
  assert.equal(next.deck.slides[0].elements.filter(e=>e.type==='video').length,1);
  assert.equal(next.deck.slides[0].elements[2].text,'保留');
});

async function setup(t){
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'zuvo-experience-'));
 const srv=await startServer({port:0,writeInfo:false,home});
 const project=srv.store.create({id:'demo',title:'试算'});
 project.apply({actor,ops:[base]});
 t.after(async()=>{await srv.close();await fs.promises.rm(home,{recursive:true,force:true,maxRetries:5})});
 return {home,project,srv};
}
async function edit(t,srv){
 const b=await launchBrowser();if(!b){t.skip('Chromium unavailable');return}
 t.after(()=>b.close());const p=b.page;
 await p.goto(srv.info.url+'/studio/style.css');
 await p.eval("localStorage.setItem('zppt.guide.seen','1');localStorage.setItem('zppt.tour.offered','1')");
 await p.goto(srv.info.url+'/?project=demo');
 await p.waitFor("document.querySelector('[data-ins=interactive]')?.offsetWidth");
 return p;
}
test('full-screen film editor captures a poster, exports actual video and plays in the background',{timeout:50000},async t=>{
 const {srv,project}=await setup(t);const p=await edit(t,srv);if(!p)return;
 const clip=fileURLToPath(new URL('../previews/showcase/m-404658f77e26ad.mp4',import.meta.url));
 await p.interceptFiles([clip]);
 await p.clickSel('[data-ins=video]');
 await p.clickSel('#menu .menu-item');
 await p.waitFor("document.querySelector('#saveFilm:enabled')?.offsetWidth");
 await p.clickSel('[name=heading]');await p.type('船行');
 await p.clickSel('#saveFilm');
 await p.waitFor("document.querySelector('#stage video')?.readyState>=2");
 for(let i=0;i<50&&project.deck.revision===1;i++)await wait(50);
 const page=project.deck.slides[0];
 assert.equal(page.elements[0].muted,true);
 assert.ok(page.elements[0].loop);
 assert.equal(page.elements.find(e=>e.role==='filmTitle').text,'船行');
 assert.ok(project.resolveAsset(page.elements[0].poster));
 const zip=await JSZip.loadAsync(await exportPptx(project.deck,{resolveAsset:s=>project.resolveAsset(s)}));
 assert.ok(Object.keys(zip.files).some(k=>k.endsWith('.mp4')));
 const xml=await zip.file('ppt/slides/slide1.xml').async('text');
 assert.match(xml,/playFrom\(0(?:\.0+)?\)/);assert.match(xml,/p:video/);assert.match(xml,/repeatCount="indefinite"/);
 await p.goto(srv.info.url+'/present?project=demo');
 await p.waitFor("document.querySelector('#stage video')?.currentTime>0.35");
 assert.deepEqual(p.errors,[]);
});

test('Studio edits initial parameters, the exported HTML lets a real drag change profit without advancing',{timeout:45000},async t=>{
 const {srv,project,home}=await setup(t);const p=await edit(t,srv);if(!p)return;
 await p.clickSel('[data-ins=interactive]');await p.clickSel('#menu .menu-item');
 await p.waitFor("document.querySelector('#saveScenario')?.offsetWidth");
 await p.eval("document.querySelector('[name=price]').value=120;document.querySelector('[name=price]').dispatchEvent(new Event('input',{bubbles:true}))");
 assert.equal(await p.eval("document.querySelector('.sc-preview [data-profit]').textContent"),'¥27,000');
 await p.clickSel('#saveScenario');
 await p.waitFor("document.querySelector('#stage [data-scenario]')?.offsetWidth");
 for(let i=0;i<50&&project.deck.revision===1;i++)await wait(60);
 const deck=structuredClone(project.deck);
 assert.equal(deck.slides[0].elements[0].scenario.price,120);
 deck.slides.push({id:'second',elements:[]});
 const filename=path.join(home,'show.html');
 fs.writeFileSync(filename,offlineHtml(deck));
 await p.goto(pathToFileURL(filename).href);
 await p.waitFor("document.querySelector('[data-field=price]')?.offsetWidth");
 const range=await p.box('[data-field=price]');
 await p.drag(range.cx,range.cy,range.x+range.w*.84,range.cy);
 assert.ok(await p.eval("JSON.parse(document.querySelector('[data-scenario]').dataset.result).profit>27000"));
 await p.clickSel('[data-reset]');
 assert.equal(await p.eval("document.querySelector('[data-profit]').textContent"),'¥27,000');
 assert.match(await p.eval("document.querySelector('#pos').textContent"),/^1/);
 assert.deepEqual(p.errors,[]);
});


test('footage guide shares the real sources with eligible briefs and respects local assets',async()=>{
 const {resourceChoice,resourcesForJob}=await import('../src/runtime/resource-choice.js');
 const {footageSources,sceneBrief}=await import('../studio/scene-sources.js');
 const {authoringGuidance}=await import('../studio/agent-guidance.js');
 const deck=newDeck({id:'guide'});
 const context=resourcesForJob(deck,{instruction:'用实拍背景演示装配过程'});
 for(const [, , ,url] of footageSources){
  assert.equal(new URL(url).protocol,'https:');
  assert.ok(context.footage.includes(url));
 }
 for(const input of [{instruction:'西湖视频',media:'local'},{instruction:'禁止联网，保留视频'},{instruction:'不用视频'},{instruction:'西湖静态稿'},{instruction:'只改数字'}]){
  assert.equal(resourceChoice(deck,input).footage,undefined);
 }
 assert.match(context.footage,/压缩块/);
 assert.match(context.footage,/指定.*优先.*内置片源.*扩大检索/);
 assert.match(resourcesForJob(deck,{instruction:'交互试算'}).interaction,/重置/);
 assert.equal(resourcesForJob(deck,{instruction:'西湖视频，只用本地附件'}).footage,undefined);
 assert.match(sceneBrief('interactive'),/重置/);
 assert.match(authoringGuidance,/配套放映器/);
});

test('scene guide opens from both menus, with safe external links and no edits',{timeout:40000},async t=>{
 const {srv,project}=await setup(t);const p=await edit(t,srv);if(!p)return;
 const rev=project.deck.revision;
 for(const name of ['video','interactive']){
  await p.clickSel('[data-ins='+name+']');
  await p.eval("Array.from(document.querySelectorAll('#menu .menu-item')).at(-1).click()");
  await p.waitFor("document.querySelector('.sc-guide')?.offsetWidth");
  assert.equal(await p.eval("document.querySelectorAll('.sc-guide [data-brief]').length"),0);
  assert.equal(await p.eval("document.querySelector('.sc-guide [aria-pressed=true]').dataset.topic"),name==='video'?'sources':'interactive');
  await p.clickSel('[data-topic=sources]');
  assert.ok(await p.eval("document.querySelectorAll('.sc-collections a').length>=10 && Array.from(document.querySelectorAll('.sc-guide a')).every(a=>a.protocol==='https:' && a.target==='_blank' && a.rel.includes('noreferrer'))"));
  await p.clickSel('[data-topic=edit]');assert.equal(await p.eval("document.querySelectorAll('.sc-entry').length"),5);
  await p.clickSel('.sc-guide [data-close]');
 }
 assert.equal(project.deck.revision,rev);assert.deepEqual(p.errors,[]);
});

test('film click and keyboard reveal each caption before advancing, including offline playback',{timeout:45000},async t=>{
 const {srv,home,project}=await setup(t);const p=await edit(t,srv);if(!p)return;
 const {filmStops}=await import('../studio/motion.js');
 const clip=fileURLToPath(new URL('../previews/showcase/m-404658f77e26ad.mp4',import.meta.url));
 const movie=project.addAsset('background.mp4',fs.readFileSync(clip));
 const poster=project.addAsset('first.jpg',fs.readFileSync(new URL('../previews/showcase/t025.jpg',import.meta.url)));
 const operations=filmOps({id:'movie',src:movie,poster,slide:project.deck.slides[0],aspect:16/9,look:'plain',shade:0});
 const caption=(id,t)=>insert({type:'text',x:100,y:150,w:300,h:80,fontSize:34,id,text:id,motion:[
  {effect:'fade',trigger:'with',fromStart:true,delay:t,duration:420},
  {effect:'fade-out',trigger:'with',fromStart:true,delay:t+2300,duration:440}
 ]});
 project.apply({actor,ops:[...operations,caption('first',3100),caption('second',6650),{op:'add_slide',slide_id:'b'}]});
 const slide=project.deck.slides[0];
 assert.deepEqual(filmStops(slide),[3520,7070]);
 assert.deepEqual(filmStops({...slide,elements:slide.elements.slice(1)}),[]);
 assert.deepEqual(filmStops({...slide,elements:[...slide.elements,elem]}),[]);
 const html=path.join(home,'test.html');
 fs.writeFileSync(html,offlineHtml(project.deck,s=>project.resolveAsset(s)));
 for(const url of [srv.info.url+'/present?project=demo',pathToFileURL(html).href]){
  await p.goto(url);await p.waitFor("document.querySelector('#stage video')?.currentTime>0.05");
  const visible=id=>"Number(getComputedStyle(document.querySelector('[data-id="+id+"]')).opacity)>.95";
  await p.eval('window.v=document.querySelector("#stage video");void 0');
  await p.clickSel('#stage');
  await wait(310);assert.equal(await p.eval(visible('first')),true);assert.equal(await p.eval(visible('second')),false);
  await p.press('ArrowRight');await wait(330);
  assert.equal(await p.eval(visible('first')),false);assert.equal(await p.eval(visible('second')),true);
  assert.equal(await p.eval("window.v===document.querySelector('#stage video')"),true);
  await p.press(' ');await p.waitFor("document.querySelector('#stage').dataset.slide==='b'");
 }
 assert.deepEqual(p.errors,[]);
});

test('template size policy accepts large silent footage and rejects oversize packages before parsing', async()=>{
 const {MAX_BYTES,unpack,silentMovie}=await import('../src/hub/codec.js');
 const {TEMPLATE_BYTES}=await import('../studio/template-limits.js');
 const {bodyBytes}=await import('../src/hub/community.js');
 assert.equal(MAX_BYTES,100*1024*1024);
 assert.equal(TEMPLATE_BYTES,MAX_BYTES);
 const sample=fs.readFileSync('previews/showcase/m-404658f77e26ad.mp4');
 const spare=Buffer.alloc(10*1024*1024);
 spare.writeUInt32BE(spare.length,0);spare.write('free',4);
 const bigger=Buffer.concat([sample,spare]);
 assert.equal(silentMovie(bigger).bytes.length,bigger.length);
 assert.throws(()=>unpack(Buffer.alloc(MAX_BYTES+1)),/100 MiB/);
 let drained=false;
 await assert.rejects(bodyBytes({headers:{'content-length':MAX_BYTES+1},resume(){drained=true}}),/请求体过大/);
 assert.equal(drained,true);
});

test('reused interactive templates preserve the navigation action and replace private pricing', async t=>{
 const {srv,project}=await setup(t);
 const {client}=await import('../src/client.js');
 const c=client(srv.info);
 const button={id:'jump',type:'shape',shape:'rect',x:15,y:25,w:268,h:68,role:'interactiveNav',text:'试算',link:{slide:'b'}};
 const price=structuredClone(elem);price.scenario={...defaults,price:139};
 project.apply({actor,ops:[{op:'add_slide',slide_id:'b'},insert(button),{op:'add_element',slide_id:'b',element:price}]});
 const built=await c.buildTemplate({project:'demo',scope:'deck',revision:project.deck.revision});
 const made=await c.applyTemplate(built.id,{create:true});
 const {deck}=await c.snapshot(made.project);
 assert.equal(deck.slides[0].elements[0].role,'interactiveNav');
 assert.equal(deck.slides[0].elements[0].link.slide,deck.slides[1].id);
 assert.deepEqual(deck.slides[1].elements[0].scenario,defaults);
});
