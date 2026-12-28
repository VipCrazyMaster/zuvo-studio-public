import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import {startServer} from '../src/server.js';
import {client} from '../src/client.js';
import {checkRelease} from '../src/app/releases.js';
import {launchBrowser} from './helpers/browser.js';
import {createExample} from '../scripts/design-hub-example.mjs';
import {offlineHtml} from '../src/export/offline.js';

async function fixture(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'zuvo-135-'));
  const srv=await startServer({home,port:0,writeInfo:false});
  t.after(async()=>{await srv.close();fs.rmSync(home,{recursive:true,force:true,maxRetries:4});});
  return {srv,c:client(srv.info)};
}

test('only stable newer GitHub releases count and update checks send no workspace data',async()=>{
  const probe=(tag_name,extra={})=>checkRelease('1.3.5',async(url,opts)=>{
    assert.equal(url,'https://api.github.com/repos/zzyzuoyi-lab/zuvo-studio-public/releases/latest');
    assert.equal(opts.redirect,'error');assert.equal(opts.body,undefined);
    return Response.json({tag_name,...extra});
  });
  assert.equal((await probe('v1.3.10')).newer,true);
  assert.equal((await probe('v1.3.5')).newer,false);
  assert.equal((await probe('v1.3.4')).newer,false);
  assert.ok((await probe('v2.0.0',{prerelease:true})).error);
  assert.ok((await probe('v2.0.0',{draft:true})).error);
  assert.ok((await probe('v2.0.0-beta')).error);
  assert.equal((await checkRelease('1.3.5',async()=>new Response('',{status:403}))).error,'limit');
});

test('bulk deletion validates the full snapshot before mutating any project',async t=>{
  const {srv,c}=await fixture(t);
  for(const p of ['stay','foo','bar'])await c.create(p,p);
  srv.store.trash('foo',0);
  const stale=srv.store.trashed();
  srv.store.trash('bar',0);
  assert.throws(()=>srv.store.emptyTrash(stale));
  assert.equal(srv.store.trashed().length,2);
  const all=srv.store.trashed();
  assert.throws(()=>srv.store.emptyTrash([all[0],all[0]]));
  assert.equal(srv.store.trashed().length,2);
  srv.store.emptyTrash(all);
  assert.equal(srv.store.trashed().length,0);
  assert.equal(srv.store.get('stay').id,'stay');
});

