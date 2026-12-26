import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import {newDeck,applyBatch,validateDeck} from '../src/runtime/deck.js';
import {pitchReview} from '../studio/visual-review.js';
import {tableCell} from '../studio/table-style.js';
import {exportPptx} from '../src/export/pptx.js';

test('native presentation tables keep values and emphasis as editable cells',async()=>{
  const table={type:'table',x:120,y:180,w:1000,h:300,headerFill:'156459',colW:[300,350,350],
    rows:[['方案','A','B'],['成本','6','5'],['耗时','3','6']]};
  const make=props=>applyBatch(newDeck({id:'data'}),{actor:{kind:'human',id:'studio'},ops:[
    {op:'add_slide',slide_id:'s'},{op:'add_element',slide_id:'s',element:{...table,id:'t',...props}}]}).deck;
  assert.throws(()=>make({tableStyle:'unknown'}),/table style/);
  assert.throws(()=>make({emphasisColumn:-1}),/zero-based/);
  for(const tableStyle of ['grid','rules','bands','comparison']){
    const deck=make({tableStyle,emphasisColumn:1});
    const element=deck.slides[0].elements[0];
    const cell=tableCell(element,deck.theme,1,1);
    if(tableStyle==='grid')assert.equal(cell,null);
    if(tableStyle==='comparison')assert(cell.bold && cell.background!=='FFFFFF');
    const zip=await JSZip.loadAsync(await exportPptx(deck));
    const xml=await zip.file('ppt/slides/slide1.xml').async('string');
    assert.match(xml,/<a:tbl>/);
    assert.equal((xml.match(/<a:tc>/g)||[]).length,9);
    assert.match(xml,/成本/);
    if(tableStyle==='comparison')assert.ok(xml.includes(cell.background));
  }
});

test('pitch review flags repeated conclusion bars or photo grids and leaves ordinary navigation alone',()=>{
  const deck=newDeck({id:'article'});
  deck.slides=[0,1,2,3].map(i=>({id:'p'+i,elements:[
    {id:'bar'+i,type:'shape',shape:'rect',x:0,y:630,w:1280,h:90,fill:'175C5D'},
    {id:'t'+i,type:'text',x:60,y:644,w:920,h:55,fontSize:24,text:'把各个小组的结果都写在这里'},
    {id:'i'+i,type:'image',src:'assets/p'+i+'.jpg',x:16,y:92,w:630,h:420}
  ]}));
  assert.deepEqual(pitchReview(deck),[]);
  deck.theme.competition=true;
  const codes=validateDeck(deck).issues.map(i=>i.code);
  assert.ok(codes.includes('PITCH_FOOTER')&&codes.includes('PITCH_IMAGE_GRID'));
  for(const s of deck.slides){s.elements[1].text='03 / 16';s.elements[2].layer='background'}
  assert.deepEqual(pitchReview(deck),[]);
});

import {buildPitch,pitchCatalog} from '../src/components/pitch.js';
import {compositionIssues} from '../src/runtime/delivery.js';
import {study,reviewStatus} from '../src/bridge/dsh-pitch.js';

test('pitch builders pass the real layout review and do not count a duplicated proof photo twice',()=>{
  const data={title:'派工顺序',subtitle:'同一季两块田对照',image:'assets/rice.png',
    images:['a','b','c','d'].map(k=>'assets/'+k+'.jpg'),labels:['运送','清点','签收','复核'],
    details:['第一组操作','第二组操作','第三组操作','第四组操作'],value:'600',unit:'件',formula:'200 × 3',
    note:'按每一块田复核',rows:[['动作','第一组','第二组'],['巡田','是','是'],['收获','是','否'],['核验','是','是']]};
  for(const kind of Object.keys(pitchCatalog)){
    const input=kind==='pitch-test'?{...data,rows:data.rows.slice(0,3)}:data;
    const elements=buildPitch(kind,'case',input);
    const deck={theme:{competition:true},slides:[{elements}]};
    assert.deepEqual(compositionIssues(deck),[],kind);
    assert.ok(elements.some(e=>e.motion));
    if(kind==='pitch-test'){
      for(const e of elements.filter(e=>e.type==='image'))e.src='assets/a.jpg';
      assert.ok(compositionIssues(deck).some(e=>e.code==='VISUAL_TOO_SMALL'));
    }
  }
});
test('the private desktop bridge rejects invalid page numbers, tampered returns and missing review passes',async()=>{
  const reject=()=>assert.fail('must not fetch');
  for(const page of [0,'3',40,1.5,'../deck'])await assert.rejects(study(null,{page},false,reject),/39/);
  await assert.rejects(study(null,{},true,reject),/本机/);
  await assert.rejects(study(null,{},false,async()=>new Response('[]')),/校验/);
  const project={deck:{slides:[{id:'p3'}],revision:6},history:{items:[{job_id:'job',slides:['p3'],revision:6}]}};
  const turn={job:'job',pitch:true,renders:new Map([['p3',4]])};
  assert.equal(reviewStatus(project,turn).length,2);
  turn.renders.set('p3',6);
  assert.equal(reviewStatus(project,turn).length,1);
  turn.validated=6;
  assert.deepEqual(reviewStatus(project,turn),[]);
});
