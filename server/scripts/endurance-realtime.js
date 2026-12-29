'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const WebSocket = require('ws');

module.exports = async function realtime({email, seconds, grant, check, log, thresholds}) {
  const smoke = seconds === 45;
  Object.assign(process.env, {
    PAYMENT_PROVIDER:'razorpay_test', RAZORPAY_KEY_ID:'rzp_test_endurance',
    RAZORPAY_KEY_SECRET:'fixture', RAZORPAY_WEBHOOK_SECRET:'fixture', FREE_ACCESS_EMAILS:'',
    DESKTOP_SESSION_TTL_SECONDS:smoke?'60':'3600', GEMINI_MODEL:'fixture',
    PROVIDER_RATES_INR:JSON.stringify({'gemini/fixture':{input:10,output:20},'azure/speech':{hour:36}})
  });
  // Keep authentication, session timers, HTTP, speech transport and metering real.
  // Substitute only external services. Never operate the desktop microphone.
  require('../src/speech/azure-recognizer').createAzureRecognizer = () => ({
    async start(){},async stop(){},write(){}
  });
  global.fetch = async url => {
    assert.equal(new URL(url).hostname,'generativelanguage.googleapis.com');
    const result={candidates:[{content:{parts:[{text:'test answer'}]}}],usageMetadata:{promptTokenCount:10,totalTokenCount:15}};
    return new Response('data: '+JSON.stringify(result)+'\n\n');
  };
  const { startTestServer, request, testToken, query } = require('../test/helpers');
  const { verifyDesktopSession } = require('../src/auth/desktop-session');
  const AuthService = require('../../src/services/auth.service');
  const ctx = await startTestServer();
  const wss = require('../src/speech/ws').attachSpeechWebSocket(ctx.server);
  const store = {};
  const auth = new AuthService({getApiBaseUrl:()=>ctx.baseUrl,
    credentialStore:{get:k=>store[k],save:o=>Object.assign(store,o)}});
  let renewals=0, beats=0, chats=0, frames=0;
  ctx.server.prependListener('request',(req,res)=>{
    const route=req.url;
    res.on('finish',()=>{
      if(res.statusCode!==200) return;
      if(route==='/auth/desktop/renew') log('renewed',{renewals:++renewals});
      if(route.endsWith('/heartbeat')) log('heartbeat',{beats:++beats});
    });
  });
  const state=randomUUID();
  assert.equal((await request(ctx.port,'POST','/auth/desktop/handoff',{body:{state,token:testToken(email)}})).status,200);
  const {user}=await auth.pollLogin(state,{timeoutMs:10000});
  const loginId=verifyDesktopSession(auth.getAccessToken()).loginId;
  assert.ok(loginId);
  await grant(user.id);
  const start=Date.now();
  assert.equal((await auth.usage.send('start')).managed,true);
  const sessionId=auth.usage.state.session.id;
  const headers=()=>({Authorization:'Bearer '+auth.getAccessToken(),'x-client-version':'1.0.33',...auth.usage.managedHeaders()});
  const post=(route,body)=>request(ctx.port,'POST','/v1/'+route,{headers:headers(),body});
  const speech=await post('speech/sessions',{autoRespond:false});
  assert.equal(speech.status,201);
  const socket=new WebSocket(ctx.baseUrl.replace('http:', 'ws:')+'/v1/speech/ws?sessionId='+speech.json.sessionId,{headers:headers()});
  await once(socket,'open');
  log('connected',{sessionId,expectedEnd:new Date(start+seconds*1000),firstRenewal:new Date(auth.renewal().renewAt)});
  let nextCheck=0,nextChat=0;
  for(;;){
    const elapsed=(Date.now()-start)/1000;
    const snap=auth.usage.snapshot();
    assert.ok(elapsed<seconds+20,'session overrun');
    assert.ok(!snap.error,'session error');
    assert.equal(auth.usage.state.session.id,sessionId);
    if(snap.status==='exhausted') break;
    assert.equal(snap.status,'active');
    thresholds(snap.remainingSeconds);
    if(elapsed<seconds-2){
      assert.equal(socket.readyState,WebSocket.OPEN);
      assert.equal(verifyDesktopSession(auth.getAccessToken()).loginId,loginId);
      socket.send(Buffer.alloc(3200));
      frames++;
      if(elapsed>=nextChat) {
        const response=await post('ai/responses',{text:'test',...(chats%2?{imageBase64:'AAAA'}:{})});
        assert.equal(response.status,200);
        assert.match(response.raw,/test answer/);
        assert.match(response.raw,/"done"/);
        nextChat+=smoke?21:300;
        log('chat',{chats:++chats});
      }
      if(elapsed>=nextCheck) {
        await check(user.id,sessionId);
        nextCheck+=smoke?16:60;
      }
    }
    await wait(1000);
  }
  await check(user.id,sessionId,true);
  assert.ok(renewals >= (smoke?1:3));
  assert.ok(beats >= Math.floor(seconds/16));
  assert.equal((await post('ai/responses',{text:'blocked'})).status,403);
  for(let i=0;i<50 && socket.readyState!==WebSocket.CLOSED;i++) await wait(100);
  assert.equal(socket.readyState,WebSocket.CLOSED);
  const {rows:[cost]}=await query(`SELECT sum(audio_bytes)::int bytes, sum(images)::int images,
    sum(input_tokens)::int tokens, sum(cost_inr)::float8 price,
    count(*) filter(where outcome!='completed' or cost_inr is null)::int incomplete
    FROM provider_usage WHERE session_id=$1`,[sessionId]);
  assert.equal(cost.incomplete,0);
  assert.equal(cost.bytes,frames*3200);
  assert.equal(cost.images,Math.floor(chats/2));
  assert.equal(cost.tokens,chats*10);
  assert.ok(Math.abs(cost.price-(frames*0.001+chats*0.0002))<1e-7);
  log('meter',{...cost,simulated:true});
  wss.close();
  await ctx.close();
  return {beats,renewals,chats,frames,charged:seconds};
};
