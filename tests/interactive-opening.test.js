import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {client} from '../src/client.js';
import {startServer} from '../src/server.js';
import {newDeck} from '../src/runtime/deck.js';
import {resourceChoice,resourcesForJob} from '../src/runtime/resource-choice.js';
import {authoringGuidance} from '../studio/agent-guidance.js';
import {designContract} from '../src/runtime/delivery.js';
import {directionReview,openingWarnings} from '../studio/visual-review.js';
import {sceneBrief} from '../studio/scene-sources.js';

const art={id:'night',type:'image',src:'assets/scene.jpg',layer:'background',x:0,y:0,w:1280,h:720};
const marks=Array.from({length:12},(_,i)=>({type:'shape',shape:'rect',id:'bar'+i,x:810+i*6,y:245,w:3,h:19,fill:'FFBB55'}));
const enter={type:'shape',shape:'rect',id:'enter',x:70,y:520,w:235,h:70,fill:'FFBB55',link:{slide:'play',key:'1'}};
const intro={id:'intro',elements:[art,...marks,enter]};
const deck={...newDeck({id:'race'}),slides:[intro,{id:'play',elements:[]}]};

test('cover direction reaches both authoring contracts and interactive style lookups',()=>{
  assert.ok(designContract.includes(authoringGuidance));
  assert.match(authoringGuidance,/缩略图.*前景.*关键笔画/);
  assert.match(sceneBrief('interactive'),/近景.*接听/s);
  assert.match(sceneBrief('interactive',true),/early and settled clicks/);
  for(const instruction of ['做个能玩的太空小游戏','互动式演示','给产品做交互试算']){
    assert.match(resourcesForJob(newDeck(),{instruction,first_draft:true}).interaction,/入场中.*快捷键/);
  }
});

test('an existing interactive cover triggers the right brief without user keywords, including in the API route',()=>{
  const instruction='首页的美观程度就很烂，重新设计';
  const scope={kind:'slide',slide_id:'intro'};
  for(const res of [resourcesForJob(deck,{scope,instruction}),resourceChoice(deck,{instruction,scope}),
    resourcesForJob(deck,{instruction:'重做构图',scope}),resourcesForJob(deck,{instruction,scope:{kind:'slides',slide_ids:['intro']}})]){
    assert.match(res.interaction,/保留原跳转/);
  }
  for(const sc of [{kind:'selection',slide_id:'intro',element_ids:['night']},{kind:'slide',slide_id:'play'},{kind:'slides',slide_ids:['play']}]){
    assert.equal(resourcesForJob(deck,{instruction,scope:sc})?.interaction,undefined);
  }
  for(const s of ['首页只改日期','首页改成静态版','首页去掉所有互动','non-interactive cover','美化封面，不要交互']){
    assert.equal(resourcesForJob(deck,{instruction:s,scope})?.interaction,undefined);
  }
  const noImages=resourceChoice(deck,{instruction:'互动封面只用文字',scope});
  assert.match(noImages.interaction,/无图/);
  assert.doesNotMatch(noImages.interaction,/照片|插画/);
  assert.equal(resourceChoice(newDeck(),{instruction:'为西湖做首页'}).interaction,undefined);
  assert.equal(resourceChoice(deck,{instruction,scope,recipe_id:'motion.cloud-shoulder'}).recipe_id,'motion.cloud-shoulder');
});

test('focus hint is specific to an interactive opening, with no mandatory style or decorative quota',()=>{
  const warning=openingWarnings(intro);
  assert.equal(warning.length,1);assert.equal(warning[0].code,'COVER_FOCUS');
  assert.equal(warning[0].level,'warning');
  const spare={...intro,elements:[art,enter]};
  const prop={...art,id:'tool',src:'assets/tool.png',layer:'foreground',x:480,y:280,w:220,h:220};
  for(const elements of [[art,...marks],spare.elements,[...intro.elements,prop],[...intro.elements,{...prop,type:'table',rows:[['a']]}]]){
    assert.deepEqual(openingWarnings({...intro,elements}),[]);
  }
  assert.ok(directionReview(deck)[0].issues.some(i=>i.code==='COVER_FOCUS'));
  assert.ok(!directionReview({...deck,slides:[deck.slides[1],intro]})[1].issues.some(i=>i.code==='COVER_FOCUS'));
});

test('hit area review distinguishes overlapping controls from hover, shaped links and duplicate labels',()=>{
  const choice={...enter,id:'levels',x:74,opacity:.01,link:{slide:'levels',key:'2'}};
  const review=e=>openingWarnings({...intro,elements:[enter,e]}).map(i=>i.code);
  assert.deepEqual(review(choice),['COVER_HIT_AREA']);
  for(const patch of [{x:315},{link:enter.link},{link:{slide:'levels',on:'hover'}},{shape:'custom'},{rot:33}])
    assert.deepEqual(review({...choice,...patch}),[]);
});

test('Studio job supplies the brief and Agent gets actionable advice before validation without blocking edits',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'zuvo-opening-'));
  const srv=await startServer({home,port:0,writeInfo:false});
  t.after(async()=>{await srv.close();fs.rmSync(home,{recursive:true,force:true,maxRetries:4});});
  const c=client(srv.info),id='opening',actor={kind:'agent',id:'codex'};
  await c.create(id,'演示');
  const {src}=await c.asset(id,'scene.jpg',fs.readFileSync(new URL('../previews/tutorials/tut-b1/assets/bg-dusk-ec9d8d21.jpg',import.meta.url)));
  await c.apply(id,{actor:{kind:'human',id:'studio'},ops:[
    {op:'add_slide',slide_id:'intro'},{op:'add_slide',slide_id:'play'},
    ...[{...art,src},enter].map(element=>({op:'add_element',slide_id:'intro',element}))
  ]});
  const job=await c.createJob(id,{instruction:'美化首页',slide_id:'intro'});
  const {context}=await c.next(id,actor.id,'Codex',1);
  assert.match(context.resources.interaction,/保留原跳转/);
  const recipe='layout.expressive-title';
  const {load_token}=(await c.loadRecipes([recipe],actor)).recipes[0];
  const {plan_id}=await c.designPlan(id,{actor,job_id:job.id,task:'visual_polish',recipes:[{id:recipe,load_token}]});
  const add=elements=>c.apply(id,{actor,job_id:job.id,plan_id,ops:elements.map(element=>({op:'add_element',slide_id:'intro',element}))});
  const result=await add(marks);
  assert.equal(result.cover_warnings[0].code,'COVER_FOCUS');
  const p=srv.store.get(id);
  assert.ok(p.validate({review:true}).issues.some(i=>i.code==='RECIPE_NOT_APPLIED'));
  await c.recordRecipeUse(id,{actor,plan_id,recipe_id:recipe,slide_ids:['intro'],element_ids:marks.map(m=>m.id),note:'沿标题方向布置首屏音量线。'});
  const review=p.validate({review:true});
  assert.ok(review.ok);assert.ok(review.issues.some(i=>i.code==='COVER_FOCUS'));
  assert.equal(p.deliveryIssues().length,0);
  const improved=await add([{...art,src,id:'subject',layer:'foreground',x:620,y:125,w:240,h:240}]);
  assert.equal(improved.cover_warnings,undefined);
  assert.ok(!p.validate({review:true}).issues.some(i=>i.code==='COVER_FOCUS'));
});
