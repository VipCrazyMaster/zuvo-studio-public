import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {startServer} from '../src/server.js';
import {client} from '../src/client.js';
import {encodePng} from '../src/components/png.js';
import {findChrome} from '../src/render/screenshot.js';
import {printBrowser,withPage} from '../src/render/print-browser.js';
import {comparePng} from '../src/export/compare-png.js';
import {bundledFaces} from '../studio/typefaces/catalog.js';

const chrome=findChrome();
const browserTest={skip:!chrome,timeout:45000};
const actor={id:'studio',kind:'human'};
const cleanup=dir=>fs.rm(dir,{recursive:true,force:true,maxRetries:5});
async function setup(t){
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'render-audit-'));
  const server=await startServer({home,port:0,writeInfo:false});
  t.after(async()=>{await server.close();await cleanup(home);});
  const project=server.store.create({id:'audit',title:'private-title'});
  return {project,api:client(server.info),info:server.info};
}

test('render data requires authentication and returns only the requested visual content',async t=>{
  const {project,info}=await setup(t);
  project.apply({actor,ops:[
    {op:'add_slide',slide_id:'one',background:'EA3344'},
    {op:'add_slide',slide_id:'two',background:'223344'},
    {op:'add_element',slide_id:'two',element:{type:'text',id:'private',text:'private-copy',x:5,y:5,w:300,h:75}}
  ]});
  const {deck}=project;
  deck.slides[0].notes='private-notes';
  const base=info.url+'/api/projects/audit/slides/';
  const get=(suffix,token)=>fetch(base+suffix,{headers:token?{'x-zppt-token':token}:{}});
  assert.equal((await get('one/render.json')).status,401);
  assert.equal((await get('one/render.json','wrong-token')).status,401);
  const result=await get('one/render.json',info.token);
  assert.equal(result.status,200);
  assert.equal(result.headers.get('cache-control'),'no-store');
  assert.deepEqual(await result.json(),{
    revision:deck.revision,theme:deck.theme,slide:{id:'one',background:'EA3344',elements:[]}
  });
  for(const ext of ['json','png']){
    const res=await get('private-missing/render.'+ext,info.token);
    assert.equal(res.status,404);
    const {error}=await res.json();
    assert.equal(error.code,'NOT_FOUND');
    assert.equal(error.stage,'project');
    assert.doesNotMatch(error.message,/private-/);
  }
});

test('screenshots load an imported workspace font on demand without loading unrelated pages',browserTest,async t=>{
  const {project,api}=await setup(t);
  // The workspace gives the same bundled font an alias. Both slides should
  // paint identically, even if that family is not installed on this machine.
  const bundled=bundledFaces.find(f=>f.face==='Bebas Neue');
  const local=project.workspaceFonts.save(await fs.readFile(path.join('studio/typefaces',bundled.file)));
  assert.notEqual(local.face,bundled.face);
  const ops=[bundled,local].flatMap((f,i)=>[
    {op:'add_slide',slide_id:'page'+i},
    {op:'add_element',slide_id:'page'+i,element:{id:'text'+i,type:'text',fontFace:f.face,
      fontSize:120,text:'FONTS 0123456789',x:40,y:100,w:1180,h:450}}
  ]);
  project.apply({actor,ops});
  let snapshots=0;
  const snapshot=project.snapshot.bind(project);
  project.snapshot=()=>{snapshots++;return snapshot();};
  const expected=await api.render(project.id,'page0');
  const actual=await api.render(project.id,'page1');
  assert.equal(snapshots,0);
  assert.ok(comparePng(expected,actual).changedFraction<.001);
  // Broken local fonts must be diagnosed instead of producing a silent fallback.
  await fs.writeFile(project.workspaceFonts.file(local.id+'.alt.'+local.format),'bad');
  await assert.rejects(api.render(project.id,'page1'),e=>e.info?.stage==='fonts');
});

test('DevTools pipes preserve large multi-chunk replies and follow-up messages',browserTest,async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pipe-audit-'));
  t.after(()=>cleanup(dir));
  await withPage({chrome,dir},async call=>{
    const replies=await Promise.all([0,1,2].map(n=>call('Runtime.evaluate',{
      expression:`'图'.repeat(400000)+'${n}'`,returnByValue:true
    })));
    for(const [i,reply] of replies.entries()){
      const value=reply.result.value;
      assert.equal(value.length,400001);
      assert.ok(value.endsWith('图'+i));
    }
  });
});

test('visual review samples large inline images without returning the document',browserTest,async t=>{
  const {project,api,info}=await setup(t);
  let seed=12345;
  const png=encodePng(1440,810,()=>{
    seed=(Math.imul(1664525,seed)+1013904223)>>>0;
    return [seed>>>24,(seed>>>16)&255,(seed>>>8)&255,255];
  });
  const image='data:image/png;base64,'+png.toString('base64');
  assert.ok(image.length>4000000);
  project.apply({actor,ops:[{op:'add_slide',slide_id:'photo',background:{image}}]});
  const report=await api.visualReview(project.id,{slides:['photo']});
  assert.equal(report.pages[0].subjects[0].id,'background');
  assert.equal(report.pages[0].visible_pct,100);
  const summary=JSON.stringify(report);
  assert.ok(!summary.includes(info.token));
  assert.doesNotMatch(summary,/private-title|data:image/);
});

test('PDF navigation fails on HTTP errors without waiting for an impossible ready callback',browserTest,async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'print-audit-'));
  const server=http.createServer((_req,res)=>res.writeHead(503).end('private-response'));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.close();await cleanup(dir);});
  await assert.rejects(printBrowser({chrome,dir,ready:new Promise(()=>{}),signal:AbortSignal.timeout(15000),
    url:'http://127.0.0.1:'+server.address().port+'/print.html?id=private-job'}),error=>{
    assert.equal(error.details.stage,'navigation');
    assert.match(error.message,/HTTP 503/);
    assert.doesNotMatch(error.message,/private-|127\.0\.0\.1/);
    return true;
  });
});
