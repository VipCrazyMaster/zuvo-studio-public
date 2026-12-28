import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.js';
import { client } from '../src/client.js';
import { newDeck, applyBatch, validateDeck, typographyIssues } from '../src/runtime/deck.js';
import { DIRECTIONS, themeFor } from '../src/components/directions.js';
import { buildPart, parts } from '../studio/static-parts/kit.js';
import { catalogOps } from '../src/components/parts.js';
import { bundledFaces } from '../studio/typefaces/catalog.js';

const actor = {kind:'agent',id:'author'}, human = {kind:'human',id:'studio'};
const base = 'base.layered-page-foundation';
async function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'zuvo-draft-'));
  const server = await startServer({home,port:0,writeInfo:false});
  t.after(async()=>{await server.close(); await fs.promises.rm(home,{recursive:true,force:true,maxRetries:4});});
  const api = client(server.info);
  const project = server.store.create({id:'book',title:'Book'});
  const recipes = (await api.loadRecipes([base],actor)).recipes;
  return {api,project,recipes};
}
const add = (slide_id,id,fields={}) => ({op:'add_element',slide_id,element:{
  id,type:'text',x:80,y:80,w:480,h:96,fontSize:24,text:'校验',textRole:'heading',...fields,
}});

test('display text uses the actual advances, run sizes and ink, preserving real overflow', async t=>{
  const {api,project}=await fixture(t);
  const file=bundledFaces.find(f=>f.face==='Bebas Neue').file;
  const local=project.workspaceFonts.save(fs.readFileSync(path.join('studio/typefaces',file)));
  assert.notEqual(local.face,'Bebas Neue');
  const type=themeFor('track').type;
  type.numeral.face=local.face;
  const large={text:'2026',textRole:'numeral',fontSize:160,w:264,h:138,valign:'middle',padding:0,letterSpacing:2};
  project.apply({actor:human,ops:[
    {op:'set_deck',props:{theme:{type}}},{op:'add_slide',slide_id:'s'},
    add('s','number',large),
    add('s','runs',{...large,y:240,w:306,text:'2026年',runs:[{text:'2026',fontFace:'Bebas Neue'},{text:'年',fontSize:36,fontFace:'Ma Shan Zheng'}]}),
    add('s','wrap',{...large,y:400,w:218}),
    add('s','short',{...large,y:565,h:84}),
  ]});
  const overflow=async()=>(await api.validate('book')).issues.filter(i=>i.code==='TEXT_OVERFLOW').map(i=>i.element_id);
  assert.deepEqual(await overflow(),['wrap','short']);
  project.apply({actor:human,ops:[{op:'update_element',element_id:'number',props:{letterSpacing:10}}]});
  assert.deepEqual(await overflow(),['number','wrap','short']);
});

test('direction palettes include all roles, merge custom inks and undo exactly',()=>{
  for (const [id,dir] of Object.entries(DIRECTIONS)) {
    const {colors}=themeFor(id);
    for (const [key,value] of Object.entries(dir.c))assert.equal(colors[key],value,id+' '+key);
  }
  const before=newDeck();
  const r=applyBatch(before,{actor:human,ops:[{op:'set_deck',props:{theme:{colors:{text:'#123abc',brand:'445566'}}}}]});
  const c=r.deck.theme.colors;
  assert.equal(c.ink,'123ABC');
  assert.equal(c.brand,'445566');
  assert.equal(c.onAccent,before.theme.colors.onAccent);
  assert.deepEqual(applyBatch(r.deck,{actor:human,ops:r.inverse}).deck.theme,before.theme);
  assert.throws(()=>applyBatch(before,{actor:human,ops:[{op:'set_deck',props:{theme:{colors:{ink:'no'}}}}]}),/hex/);
  const deck={...r.deck,theme:{...r.deck.theme,type:themeFor('track').type},slides:[{id:'s',elements:[
    {id:'a',text:'AB',textRole:'heading',color:'123456',runs:[{text:'A',color:c.brand},{text:'B',color:c.accentInk}]}
  ]}]};
  assert.deepEqual(typographyIssues(deck),[]);
  deck.slides[0].elements[0].runs[1].color='FA321D';
  assert.match(typographyIssues(deck)[0].message,/FA321D/);
});

