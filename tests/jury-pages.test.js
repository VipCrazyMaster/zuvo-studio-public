import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {startServer} from '../src/server.js';
import {client} from '../src/client.js';
import {juryCatalog,juryLayout,juryMedia} from '../studio/jury-layout.js';
import {competitionStudy} from '../studio/competition-pages.js';
import {compositionIssues} from '../src/runtime/delivery.js';
import {mediaEvidence} from '../src/runtime/creative.js';
import {validateDeck} from '../src/runtime/deck.js';

const demo={
  title:'按编号核对',highlight:'记录和回执',lead:'用同一次调度的四份材料核对操作',key:'现场确认后再交给下一位',
  brand:'稻尺',theme:'jade',
  items:['航拍','复核','派工','回单'].map(label=>({label,text:'田块编号',note:'对照原片'})),
  rows:[['字段','第一组','第二组'],['初核','现场','影像'],['再核','双人','交叉'],['签收','回单','记录']],
  images:['@unit','@camera','@battery','@panel','@meter'],
  metrics:['收费','贡献','保本'].map(label=>({label,value:'12',formula:'六乘二'})),
  series:[{name:'数量',values:[1,2,3,4]},{name:'测算',values:[-6,0,6,12]}]
};

test('jury pages insert actual material, headings, live data and separate visible elements',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'jury-'));
  const server=await startServer({home,port:0,writeInfo:false});
  t.after(async()=>{await server.close();await fs.promises.rm(home,{recursive:true,force:true,maxRetries:4})});
  const c=client(server.info),actor={kind:'human',id:'studio'};
  await c.create('jury','参考检验');
  await c.apply('jury',{actor,ops:[{op:'set_deck',props:{theme:{competition:true}}}]});
  const {catalog}=await c.components();
  for(const [i,kind] of Object.keys(juryCatalog).entries()){
    assert.ok(catalog[kind]);
    const data={...demo,page:i+1};
    if(kind==='jury-cover')data.images=['@air'];
    if(kind==='jury-ledger')data.rows=[['单项','金额'],['收费','100'],['成本','60'],['费用','20'],['结余','20']];
    await c.addComponent('jury',{actor,id:'c'+i,slide_id:'p'+i,add_slide:true,kind,data});
  }
  const sample=server.store.get('jury'),deck=sample.deck;
  assert.equal(deck.slides.length,8);
  const assets=mediaEvidence(sample);
  for(const s of deck.slides){
    const images=s.elements.filter(e=>e.type==='image');
    assert(images.some(e=>e.role==='evidence'&&assets(e.src)&&assets.origin(e.src)==='generated'));
    assert(s.elements.some(e=>e.type==='text'&&e.motion));
  }
  assert.equal(deck.slides.filter(s=>s.elements.some(e=>e.type==='table')).length,3);
  assert.equal(deck.slides.filter(s=>s.elements.some(e=>e.type==='chart')).length,1);
  const issues=validateDeck(deck).issues.filter(e=>e.level==='error'||['OUT_OF_BOUNDS','TEXT_OVERLAP','TEXT_OVERFLOW'].includes(e.code));
  assert.deepEqual(issues,[]);
  assert.deepEqual(compositionIssues(deck,assets),[]);
});

test('different projects do not inherit rice art or invented numbers and malformed slot data fails closed',()=>{
  assert.throws(()=>juryLayout('jury-focus','x',{...demo,brand:'零件'}),/图片路径/);
  assert.throws(()=>juryLayout('jury-compare','x',{...demo,rows:[]}),/表格/);
  assert.throws(()=>juryLayout('jury-proof','x',{...demo,images:['../a.png','@air']}),/图片路径/);
  const els=juryLayout('jury-process','x',{...demo,animate:false,brand:'工坊',images:['a','b','c','d'].map(n=>'assets/'+n+'.png')});
  assert(!els.some(e=>e.motion||Object.values(juryMedia).includes(e.src)||e.text==='稻尺'));
  const pages=competitionStudy().pages;
  assert(pages.some(p=>p.elements.some(e=>e.type==='chart')));
  assert(pages.some(p=>p.elements.filter(e=>e.type==='image'&&e.crop).length>=4));
});

test('Studio preview keeps the entire stage at native size including the right and bottom edges',async t=>{
  const {findChrome}=await import('../src/render/screenshot.js');
  if(!findChrome())return t.skip('Chromium unavailable');
  const {encodePng}=await import('../src/components/png.js');
  const {comparePng}=await import('../src/export/compare-png.js');
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'jury-viewport-'));
  const server=await startServer({home,port:0,writeInfo:false});
  t.after(async()=>{await server.close();await fs.promises.rm(home,{recursive:true,force:true,maxRetries:4})});
  const c=client(server.info);
  await c.create('viewport','boundaries');
  const targets=[['right',1210,0,70,720,'0000FF'],['bottom',0,540,1280,180,'FF0000']];
  await c.apply('viewport',{actor:{kind:'human',id:'studio'},ops:[
    {op:'add_slide',slide_id:'canvas',background:'FFFFFF'},
    ...targets.map(([id,x,y,w,h,fill])=>({op:'add_element',slide_id:'canvas',element:{id,type:'shape',shape:'rect',x,y,w,h,fill}}))]});
  const png=await c.render('viewport','canvas');
  assert.equal(png.readUInt32BE(16),1280);
  assert.equal(png.readUInt32BE(20),720);
  const expected=encodePng(1280,720,(x,y)=>y>=540?[255,0,0,255]:x>=1210?[0,0,255,255]:[255,255,255,255]);
  assert.ok(comparePng(expected,png).changedFraction<.005);
  await c.apply('viewport',{actor:{kind:'human',id:'studio'},ops:[{
    op:'add_element',slide_id:'canvas',element:{id:'squeezed',type:'table',x:30,y:612,w:1000,h:92,
      fontSize:17,rows:[['流程','记录'],['检查','复验'],['回执','完成'],['汇总','通过']]}
  }]});
  const review=await c.visualReview('viewport',{slides:['canvas']});
  assert.ok(review.pages[0].issues.some(v=>v.code==='TABLE_OVERFLOW'&&v.element_id==='squeezed'));
});
