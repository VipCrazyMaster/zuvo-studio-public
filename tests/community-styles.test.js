import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {startServer} from '../src/server.js';
import {client} from '../src/client.js';
import {launchBrowser} from './helpers/browser.js';
import {createPreset,presetsOf} from '../src/hub/presets.js';
import {pack,unpack} from '../src/hub/codec.js';
import {chartScene,chartSVG} from '../studio/chart-render.js';
import {example,templateList,chartProblem} from '../studio/chart-model.js';
import {valueEdit} from '../studio/chart-direct.js';
import {TemplateLibrary} from '../src/hub/library.js';
import {coverStyles} from '../studio/cover-type.js';

const out=process.env.ZUVO_TEST_OUTPUT;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
test('60 chart styles preserve native editability, finite data handles and anonymous demo data',()=>{
  for(const choice of templateList()){
    const data=example(choice.chartType,choice.chartTheme);
    const {template}=createPreset({kind:'chart',name:'图表样式',style:{...data,title:'私有标题',
      categories:['未经授权'],series:[{name:'原始数据',values:[9876543]}]}});
    const bytes=pack(template);
    assert.doesNotMatch(bytes.toString(),/原始数据|私有标题|未经授权|9876543/);
    const t=unpack(bytes);
    assert.equal(t.scene.slides[0].elements[0].type,'chart');
    assert.equal(presetsOf(t).chart[0].style.chartTheme,choice.chartTheme);
    assert.ok(!('series' in presetsOf(t).chart[0].style));
    for(const height of [185,410,675]){
      const chart={...data,w:960,h:height};
      const {w,h,handles}=chartScene(chart);
      assert.ok(Math.abs(w/h-960/height)<1e-7);
      assert.equal(handles.length,chart.series.length*chart.categories.length);
      const point=handles[0];
      assert.ok(handles.every(p=>[p.x,p.y,p.dx,p.dy].every(Number.isFinite)));
      const adjusted=valueEdit(chart,point,Math.sign(point.dx)*8,Math.sign(point.dy)*8);
      assert.ok(adjusted);
      assert.equal(chartProblem({...chart,series:adjusted.series}),'');
      assert.notDeepEqual(adjusted.series,chart.series);
      assert.doesNotMatch(chartSVG(chart),/NaN|Infinity|undefined/);
    }
  }
});
test('cover, fonts and charts can be imported from templates with deduplication and durable workspace storage',t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'zuvo-kit-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:4}));
  for(const titleArt of Object.keys(coverStyles)){
    const {template}=createPreset({kind:'cover',name:'标题',style:{titleArt,text:'不要上传',file:'local'}});
    assert.equal(presetsOf(template).cover[0].style.titleArt,titleArt);
    assert.doesNotMatch(JSON.stringify(template),/不要上传/);
  }
  const a=new TemplateLibrary(home,{});
  for(const [kind,style] of [['chart',example('bubble','future')],['font',{fontFace:'Georgia',bodyFace:'Arial',fontSize:60}],['cover',{titleArt:'gold'}]]){
    const kit=a.makePreset({kind,name:'测试样式',style});
    assert.equal(a.importStyles(kit.id,kind).added,kit.counts[kind]);
    assert.equal(a.importStyles(kit.id,kind).added,0);
    assert.ok(new TemplateLibrary(home,{}).listStyles(kind).some(x=>x.template===kit.id));
    assert.throws(()=>a.importStyles(kit.id,'__proto__'));
    const selected=a.listStyles(kind)[0];
    a.forgetStyle(selected.id,kind);
    assert.ok(!a.listStyles(kind).find(s=>s.id===selected.id));
  }
  assert.throws(()=>a.makePreset({kind:'font',name:'危险',style:{fontFace:'https://example.org'}}));
});
test('chart tools: choose size, resize vertically, drag an actual value, undo, import and re-open styles', {timeout:90000},async t=>{
  const browser=await launchBrowser({width:1530,height:960});
  if(!browser)return t.skip('no browser');
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'zuvo-charts-'));
  const s=await startServer({home,port:0,writeInfo:false,communityUrl:''});
  t.after(async()=>{await browser.close();await s.close();fs.rmSync(home,{recursive:true,force:true,maxRetries:5});});
  const p=browser.page,c=client(s.info);
  const wait=sel=>p.waitFor('!!document.querySelector('+JSON.stringify(sel)+')');
  const click=async sel=>{await wait(sel);await p.clickSel(sel);await pause(130)};
  const set=async(sel,v)=>{await p.eval("(()=>{const n=document.querySelector("+JSON.stringify(sel)+");n.value="+JSON.stringify(v)+";n.dispatchEvent(new Event('input',{bubbles:true}));n.dispatchEvent(new Event('change',{bubbles:true}));return true})()")};
  const screenshot=async name=>{if(!out)return;fs.mkdirSync(out,{recursive:true});await pause(150);await p.screenshot(path.join(out,name+'.png'))};
  const api=async(endpoint,b)=>{const res=await fetch(s.info.url+'/api/templates/'+endpoint,{method:'POST',headers:{'x-zppt-token':s.info.token},body:JSON.stringify(b)});assert.ok(res.ok);return res.json()};
  const id='chart-proof';await c.create(id,'图表示例');await c.apply(id,{actor:{kind:'human',id:'studio'},ops:[{op:'add_slide',slide_id:'test'}]});
  await p.goto(s.info.url+'/studio/style.css');
  await p.eval("localStorage.setItem('zppt.guide.seen','1');localStorage.setItem('zppt.tour.offered','1');true");
  await p.goto(s.info.url+'/?project='+id);
  await p.waitFor("(async()=>{window.S=(await import('/studio/core.js')).S;return !!S?.connected})()");
  try{
    await click('[data-ins=chart]');
    assert.equal(await p.eval("document.querySelectorAll('[data-template]').length"),60);
    await screenshot('charts-all');
    await click('[data-template=column-consulting]');
    await set('[data-dim=h]',405);
    await screenshot('chart-sizing');
    await click('[data-ok]');
    await wait('.chart-frame .h-s');
    const chart=async()=>await p.eval("S.store.view().slides[0].elements[0]");
    const first=await chart();assert.equal(first.h,405);
    const drag=async (sel,x,y)=>{const box=await p.box(sel);assert.ok(box);await p.drag(box.cx,box.cy,box.cx+x,box.cy+y);await pause(300);};
    await drag('.chart-frame .h-s',0,36);
    const resized=await chart();
    assert.ok(resized.h>405);assert.equal(resized.w,first.w);
    assert.deepEqual(resized.series,first.series);
    await click('.chart-toggle');await wait('.chart-point');
    await screenshot('chart-direct');
    await drag('.chart-point[data-row="2"]',0,-25);
    const changed=await chart();
    assert.ok(changed.series[0].values[2]>first.series[0].values[2]);
    assert.equal(changed.h,resized.h);
    await p.press('z',{with:['Control']});await pause(400);
    assert.deepEqual((await chart()).series,first.series);
    await p.eval("S.selection=[];true");
    for(const [kind,style]of [['chart',example('radar','future')],['cover',{titleArt:'ink'}],['font',{fontFace:'Microsoft YaHei',bodyFace:'Arial'}]]){
      const receipt=await api('styles/create',{kind,style,name:'导入样式'});
      await api('local/'+receipt.id+'/styles',{kind});
    }
    await click('[data-ins=chart]');await click('[data-collected]');await wait('.chart-gallery [data-template]');await screenshot('chart-collection');
    await click('.chart-gallery [data-template]');assert.equal(await p.eval("document.querySelector('[data-p=chartType]').value"),'radar');
    await click('.chart-close');
    await click('[data-ins=cover]');await wait('[data-ct-presets] option[value="0"]');await set('[data-ct-presets]','0');
    assert.equal(await p.eval("document.querySelector('[data-art=ink]').getAttribute('aria-pressed')"),'true');
    await screenshot('cover-collection');await click('.ct-editor [data-close]');
    await click('[data-ins=font]');await click('[data-filter=kits]');await wait('.font-kit-row');
    await screenshot('font-collection');await click('[data-font-community]');await wait('.hb-login');
    assert.deepEqual(p.errors,[]);
  }catch(e){await screenshot('chart-failed');console.error(p.errors.map(x=>x.slice(0,180)));throw e;}
});


