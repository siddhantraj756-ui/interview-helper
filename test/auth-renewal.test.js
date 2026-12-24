'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {once} = require('node:events');
const AuthService = require('../src/services/auth.service');

async function setup(t, handler) {
  const store = {};
  const server = http.createServer(async (req,res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    handler(JSON.parse(raw),res);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const create = () => new AuthService({
    getApiBaseUrl:()=> 'http://127.0.0.1:'+server.address().port,
    credentialStore:{ get:k=>store[k], save:x=>Object.assign(store,x) }
  });
  const auth = create();
  auth.saveAccessToken('old',{refreshToken:'fixture',expiresAt:Date.now()+3600000});
  assert.ok(Math.abs(auth.renewal().renewAt-Date.now()-3300000)<1000);
  store.desktopRenewal = JSON.stringify({...auth.renewal(),renewAt:0});
  return {auth,create,store};
}
const succeed = res => res.end(JSON.stringify({token:'new',expiresAt:Date.now()+3600000}));

test('timer renews an idle login without a user request', {timeout:3000}, async t=>{
  const {auth} = await setup(t,(_,res)=>succeed(res));
  auth.scheduleRenewal(auth.renewal());
  while (auth.getAccessToken()==='old') await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(auth.getAccessToken(),'new');
  auth.clearSession();
});

test('lost response and provider outage preserve the same rotation across restart', async t=>{
  const pairs = [];
  const {auth,create,store} = await setup(t,(body,res)=>{
    pairs.push(body);
    if (pairs.length===1) return res.destroy();
    if (pairs.length===2) return res.writeHead(503).end();
    succeed(res);
  });
  assert.equal(await auth.validToken(),'old');
  clearTimeout(auth.renewTimer);
  store.desktopRenewal = JSON.stringify({...auth.renewal(),expiresAt:Date.now()-1});
  const restarted = create();
  await assert.rejects(restarted.validToken(),/temporarily unavailable/);
  assert.ok(restarted.isLoggedIn());
  assert.deepEqual(await Promise.all(Array.from({length:12},()=>restarted.validToken())),Array(12).fill('new'));
  assert.equal(pairs.length,3);
  assert.deepEqual(pairs[0],pairs[1]);
  assert.deepEqual(pairs[0],pairs[2]);
  assert.equal(restarted.renewal().refreshToken,pairs[0].nextToken);
  restarted.clearSession();
});

test('late renewal cannot restore a cleared login or replace a new account',async t=>{
  let auth;
  ({auth}=await setup(t,(_,res)=>{
    auth.clearSession();
    auth.saveAccessToken('other');
    succeed(res);
  }));
  await assert.rejects(auth.validToken(),/Account changed/);
  assert.equal(await auth.validToken(),'other');
  assert.equal(auth.renewal(),null);
});
