import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {cliWriter,findCli} from '../src/bridge/cli-agent.js';
import {resolveCli} from '../src/bridge/cli-discovery.js';
import {desktopWorkBuddy,pickDesktopWorkBuddy} from '../src/bridge/workbuddy.js';

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'workbuddy-check-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:6}));
  const make=(file,value='')=>{
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));
    return file;
  };
  const env={USERPROFILE:dir,HOME:dir,PATH:'',TEMP:dir,TMPDIR:dir,TMP:dir,APPDATA:path.join(dir,'Roaming'),
    LOCALAPPDATA:path.join(dir,'Local'),CODEBUDDY_AUTH_TOKEN:'private',CODEBUDDY_API_KEY:'private',ZPPT_TOKEN:'private'};
  const executable=(name,code=mock)=>{
    const file=path.resolve(dir,name);
    return make(file,'('+code.toString()+')()');
  };
  return {dir,make,env,executable};
}

// This fake records the arguments and the profile selected, never credentials.
function mock(){
  const fs=require('node:fs'),args=process.argv.slice(2),env=process.env;
  const output=value=>process.stdout.write(value+'\n');
  fs.appendFileSync(__filename+'.calls',JSON.stringify({args,
    user:env.USERPROFILE,profile:env.CODEBUDDY_CONFIG_DIR,product:env.ACC_PRODUCT_CONFIG_PATH,
    leaked:!!(env.CODEBUDDY_AUTH_TOKEN||env.CODEBUDDY_API_KEY||env.ZPPT_TOKEN)})+'\n');
  if(args[0]==='--version')return output('2.137.1');
  if(args[0]==='--help')return output('--print -p --permission-mode ask_always --output-format --tools --strict-mcp-config --setting-sources --no-session-persistence --max-turns auth status');
  if(args[0]==='auth'){
    const state=fs.readFileSync(__filename+'.login','utf8');
    if(state==='out')process.exitCode=4;
    return output((state==='out'?'未登录':'已登录')+' person@example.invalid private');
  }
  if(args[0]==='-p'){
    const prompt=fs.readFileSync(0,'utf8');
    if(prompt.includes('fail-login')){
      console.error('login required private');process.exitCode=1;return;
    }
    output(JSON.stringify({result:JSON.stringify({summary:'OK',ops:[]})}));
  }
}
const calls=file=>fs.readFileSync(file+'.calls','utf8').trim().split('\n').map(JSON.parse);

test('desktop candidates prefer WorkBuddy and run with the native CLI profile without launching the GUI',async t=>{
  const {dir,make,env,executable}=fixture(t);
  function app(name,productName,dataFolderName){
    const root=path.join(name+' 用户安装','resources','app.asar.unpacked','cli');
    const file=make(path.join(dir,name+' 用户安装',name+'.exe'),'not executable');
    make(path.join(dir,root,'package.json'),{name:'@genie/agent-cli'});
    make(path.join(dir,root,'product.json'),{productName,dataFolderName,genieVersion:'5.5.6'});
    make(path.join(dir,root,'dist','codebuddy-headless.js'));
    const entry=executable(path.join(root,'bin','codebuddy'));
    return {file,entry};
  }
  const ai=app('WorkBuddyAI','WorkBuddy AI','.workbuddy-ai'),work=app('WorkBuddy','WorkBuddy','.workbuddy');
  assert.equal(pickDesktopWorkBuddy([ai.file,work.file],env).appPath,work.file);
  assert.equal(desktopWorkBuddy(ai.file,env).env.CODEBUDDY_CONFIG_DIR,undefined);
  const writer=cliWriter('workbuddy',{env:{...env,ZUVO_WORKBUDDY_EXE:work.file}});
  const state=await writer.status;
  assert.deepEqual(state,{installed:true,verified:false,source:'desktop',product:'WorkBuddy',version:'5.5.6',auth:'unknown'});
  assert.equal(fs.existsSync(work.entry+'.calls'),false);
  assert.deepEqual(await writer.probe(),{...state,verified:true,cliVersion:'2.137.1'});
  const isolated=calls(work.entry);
  assert.deepEqual(isolated.map(c=>c.args),[['--version'],['--help']]);
  assert.ok(isolated.every(c=>c.user!==dir && !fs.existsSync(c.user) && !c.leaked));
  assert.deepEqual(await writer.request([{role:'user',content:'Confirm the connection'}]),{summary:'OK',ops:[]});
  const request=calls(work.entry).at(-1);
  assert.equal(request.profile,undefined);
  assert.equal(request.product,undefined);
  assert.equal(request.leaked,false);
  assert.equal(request.args[request.args.indexOf('--tools')+1],'');
  assert.equal(request.args[request.args.indexOf('--setting-sources')+1],'none');
  assert.ok(request.args.includes('--strict-mcp-config'));
  await assert.rejects(writer.request([{role:'user',content:'fail-login'}]),e=>/登录 CLI/.test(e.message)&&!e.message.includes('private'));
  fs.unlinkSync(work.entry);
  assert.equal(pickDesktopWorkBuddy([work.file,ai.file],env).reason,'incomplete','do not switch to an unrelated account');
  const broken=cliWriter('workbuddy',{env:{...env,ZUVO_WORKBUDDY_EXE:work.file}});
  assert.equal((await broken.status).installed,false);
  await assert.rejects(broken.request([]),/不完整/);
  assert.equal(fs.existsSync(ai.entry+'.calls'),false);
});

