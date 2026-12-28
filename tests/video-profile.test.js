import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {client} from '../src/client.js';
import {startServer} from '../src/server.js';
import {videoWarnings} from '../src/export/video-profile.js';

function box(type,...items){
  const data=Buffer.concat([Buffer.alloc(8),...items]);
  data.writeUInt32BE(data.length);
  data.write(type,4);
  return data;
}
function movie(width,height){
  const entry=Buffer.alloc(78);
  entry.writeUInt16BE(width,24);
  entry.writeUInt16BE(height,26);
  const count=Buffer.alloc(8);count.writeUInt32BE(1,4);
  let info=box('stsd',count,box('avc1',entry));
  for(const type of ['stbl','minf','mdia','trak','moov'])info=box(type,info);
  return Buffer.concat([box('ftyp',Buffer.from('isom')),box('mdat',Buffer.alloc(1024*1024)),info]);
}

test('validate attaches mobile warnings to the video without failing or changing the deck',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'video-profile-'));
  const server=await startServer({home,port:0,writeInfo:false});
  t.after(async()=>{await server.close();fs.rmSync(home,{recursive:true,force:true,maxRetries:4});});
  const project=server.store.create({id:'test',title:'film'});
  const api=client(server.info);
  const actor={kind:'human',id:'studio'};
  project.apply({actor,ops:[{op:'add_slide',slide_id:'s'}]});
  assert.deepEqual(await api.validate('test'),JSON.parse(JSON.stringify(project.validate({review:true}))));
  const src=project.addAsset('clip.mp4',movie(3840,2160));
  project.apply({actor,ops:[{op:'add_element',slide_id:'s',element:{id:'clip',type:'video',src,x:0,y:0,w:1280,h:720}}]});
  const baseline=project.validate({review:true});
  const review=await api.validate('test');
  assert.equal(review.ok,baseline.ok);
  const warnings=review.issues.filter(i=>i.code.startsWith('VIDEO_'));
  assert.deepEqual(warnings.map(w=>w.code),['VIDEO_NO_POSTER','VIDEO_HIGH_RESOLUTION']);
  assert.ok(warnings.every(w=>w.level==='warning' && w.slide_id==='s' && w.element_id==='clip'));
  assert.match(warnings[1].message,/3840×2160/);
  assert.deepEqual(project.validate({review:true}),baseline);
  const res=await fetch(server.info.url+'/api/projects/test/export',{method:'POST',headers:{'x-zppt-token':server.info.token}});
  assert.equal(res.status,200);
  assert.deepEqual((await res.json()).issues.filter(i=>i.code.startsWith('VIDEO_')),warnings);
});

test('video probes skip invalid paths, damaged boxes and links outside project assets',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'video-scope-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:4}));
  const home=path.join(dir,'project');
  const assets=path.join(home,'assets');
  fs.mkdirSync(assets,{recursive:true});
  const el={id:'v',type:'video',src:'assets/clip.mp4',poster:'assets/poster.jpg'};
  const project={dir:home,resolveAsset:src=>path.resolve(home,src),deck:{slides:[{id:'s',elements:[el]}]}};
  const file=project.resolveAsset(el.src);
  for(const bytes of [movie(1280,720),Buffer.from('000000016d6f6f76ffffffffffffffff','hex'),box('mdat',movie(3840,2160)),Buffer.alloc(6)]){
    fs.writeFileSync(file,bytes);
    assert.deepEqual(videoWarnings(project),[]);
  }
  fs.writeFileSync(file,movie(2160,3840));
  assert.equal(videoWarnings(project)[0].code,'VIDEO_HIGH_RESOLUTION');
  fs.renameSync(assets,path.join(dir,'external'));
  fs.symlinkSync(path.join(dir,'external'),assets,'junction');
  assert.deepEqual(videoWarnings(project),[]);
  el.src='../external/clip.mp4';
  assert.deepEqual(videoWarnings(project),[]);
});