test('part overlays inherit the palette, honour overrides and scale their native members',()=>{
  const options={x:12,y:16,ink:'112233',accent:'BB3355'};
  const tag=buildPart('part-tag','tag',{...options,h:34});
  assert.deepEqual(tag,buildPart('part-tag','tag',{...options,scale:.5}));
  assert.deepEqual(tag,buildPart('part-tag','tag',{...options,w:230,h:34}));
  const title=tag.find(e=>e.text);
  assert.equal(title.fontSize,16.5);
  assert.equal(title.letterSpacing,2);
  assert.equal(title.color,options.ink);
  assert.equal(tag[1].lineColor,options.accent);
  assert.equal(tag[1].lineWidth,.9);
  assert.equal(tag[1].fill.stops[0].color,options.accent);
  const check=buildPart('part-check','check',options).find(e=>e.runs);
  assert.deepEqual(check.runs.map(r=>r.color),[options.ink,options.accent]);
  assert.throws(()=>buildPart('part-tag','tag',{scale:0}));
  assert.throws(()=>buildPart('part-tag','tag',{scale:2,w:120}));
  assert.throws(()=>buildPart('part-step','edge',{h:700}));
  for (const name of ['bench-white','deep-field','ink-scroll']) {
    const deck={...newDeck(),theme:themeFor(name)};
    for (const kind of Object.keys(parts)) {
      const id='unit'+deck.slides.length;
      const ops=catalogOps(kind,kind,{id,deck,inherit:true,background:false});
      assert.ok(ops.every(o=>o.op==='add_element' && o.element.group===id));
      deck.slides.push({id:kind,elements:ops.map(o=>o.element)});
    }
    const issues=validateDeck(deck).issues.filter(i=>['LOW_CONTRAST','TEXT_OVERFLOW','TEXT_OVERLAP'].includes(i.code));
    assert.deepEqual(issues,[],name);
  }
});

test('closed recipe rechecks read the live revision without rewriting history or allowing new writes',async t=>{
  const {project,recipes}=await fixture(t);
  const {plan_id}=project.designPlan({task:'new_slides',recipes,static:true},actor);
  project.apply({actor,plan_id,ops:[{op:'add_slide',slide_id:'s'},add('s','title')]});
  const use={plan_id,recipe_id:base,slide_ids:['s']};
  project.recordRecipeUse(use,actor);
  project.recordRecipeUse({plan_id,recipe_id:base,element_ids:['title']},actor);
  assert.ok(project.verifyRecipeUse({plan_id},actor).applications.every(a=>a.verified));
  project.apply({actor:human,ops:[add('s','detail',{y:220})]});
  assert.ok(project.design.get(plan_id).applications.every(a=>!a.verified));
  const closed=project.closeDesignPlan({plan_id},actor);
  assert.equal(closed.status,'closed');
  assert.ok(closed.applications.every(a=>a.verified && a.verify.revision===project.deck.revision));
  const historical = fs.readFileSync(project.design.file,'utf8');
  project.apply({actor:human,ops:[{op:'delete_slide',slide_id:'s'}]});
  const seq=project.deck.seq;
  const current=project.verifyRecipeUse({plan_id},actor);
  assert.equal(current.read_only,true);
  assert.equal(current.status,'closed');
  assert.equal(current.verified_revision,project.deck.revision);
  assert.ok(current.applications.every(a=>!a.verified && a.verify.reasons.length));
  assert.equal(project.deck.seq,seq);
  assert.equal(fs.readFileSync(project.design.file,'utf8'),historical);
  assert.ok(project.designPlans()[0].applications.every(a=>a.verified));
  for (const who of [{kind:'agent',id:'other'},{kind:'agent'},{kind:'human',id:actor.id},undefined])
    assert.throws(()=>project.verifyRecipeUse({plan_id},who),e=>e.code==='FORBIDDEN');
  assert.throws(()=>project.recordRecipeUse(use,actor),e=>e.code==='PLAN_CLOSED');
  assert.throws(()=>project.apply({actor,plan_id,ops:[{op:'add_slide',slide_id:'other'}]}),e=>e.code==='PLAN_CLOSED');
  assert.throws(()=>project.closeDesignPlan({plan_id},actor),e=>e.code==='PLAN_CLOSED');
});