test('a second Studio imports a reviewed chart, lettering and font pairing through an invitation-only community', {skip:!process.getBuiltinModule?.('node:sqlite')},async t=>{
  const {startPilot}=await import('../src/hub/pilot.js');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'style-exchange-'));
  const community=await startPilot({root:path.join(root,'community')});
  const servers=[];
  t.after(async()=>{
    for(const s of servers)await s.close();await community.close();
    fs.rmSync(root,{recursive:true,force:true,maxRetries:4});
  });
  const open=async (name,invite)=>{
    const server=await startServer({home:path.join(root,name),communityUrl:community.url,port:0,writeInfo:false});
    servers.push(server);
    let session='';
    const call=async(route,b={})=>{
      const res=await fetch(server.info.url+'/api/templates/'+route,{method:'POST',
        headers:{'x-zppt-token':server.info.token,'x-hub-session':session,'content-type':'application/json'},body:JSON.stringify(b)});
      const data=await res.json();
      if(!res.ok)throw Error(data.error.message);
      return data;
    };
    const hub=(action,b)=>call('community/'+action,b);
    session=(await hub('register',{name,invite,password:crypto.randomUUID()})).session;
    return {hub,call,client:client(server.info)};
  };
  const a=await open('host',community.ownerCode());
  const b=await open('creator',(await a.hub('invite')).code);
  for(const [kind,category,style] of [['chart','图表',example('bubble','future')],
      ['cover','封面题字',{titleArt:'gold'}],['font','字体搭配',{fontFace:'Georgia',bodyFace:'Arial'}]]){
    const local=await b.call('styles/create',{kind,name:category+'交流',style});
    const {challenge}=await b.hub('review',{template:local.id});
    const item=await b.hub('publish',{challenge,confirm:local.id,grant:true,privacy:true,rights:true,ai:false});
    assert.equal((await a.hub('list',{category})).items.length,0);
    await a.hub('preview',item);
    await a.hub('moderate',{...item,operation:'approve'});
    assert.equal((await a.hub('list',{category})).items.length,1);
    const downloaded=await a.hub('download',item);
    const counts=await a.call('local/'+downloaded.id+'/styles',{kind});
    assert.ok(counts.added>=1);
    const used=await a.client.applyTemplate(downloaded.id,{create:true});
    const el=(await a.client.snapshot(used.project)).deck.slides[0].elements[0];
    assert.equal(el.type,kind==='chart'?'chart':'text');
    if(kind==='cover')assert.equal(el.titleArt,'gold');
    if(kind==='chart')assert.ok(el.series[0].sizes.length);
  }
});
