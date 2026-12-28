import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {attachmentName,exportName} from '../studio/export-names.js';
import {pinWorkspace,pinnedWorkspace,unpinWorkspace} from '../src/app/workspace.js';
import {saveCopy} from '../src/app/save-copy.js';
import {startServer} from '../src/server.js';
import {client} from '../src/client.js';
function temp(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'zuvo-names-'));
 t.after(()=>fs.promises.rm(dir,{recursive:true,force:true,maxRetries:4}));
 return dir;
}
test('export labels preserve title, punctuation, extension and Unicode across formats',()=>{
 for (const ext of ['pptx','html','txt','ppsx','pdf','zip','ztemplate']){
  assert.equal(exportName('西湖 · 水上行 Ⅱ.pptx',ext),'西湖 · 水上行 Ⅱ.'+ext);
  assert.equal(exportName('西湖水上行2',ext),'西湖水上行2.'+ext);
 }
 assert.equal(exportName('CON','pptx'),'_CON.pptx');
 assert.equal(exportName('ppt-1227-1230','pdf'),'未命名演示文稿.pdf');
 assert.equal(exportName('.. / 甲:乙*?.. ','zip'),'甲 乙.zip');
 assert.ok(Buffer.byteLength(exportName('舟'.repeat(255),'ztemplate'))<=255);
 assert.equal(decodeURIComponent(attachmentName('风景 Ⅱ','pdf').split("''")[1]),'风景 Ⅱ.pdf');
});
test('native picker and fallback use the title and never overwrite an earlier recovery',async t=>{
 const home=temp(t),dir=path.join(home,'exports');fs.mkdirSync(dir);
 const name='ppt-1227-1112-outline-r17.pptx';fs.writeFileSync(path.join(dir,name),'protected');
 const project={dir:home,deck:{title:'西湖水上行2'}};
 const calls=[];
 const make=()=>saveCopy({home,name,project,choose:(_,value)=>{calls.push(value);return undefined}});
 const a=await make(),b=await make();
 assert.deepEqual(calls,['西湖水上行2.pptx','西湖水上行2.pptx']);
 assert.equal(path.basename(a.file),'西湖水上行2.pptx');assert.equal(path.basename(b.file),'西湖水上行2 (2).pptx');
 assert.equal(fs.readFileSync(b.file,'utf8'),'protected');
});
test('templates and exported presentations advertise readable HTTP filenames and keep internal IDs',async t=>{
 const home=temp(t),srv=await startServer({home,port:0,writeInfo:false});t.after(()=>srv.close());
 const c=client(srv.info);const id='ppt-1228-1818';await c.create(id,'西湖水上行2');
 const actor={kind:'human',id:'studio'};
 await c.apply(id,{actor,ops:[{op:'add_slide',slide_id:'first'},{op:'add_element',slide_id:'first',element:{id:'heading',type:'text',text:'西湖',x:10,y:20,w:120,h:70,fontSize:32}}]});
 const r=await c.export(id);
 const t1=await c.buildTemplate({project:id,name:'海运 · 运价试算',scope:'deck',revision:1});
 for (const [key,label] of [['projects/'+id+'/exports/'+r.name,'西湖水上行2.pptx'],['templates/local/'+t1.id+'/download','海运 · 运价试算.ztemplate']]){
  const response=await fetch(srv.info.url+'/api/'+key,{headers:{'x-zppt-token':srv.info.token}});
  assert.ok(response.ok);assert.equal(decodeURIComponent(response.headers.get('content-disposition').split("''")[1]),label);
  await response.arrayBuffer();
 }
});
test('workspace pin survives relaunch and a missing drive cannot create an empty replacement',t=>{
 const root=temp(t),f=path.join(root,'settings','workspace.json'),home=path.join(root,'统一 工作区');
 assert.equal(pinnedWorkspace(f),null);assert.throws(()=>pinWorkspace(home,f));
 for (const name of ['projects','.zppt'])fs.mkdirSync(path.join(home,name),{recursive:true});
 assert.equal(pinWorkspace(home,f),home);assert.equal(pinnedWorkspace(f),home);
 fs.renameSync(home,path.join(root,'moved'));assert.throws(()=>pinnedWorkspace(f),/不可用/);
 assert.ok(!fs.existsSync(home));unpinWorkspace(f);assert.equal(pinnedWorkspace(f),null);
});

test('practice gallery offers seven layered layouts and a keyboard-capable challenge',async t=>{
 const {resourceChoice}=await import('../src/runtime/resource-choice.js');
 const {applyBatch,newDeck}=await import('../src/runtime/deck.js');
 const {launchBrowser}=await import('./helpers/browser.js');
 const topics=['飘带','多图排版','曲面卷轴','斜窗聚焦','窄图','人物破图','撕纸','互动游戏'];
 for(const [i,instruction]of topics.entries()){
  const id='t'+(117+i);
  assert.equal(resourceChoice(newDeck({id:'sample'}),{instruction}).study_id,id);
  const d=JSON.parse(fs.readFileSync('previews/showcase/'+id+'.json','utf8'));
  assert.ok(d.slides[0].elements.some(e=>e.motion));
 }
 const source={op:'add_element',slide_id:'p',element:{id:'key',type:'shape',x:20,y:20,w:150,h:55,link:{slide:'r',key:'Escape'}}};
 const empty=newDeck({id:'example'});
 assert.throws(()=>applyBatch(empty,{actor:{kind:'human',id:'studio'},ops:[{op:'add_slide',slide_id:'p'},{op:'add_slide',slide_id:'r'},source]}),/link.key/);
 const home=temp(t),srv=await startServer({home,port:0,writeInfo:false});t.after(()=>srv.close());
 const b=await launchBrowser();if(!b)return t.skip('No test browser available');
 t.after(()=>b.close());
 const p=b.page;
 await p.goto(srv.info.url+'/present?study=t124&library=1&preview=1&manual=1&to=4');
 const wait=id=>p.waitFor("document.querySelector('#stage')?.dataset.slide==='"+id+"'");
 await wait('orbit');await p.press('ArrowUp');await wait('drift');await p.press('1');await wait('orbit');
 await p.press('ArrowDown');await wait('lock');await p.press('a');await wait('home');
 await p.clickSel('[data-id=homeagain]');await wait('orbit');
 assert.deepEqual(p.errors,[]);
});

test('an inset picture path anchors both frame corners in native PowerPoint only once', async()=>{
 const {clipGeomXml}=await import('../src/export/effects.js');
 const el={clip:'custom',path:'M535 0 L984 0 L850 1000 L395 1000 Z'};
 const geometry=clipGeomXml(el);
 for(const coordinate of [0,1000]){
   const pt='<a:pt x="'+coordinate+'" y="'+coordinate+'"/>';
   assert.ok(geometry.includes('<a:moveTo>'+pt+'</a:moveTo><a:lnTo>'+pt+'</a:lnTo><a:close/>'));
 }
 assert.equal(clipGeomXml({...el,path:el.path+' M0 0 L0 0 Z M1000 1000 L1000 1000 Z'}),geometry);
 assert.equal(clipGeomXml({clip:'ellipse'}),'<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>');
});