test('a deck-wide lease does not import unrelated pages into the animation checks',async t=>{
  const {api,project,recipes}=await fixture(t);
  const ids=['a','b','c','d'];
  project.apply({actor:human,ops:ids.flatMap(id=>[
    {op:'add_slide',slide_id:id},add(id,id+'text',{motion:{effect:'fade'}}),
  ])});
  assert.ok(validateDeck(project.deck).issues.some(i=>i.code==='FADE_ONLY'));
  const {id:job_id}=await api.createJob('book',{scope_kind:'deck',instruction:'只用图形，调整第一页的位置'});
  await api.next('book',actor.id,actor.id,1);
  const motion_plan={slides:[{page:1,beat:'标题淡入',layers:['subject']}]};
  const {plan_id}=await api.designPlan('book',{actor,job_id,task:'visual_polish',recipes,motion_plan});
  await api.apply('book',{actor,job_id,ops:[{op:'update_element',element_id:'atext',props:{x:160}}]});
  await api.recordRecipeUse('book',{actor,plan_id,recipe_id:base,slide_ids:['a']});
  const review=(await api.validate('book')).creation.find(row=>row.job_id===job_id);
  assert.deepEqual(review.issues,[]);
  assert.equal((await api.updateJob('book',job_id,{status:'completed',agent_id:actor.id})).status,'completed');
});

for (const jobMode of [false,true]) test((jobMode?'job completion':'plan close')+' reports exactly the authored draft checks shown by validate',async t=>{
  const {api,project,recipes}=await fixture(t);
  project.apply({actor:human,ops:[
    {op:'set_deck',props:{theme:themeFor('bench-white')}},{op:'add_slide',slide_id:'old'},
    add('old','legacy',{color:'EEEEEE',fontFace:'SimSun'}),
    add('old','caption',{y:240,textRole:'body',fontFace:'Arial',fontSize:44}),
  ]});
  const ctx={actor};
  const instruction='静态演示，只用图形，统一用黑体';
  if(jobMode){
    ctx.job_id=(await api.createJob('book',{scope_kind:'deck',instruction})).id;
    await api.next('book',actor.id,actor.id,1);
  }
  const {plan_id}=await api.designPlan('book',{...ctx,task:'new_deck',static:true,recipes,intent:instruction});
  ctx.plan_id=plan_id;
  const apply=ops=>api.apply('book',{...ctx,ops});
  const done=()=>jobMode?api.updateJob('book',ctx.job_id,{status:'completed',agent_id:actor.id}):api.closeDesignPlan('book',ctx);
  await apply([{op:'add_slide',slide_id:'draft'},add('draft','title',{color:'E2E2E2'}),add('draft','copy',{y:230,textRole:'body'})]);
  for(const [i,kind] of ['part-arrow','part-chevrons'].entries())
    await api.addComponent('book',{...ctx,id:'g'+i,kind,slide_id:'draft',data:{x:200+i*200,y:420},background:false});
  await api.recordRecipeUse('book',{actor,plan_id,recipe_id:base,slide_ids:['draft']});
  const review=async()=>(await api.validate('book')).creation.find(row=>row.plan_id===plan_id);
  const first=await review();
  assert.equal(first.ready,false);
  assert.ok(first.issues.every(i=>i.slide_id==='draft'));
  assert.deepEqual(first.issues.map(i=>i.code).sort(),['LOW_CONTRAST','TYPE_COLOR','TYPE_HIERARCHY']);
  await assert.rejects(done(),e=>{
    assert.equal(e.info.code,'QUALITY_GATE');
    assert.deepEqual(e.info.issues,first.issues);
    return true;
  });
  await apply([{op:'update_element',element_id:'title',props:{fontSize:48,color:project.deck.theme.colors.text}}]);
  assert.equal((await review()).ready,true);
  assert.equal((await done()).status,jobMode?'completed':'closed');
  const receipt=await api.verifyRecipeUse('book',{actor,plan_id});
  assert.equal(receipt.read_only,true);
  assert.equal(receipt.applications[0].verified,true);
});