test('manual paths reject scripts, network shares and workspace files including junction targets before launching anything',async t=>{
  const {dir,make,env,executable}=fixture(t);
  const projectsDir=path.join(dir,'projects'),danger=executable('projects/not-a-cli.cjs');
  const bin=path.join(projectsDir,'evil');
  const named=make(path.join(bin,'codebuddy.exe'),'not a real binary');
  const link=path.join(dir,'shortcut');
  fs.symlinkSync(bin,link,process.platform==='win32'?'junction':'dir');
  for(const file of [danger,named,path.join(link,'codebuddy.exe'),make(path.join(dir,'codebuddy.cmd'),'exit 1'),
    make(path.join(dir,'codebuddy.ps1')),'relative/WorkBuddy.exe','\\\\server\\share\\WorkBuddy.exe',
    'https://example.invalid/workbuddy.exe',danger+' | bad',true,[danger]]) {
    const writer=cliWriter('workbuddy',{env,projectsDir,path:file});
    const state=await writer.probe();
    assert.equal(state.reason,'invalid_path');
    assert.equal(state.installed,false);
    await assert.rejects(writer.request([]),/安装路径/);
  }
  assert.equal(fs.existsSync(danger+'.calls'),false);
  const blocked=await cliWriter('workbuddy',{env:{...env,ZUVO_WORKBUDDY_EXE:danger},projectsDir}).status;
  assert.equal(blocked.reason,'invalid_path');
});

test('read-only probes separate a verified installation from sign-in without returning identity or invoking a model',async t=>{
  const {dir,make,env,executable}=fixture(t);
  const script=executable('probe.cjs');
  for(const login of ['out','in']){
    make(script+'.login',login);
    const cli=cliWriter('doubao',{env:{...env,ZUVO_DOUBAO_EXE:script}});
    assert.equal((await cli.status).auth,'unknown');
    const state=await cli.probe();
    assert.equal(state.auth,login==='out'?'signed_out':'signed_in');
    assert.equal(state.verified,true);
    assert.doesNotMatch(JSON.stringify(state),/person|example\.invalid|private/);
    assert.ok(!JSON.stringify(state).includes(dir));
  }
  assert.deepEqual(calls(script).map(c=>c.args),[...Array(2)].flatMap(()=>[['--version'],['--help'],['auth','status']]));
  const legacy=executable('old.cjs',function(){console.log('1.2.0');});
  const result=await cliWriter('workbuddy',{env:{...env,ZUVO_WORKBUDDY_EXE:legacy}}).probe();
  assert.equal(result.reason,'unsupported');assert.equal(result.verified,false);
  const slow=executable('slow.cjs',function(){setInterval(()=>{},5000);});
  assert.equal((await cliWriter('workbuddy',{env:{...env,ZUVO_WORKBUDDY_EXE:slow},timeout:90}).probe()).reason,'timeout');
});

test('npm aliases, pnpm global installations and app-specific native directories are found without a GUI PATH',async t=>{
  const {dir,env,make,executable}=fixture(t);
  const pnpm=path.join(dir,'pnpm');
  const root=path.join(pnpm,'global','5','node_modules','@tencent-ai','codebuddy-code');
  const entry=executable(path.join(root,'bin','codebuddy'));
  make(path.join(root,'package.json'),{name:'@tencent-ai/codebuddy-code',bin:{codebuddy:'bin/codebuddy'}});
  make(path.join(root,'dist','codebuddy-headless.js'));
  const shim=make(path.join(pnpm,'cbc'+(process.platform==='win32'?'.cmd':'')),'never run this shim');
  const options={env:{...env,PNPM_HOME:pnpm}};
  assert.deepEqual(findCli('workbuddy',options.env),{file:process.execPath,args:[entry]});
  assert.equal((await resolveCli('workbuddy',options)).source,'npm');
  if(process.platform==='win32')assert.equal((await cliWriter('workbuddy',{...options,path:shim}).probe()).verified,true);
  const data=process.platform==='win32'?env.LOCALAPPDATA:process.platform==='darwin'?path.join(dir,'Library','Application Support'):path.join(dir,'.local','share');
  const native=make(path.join(data,'doubao_cli','app','current',process.platform==='win32'?'doubao.exe':'doubao'));
  assert.equal(findCli('doubao',env).file,native);
});

test('portable Doubao CLI resolves its sibling runtime even if the GUI inherited an old environment', {skip:process.platform!=='win32'},async t=>{
  const {dir,make,env}=fixture(t);
  const bin=path.join(dir,'便携安装','bin'),profile=path.resolve(bin,'..','profile');
  const root=path.join(profile,'AppData','Local','doubao_cli','app','current');
  const shim=make(path.join(bin,'doubao.cmd'),'@exit /b 121');
  const copy=make(path.join(root,'doubao.exe'),'not a signed CLI');
  const clean={...env,PATH:bin};
  assert.equal(findCli('doubao',clean),null,'unrelated batch files are not executed');
  make(path.join(root,'manifest.json'),{brand:'doubao',entrypoint:'doubao.exe'});
  make(path.join(root,'resources','js_app','cli-help.txt'));
  assert.equal(findCli('doubao',clean).file,copy);
  for(const file of [shim,copy,undefined]){
    const result=await resolveCli('doubao',{path:file,env:clean});
    assert.equal(result.reason,'invalid_path','require the vendor signature on an untrusted candidate');
  }
});