test('HTML invalid assets leave no half-created project',async t=>{
  const {srv}=await fixture(t);
  const bad={title:'Bad project',slides:[{id:'start',elements:[{type:'image',x:1,y:1,w:120,h:120,src:'../secret.png'}]}]};
  assert.throws(()=>srv.store.importHtml(bad));
  assert.equal(srv.store.list().length,0);
});
test('Studio local template confirmation, project search and editable HTML to PPTX',async t=>{
  const {srv,c}=await fixture(t);
  const {id}=await createExample(c);
  await c.create('other','另一份项目');
  for(const key of ['test-one','test-two']){
    await c.create(key,key);
    srv.store.trash(key,0);
  }
  const b=await launchBrowser({width:1480,height:940});
  if(!b)return t.skip('Chrome unavailable');
  const p=b.page;
  const wait=sel=>p.waitFor('!!document.querySelector('+JSON.stringify(sel)+')');
  const click=async sel=>{await wait(sel);await p.clickSel(sel);};
  try{
    await p.goto(srv.info.url+'/studio/style.css');
    await p.eval("localStorage.setItem('zppt.guide.seen','1');localStorage.setItem('zppt.tour.offered','1')");
    await p.goto(srv.info.url+'/?project='+id);
    await p.waitFor("(async()=>{window.S=(await import('/studio/core.js')).S;return !!S?.connected})()");
    await p.waitFor("!!document.querySelector('#checkUpdate b')?.textContent");
    await click('#projBtn');await wait('.project-find input');
    await p.eval("(()=>{const e=document.querySelector('.project-find input');e.value='另一份';e.dispatchEvent(new Event('input'));})()");
    assert.equal(await p.eval("document.querySelectorAll('.project-results .menu-row:not([hidden])').length"),1);
    await click('.project-results .menu-row:not([hidden]) .project-pin');
    assert.equal(await p.eval("document.querySelector('.project-results .project-pin').getAttribute('aria-pressed')"),'true');
    await p.eval("Array.from(document.querySelectorAll('#menu .menu-item')).find(b=>b.textContent.includes('最近删除')).click()");
    await click('[data-clear-trash]');await click('[data-cancel]');await wait('[data-clear-trash]');
    assert.equal(srv.store.trashed().length,2);
    await click('[data-clear-trash]');await click('[data-purge-all]');
    await p.waitFor("!document.querySelector('#sheet.on')");
    assert.equal(srv.store.trashed().length,0);
    await click('#hubBtn');await click('[data-hb=removeLocal]');await wait('dialog[open]');
    await click('[data-hb=keepLocal]');
    assert.equal((await c.templates()).templates.length,1);
    await click('[data-hb=removeLocal]');await click('[data-hb=confirmRemove]');
    await wait('.hb-welcome');
    assert.equal((await c.templates()).templates.length,0);
    await click('.hub [data-close]');
    const html='<style>.slide{width:1280px;height:720px;color:white;background:linear-gradient(90deg,#123,#234)} h1{font-size:68px;margin:0}</style>'+
      '<section class="slide" id="a"><h1>潮生</h1><table><tr><th>年份</th><th>数值</th></tr><tr><td>2025</td><td>16</td></tr></table><a href="#b">下一页</a>'+
      '<img src="https://example.invalid/not-loaded" onerror="parent.window.touched=true"><script>window.touched=true</script></section>'+
      '<section class="slide" id="b" style="display:none"><h1>山色</h1></section>';
    const read=source=>p.eval("(async()=>{const {readHtmlSlides}=await import('/studio/html-slides.js');return await readHtmlSlides(new File(["+JSON.stringify(source)+"],'in.html'))})()");
    await p.eval("window.dispatchEvent(new CustomEvent('zppt:html-drop',{detail:{file:new File(["+JSON.stringify(html)+"],'湖畔.html')}}))");
    await wait('#htmlGo');
    assert.equal(await p.eval("document.querySelector('#htmlAgent').checked"),false);
    await click('#htmlGo');
    await p.waitFor("window.S.store?.view().title==='湖畔'&&S.connected");
    assert.equal(await p.eval('S.jobs.length'),0);
    const data=await read(html);
    assert.equal(data.slides.length,2);assert.ok(data.skipped);
    assert.equal(await p.eval('!!window.touched'),false);
    const send=body=>fetch(srv.info.url+'/api/import/html',{method:'POST',headers:{'x-zppt-token':srv.info.token,origin:srv.info.url,'x-zppt-client':'studio'},body:JSON.stringify(body)}).then(r=>r.json());
    const result=await send({...data,title:'潮生'});
    assert.ok(result.project,JSON.stringify(result));
    const r=await c.export(result.project,true);
    const zip=await JSZip.loadAsync(fs.readFileSync(r.file));
    const xml=await zip.file('ppt/slides/slide1.xml').async('string');
    assert.match(xml,/潮生/);assert.match(xml,/<a:tbl>/);assert.match(xml,/a:gradFill/);assert.match(xml,/hlinkClick/);
    const original=srv.store.get(id);
    const saved=offlineHtml(original.deck,src=>original.resolveAsset(src));
    const round=await send({...await read(saved.toString()),title:'回读'});
    assert.ok(round.project,JSON.stringify(round));
    assert.equal(round.slides,original.deck.slides.length);assert.ok(round.media);
  }finally{await b.close();}
});
test('direct Agent asks for a brief, applies roadshow settings and skips edits and Studio jobs',async t=>{
  const {srv,c}=await fixture(t);
  const actor={kind:'agent',id:'tester'},project='direct-roadshow';
  await c.create(project,'路演');
  const base='base.layered-page-foundation';
  const {load_token}=(await c.loadRecipes([base],actor)).recipes[0];
  const body={actor,task:'new_deck',static:true,recipes:[{id:base,load_token}]};
  const external=client(srv.info,{transport:'mcp'});
  await assert.rejects(external.designPlan(project,body),e=>e.info.code==='BRIEF_REQUIRED'&&e.info.missing.includes('competition'));
  const brief={purpose:'项目评审',competition:true,length:'五分钟',media:'只用给出的材料',delivery:'静态 PPTX'};
  await assert.rejects(client(srv.info,{transport:'cli'}).designPlan(project,{...body,brief}),e=>e.info.code==='BRIEF_REQUIRED'&&e.info.missing.includes('evidence'));
  await assert.rejects(external.designPlan(project,{...body,job_id:'missing'}),e=>e.info.code==='NOT_FOUND');
  await external.designPlan(project,{...body,task:'post_import_edit'});
  await client(srv.info,{transport:'bridge'}).designPlan(project,body);
  brief.evidence='原型实物，暂无测算';
  const ok=await external.designPlan(project,{...body,brief});
  assert.deepEqual(ok.brief,brief);
  await external.apply(project,{actor,plan_id:ok.plan_id,ops:[{op:'add_slide',slide_id:'first'}]});
  assert.equal(srv.store.get(project).deck.theme.competition,true);
});
