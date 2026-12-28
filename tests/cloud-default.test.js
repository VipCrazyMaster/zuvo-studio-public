import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {startServer} from '../src/server.js';
import {CommunityClient} from '../src/hub/gateway.js';
import {DEFAULT_HUB_ORIGIN} from '../src/hub/origin.js';

test('clean profiles and profiles containing an old local community both use the official invite flow',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'zuvo-cloud-'));
  const db=path.join(home,'.zppt','hub-pilot','hub.sqlite');
  t.after(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:4}));
  const {protocol,origin}=new URL(DEFAULT_HUB_ORIGIN);
  assert.equal(protocol,'https:');assert.equal(origin,DEFAULT_HUB_ORIGIN);
  for(const old of [false,true]){
    if(old){fs.mkdirSync(path.dirname(db),{recursive:true});fs.writeFileSync(db,'previous account data');}
    const srv=await startServer({home,port:0,writeInfo:false,communityUrl:old?'':undefined});
    const call=async(action,body={})=>{
      const r=await fetch(srv.info.url+'/api/templates/community/'+action,{method:'POST',
        headers:{origin:srv.info.url,'x-zppt-client':'studio','x-zppt-token':srv.info.token},body:JSON.stringify(body)});
      return {status:r.status,data:await r.json()};
    };
    try{
      const info=(await call('status')).data;
      assert.deepEqual(info,{local:false,initialized:true,host:new URL(DEFAULT_HUB_ORIGIN).host,official:true,legacy:false});
      assert.equal((await call('setup',{admin:true})).status,403);
      assert.match((await call('register',{admin:true,invite:'  '})).data.error.message,/邀请码/);
      assert.match((await call('login',{token:'x'.repeat(64)})).data.error.message,/账号/);
      for(const op of ['admin','member','invite'])assert.notEqual((await call(op)).status,200);
      if(old)assert.equal(fs.readFileSync(db,'utf8'),'previous account data');
      else assert.equal(fs.existsSync(db),false);
    }finally{await srv.close();}
  }
});

test('registration goes only to the configured host and never accepts a client-supplied role, server, or local fallback',async()=>{
  const client=new CommunityClient({});
  let hits=0;
  client.request=async (origin,token,endpoint,params)=>{
    hits++;assert.equal(origin,DEFAULT_HUB_ORIGIN);assert.equal(token,null);assert.equal(endpoint,'register');
    assert.deepEqual(JSON.parse(params.body),{name:'guest',password:'fixture-only',invite:'demo-code'});
    if(hits===1)throw Error('offline');
    return {id:'guest',pilot:true,admin:false,token:'x'.repeat(64)};
  };
  const body={admin:true,invite:' demo-code ',name:'guest',password:'fixture-only',origin:'http://127.0.0.1:4718',role:'admin'};
  await assert.rejects(client.handle('register',body),/offline/);
  assert.equal(client.accounts.size,0);
  const result=await client.handle('register',body);
  assert.equal(hits,2);assert.equal(result.admin,false);assert.equal(result.official,true);
  assert.equal(client.accounts.get(result.session).origin,DEFAULT_HUB_ORIGIN);
  await client.close();
  const invalid=new CommunityClient({},'http://example.invalid');
  await assert.rejects(invalid.handle('status',{}),/HTTPS/);
});
