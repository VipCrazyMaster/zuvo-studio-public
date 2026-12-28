import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import {doubaoLogin} from '../src/bridge/doubao-login.js';
import {decodePngRgb} from '../src/export/compare-png.js';

// A non-scannable test bitmap with three locator patterns and no payload.
function sample(invalid=false) {
  const w=87, pixels=Buffer.alloc((w+1)*w,255), header=Buffer.alloc(13);
  header.writeUInt32BE(w);header.writeUInt32BE(w,4);header[8]=8;
  for(let y=0;y<w;y++)pixels[y*(w+1)]=0;
  for(const [x0,y0] of [[4,4],[18,4],[4,18]]){
    for(let y=0;y<21;y++)for(let x=0;x<21;x++){
      if(Math.floor(Math.min(x,y,20-x,20-y)/3)!==1)pixels[(y0*3+y)*(w+1)+x0*3+x+1]=0;
    }
  }
  if(invalid)pixels[13*(w+1)+14]=76;
  const chunk=(name,data=Buffer.alloc(0))=>{
    const b=Buffer.concat([Buffer.alloc(4),Buffer.from(name),data,Buffer.alloc(4)]);
    b.writeUInt32BE(data.length);
    let crc=-1;
    for(const byte of b.subarray(4,-4)){
      crc^=byte;
      for(let i=0;i<8;i++)crc=(crc>>>1)^(crc&1?0xedb88320:0);
    }
    b.writeUInt32BE((crc^-1)>>>0,b.length-4);return b;
  };
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
    chunk('tEXt',Buffer.from('not-for-display')),chunk('IDAT',zlib.deflateSync(pixels)),chunk('IEND')]);
}

function client(){
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const [mode,...args]=process.argv.slice(2);
  fs.appendFileSync(__filename+'.events',JSON.stringify({args,tmp:os.tmpdir()})+'\n');
  if(args.join(' ')==='auth status --verify'){
    if(mode==='late-auth'&&fs.readFileSync(__filename+'.events','utf8').trim().split('\n').length===2){
      console.error('login_required');process.exitCode=4;return;
    }
    if(mode==='verified'||mode==='late-auth')return console.log('登录成功 · 账号验证通过\nprivate-user');
    if(mode==='network-auth'){console.error('net_error=-100');process.exitCode=2;return;}
    console.log(mode==='expired'?'未登录':'已登录 private-user');
    return;
  }
  if(args.join(' ')!=='login --qr=png')process.exit(8);
  if(mode==='qr-timeout')return setInterval(()=>{},5000);
  if(mode==='network'){console.error('连接被中断');process.exitCode=1;return;}
  if(mode==='busy'){console.error('正在登录');process.exitCode=7;return;}
  const scoped=path.join(os.tmpdir(),'scoped_dir123_456');
  const original=path.join(__dirname,'qrcode.png');
  fs.mkdirSync(scoped);
  const file=path.join(scoped,'qrcode.png');
  if(mode==='delayed'){
    console.log(file);
    fs.writeFileSync(file,Buffer.from('pending'));
    setTimeout(()=>fs.copyFileSync(original,file),240);
    setTimeout(()=>process.exit(0),850);return;
  }
  if(mode==='hardlink')fs.linkSync(original,file);
  else if(mode!=='outside')fs.copyFileSync(original,file);
  console.error('private login status');
  if(mode==='stderr')console.error(file);
  else if(mode!=='buffered')console.log(mode==='outside'?original:file);
  if(mode==='buffered')setInterval(()=>{},5000);
  if(mode==='cancel'||mode==='timeout')setInterval(()=>{},5000);
}
function setup(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qr-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4}));
  const script=path.join(root,'fake & sample.cjs');
  fs.writeFileSync(script,'('+client.toString()+')()');
  return async mode=>{
    const file=path.join(root,'qrcode.png'),ctl=new AbortController(),images=[];
    const input=sample(mode==='changed');
    fs.writeFileSync(file,input);
    fs.writeFileSync(script+'.events','');
    const result=await doubaoLogin({file:process.execPath,args:[script,mode]},{
      TMPDIR:root,TEMP:root,TMP:root,HOME:root,USERPROFILE:root,
      ...(process.platform==='win32'?{SystemRoot:process.env.SystemRoot}:{}),
    },{installed:true,verified:true,reason:'login'},{
      signal:ctl.signal,onQr:data=>{images.push(data);if(mode==='cancel'||mode==='buffered')ctl.abort();},
      timeout:mode==='timeout'?1800:6000,qrTimeout:mode==='qr-timeout'?1200:4500,
    });
    const calls=fs.readFileSync(script+'.events','utf8').trim().split('\n').map(JSON.parse);
    assert.equal(fs.existsSync(calls[0].tmp),false,'request directory must be cleaned after every login');
    assert.deepEqual(fs.readFileSync(file),input,'external files were not changed');
    assert.doesNotMatch(JSON.stringify(result),/private|data:|qrcode/);
    return {calls,images,result};
  };
}

test('Doubao displays a sanitized temporary QR and only reports success after CLI verification',async t=>{
  const run=setup(t),{calls,images,result}=await run('ok');
  assert.deepEqual(calls.map(c=>c.args),[['login','--qr=png'],['auth','status','--verify']]);
  assert.equal(result.auth,'signed_in');assert.equal(result.reason,undefined);
  assert.equal(images.length,1);
  const data=Buffer.from(images[0].split(',')[1],'base64');
  assert.ok(!data.includes('not-for-display'));
  assert.deepEqual(decodePngRgb(data),decodePngRgb(sample()));
  assert.equal((await run('expired')).result.auth,'signed_out');
});

test('Doubao refuses foreign files, links and malformed QR artwork',async t=>{
  const run=setup(t);
  for(const mode of ['outside','hardlink','changed']){
    const {calls,images,result}=await run(mode);
    assert.equal(result.reason,'login_failed');assert.equal(images.length,0);assert.equal(calls.length,1);
  }
});

test('Doubao cancellation and timeout do not call the model or continue authentication',async t=>{
  const run=setup(t);
  for(const [mode,reason] of [['cancel','cancelled'],['timeout','timeout']]){
    const {calls,result}=await run(mode);
    assert.equal(result.reason,reason);assert.equal(calls.length,1);
  }
});


test('Doubao verifies the modern success response and retries a brief shared-service transition',async t=>{
  const run=setup(t);
  for(const mode of ['verified','late-auth','delayed','stderr']){
    const {result,calls,images}=await run(mode);
    assert.equal(result.auth,'signed_in',mode);
    assert.equal(calls.length,mode==='late-auth'?3:2);
    assert.equal(images.length,1,mode);
  }
  const buffered=await run('buffered');
  assert.equal(buffered.images.length,1);
  assert.equal(buffered.result.reason,'cancelled');
});

test('Doubao reports network interruptions, pending login, and bounded wait for the QR',async t=>{
  const run=setup(t);
  for(const [mode,reason] of [['network','login_network'],['network-auth','login_network'],['busy','login_busy'],['qr-timeout','qr_timeout']]){
    const {result,calls}=await run(mode);
    assert.equal(result.reason,reason,mode);
    assert.equal(calls.length,mode==='network-auth'?2:1);
  }
});
import {doubaoAuthStatus} from '../src/bridge/doubao-status.js';
import {cliWriter} from '../src/bridge/cli-agent.js';

test('verified Doubao status accepts the 2.42.1 wording and excludes identity fields and stale credentials',()=>{
  assert.equal(doubaoAuthStatus(0,'登录成功，账号已验证\n用户：未登录'), 'signed_in');
  assert.equal(doubaoAuthStatus(0,'已登录'), 'signed_in');
  assert.equal(doubaoAuthStatus(0,'未登录'), 'signed_out');
  assert.equal(doubaoAuthStatus(0,'已登录，验证失败'), 'signed_out');
  assert.equal(doubaoAuthStatus(0,'not logged in'), 'signed_out');
  assert.equal(doubaoAuthStatus(4,'登录成功'), 'signed_out');
  assert.equal(doubaoAuthStatus(1,'登录成功'), 'unknown');
  assert.equal(doubaoAuthStatus(0,''),'unknown');
});

test('already signed-in profile opens without another QR or a model request',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'doubao-verified-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  const file=path.join(dir,'command.cjs');
  fs.writeFileSync(file,`
    const args=process.argv.slice(2).join(' ');
    require('node:fs').appendFileSync(__filename+'.commands',args+'\\n');
    if(args==='--version')console.log('2.42.1');
    else if(args==='--help')console.log('-p --output-format --permission-mode ask_always auth status [--verify]');
    else if(args==='auth status --verify')console.log('登录成功，账号已验证\\n用户：private-user');
    else process.exitCode=1;
  `);
  const writer=cliWriter('doubao',{env:{...process.env,ZUVO_DOUBAO_EXE:file}});
  const state=await writer.connect(new AbortController().signal,true,null,()=>assert.fail('do not start another login'));
  assert.equal(state.auth,'signed_in');
  assert.equal(state.reason,undefined);
  assert.doesNotMatch(JSON.stringify(state),/private-user/);
  assert.deepEqual(fs.readFileSync(file+'.commands','utf8').trim().split('\n'),['--version','--help','auth status --verify']);
});
