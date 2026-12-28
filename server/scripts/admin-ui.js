'use strict';

// npm run test:admin-ui. Never use a configured database, Clerk or a real payment gateway.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { assertTestDatabase, query, close } = require('../src/db');
assert.equal(process.env.NODE_ENV, 'test');
assertTestDatabase(process.env.DATABASE_URL);
Object.assign(process.env, { FREE_ACCESS_EMAILS:'', MIN_CLIENT_VERSION:'', OPS_ALERT_WEBHOOK_URL:'' });
const { seed } = require('./preview-admin');
const { createApp } = require('../src/app');
const { createUsageService } = require('../src/usage/sessions');
app.disableHardwareAcceleration();

async function run() {
  const people = await seed();
  const id = people.customer.id;
  const server = createApp().listen(0,'127.0.0.1');
  await require('node:events').once(server,'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/admin';
  const win = new BrowserWindow({ show:false, width:1250,height:870, webPreferences:{sandbox:true,backgroundThrottling:false,offscreen:true} });
  const snapshot = async name => {
    await wait(240);
    const image = await win.webContents.capturePage();
    if (!image.isEmpty()) require('node:fs').writeFileSync(require('node:path').join(app.getPath('temp'),'oc-admin-'+name+'.png'),image.toPNG());
  };
  const js = async code => {
    try { return await win.webContents.executeJavaScript(code); }
    catch (error) {
      console.error('Failed step',code.slice(0,250),await win.webContents.executeJavaScript('document.body.innerText.slice(0,500)'));
      throw error;
    }
  };
  const until = async condition => {
    for(let i=0;i<100;i++){
      if(await js(condition)) return;
      await wait(40);
    }
    throw Error(condition+' · '+await js('document.querySelector("#status").textContent'));
  };
  const login = async role => {
    await win.loadURL(url);
    await js(`window.one=s=>document.querySelector(s);
      window.btn=(label,root=document)=>[...root.querySelectorAll('button')].find(b=>b.offsetWidth && b.textContent===label);
      window.startAdmin(async()=>'test:${role}@preview.opencluely.test', async()=>{if(!window.retryExit)throw Error('offline')})`);
  };
  const click = label => js(`btn('${label}').click()`);
  const tab = async name => {
    await js(`window.prev=one('#tab-${name}');one('[data-tab=${name}]').click()`);
    await until('!prev.isConnected');
  };
  const search = async term => {
    await js(`window.old=one('#results');one('[name=q]').value=${JSON.stringify(term)};btn('Search').click()`);
    await until('!old.isConnected');
  };
  const customer = async () => {
    await search('order_previewa');
    await click('Open');
    await until('!!btn("Refresh account")');
  };
  const submit = async (label,fields={},match='',cancel=false,expectError=false) => {
    await js(`window.editForm=[...document.forms].find(f=>f.offsetWidth && f.getAttribute('aria-label')==='${label}' &&
      (!'${match}' || f.closest('tr').innerText.includes('${match}')));
      if(!editForm) throw Error('Missing form · ${label}');
      for(const [key,value] of Object.entries(${JSON.stringify({reason:'Automated workflow check',...fields})})) {
        const input=editForm.elements.namedItem(key);
        if(value==='firstOption') input.selectedIndex=1; else input.value=value;
      }
      editForm.querySelector('button').click();true`);
    await until('one("dialog").open');
    assert.ok(await js('one("dialog p").textContent.includes("Automated workflow check")'));
    await js(`one('dialog [value=${cancel?'cancel':'confirm'}]').click()`);
    await until(cancel?'!one("dialog").open':expectError?'one("#status").classList.contains("err")':'!editForm.isConnected');
  };
  await login('customer');
  assert.ok(await js('one("#app").hidden && one("#signinNote").textContent.includes("no operator role")'));
  await login('ops');
  for(const term of [id,'pay_previewa','customer@preview.opencluely.test']) {
    await search(term);
    assert.ok(await js('one("#results").innerText.includes("customer@")'));
  }
  await search('<img');
  assert.ok(await js('!one("#results img") && one("#results").textContent.includes("<img")'));
  await customer();
  await js('window.old=one("#account");btn("Refresh account").click()');
  await until('!old.isConnected');
  await search('nobody@example.test');
  assert.ok(await js('!one("#account h2") && one("#resultNote").textContent.includes("No matching")'));
  await customer();
  await js('btn("Suspend account").click()');
  assert.ok(await js('!one("dialog").open'));
  await submit('Suspend account',{},'',true);
  await submit('End open session');
  assert.ok(await js('!!btn("Suspend account")'));
  assert.ok(await js('!btn("End open session")'));
  await submit('Suspend account');
  await submit('Restore account');
  await js(`window.realFetch=window.fetch;
    window.fetch=async (...args)=>{
      const response=await realFetch(...args);
      if(args[0].endsWith('/compensate')){
        window.fetch=realFetch;
        throw Error('response interrupted');
      }
      return response;
    };true`);
  await submit('Grant support time',{minutes:10,validityDays:2},'',false,true);
  await submit('Grant support time',{minutes:10,validityDays:2});
  await js('window.scrollTo(0,0)');
  await snapshot('account');
  await submit('Remove time',{grantId:'firstOption',seconds:120});
  const balance=async()=> (await query("SELECT available_seconds FROM credit_grants WHERE user_id=$1 AND source_type='support'",[id])).rows;
  assert.deepEqual(await balance(),[{available_seconds:480}]);
  console.log('Passed access, lookup, refresh, empty, escaped text, validation, cancel, end, suspend, restore, grant and correction');
  await js(`window.fetch=async (...args)=>{
    const response=await realFetch(...args);
    if(args[0].endsWith('/plans')) await new Promise(resolve=>window.releasePlans=resolve);
    return response;
  };one('[data-tab=plans]').click();one('[data-tab=accounts]').click()`);
  await until('!!window.releasePlans');
  await js('window.fetch=realFetch;window.old=one("#tab-plans");releasePlans();true');
  await until('!old.isConnected');
  assert.ok(await js('one("#tab-plans").hidden && !one("#tab-accounts").hidden'));
  await tab('plans');
  await snapshot('plans');
  await submit('Create revision',{code:'professional',name:'Plus',minutes:180,validityDays:45,rupees:899.50});
  await submit('Enable',{},'Plus');
  assert.deepEqual((await query('SELECT revision FROM plans WHERE enabled')).rows,[{revision:2}]);
  await submit('Disable',{},'Plus');
  await submit('Enable',{},'Professional');
  console.log('Passed plan revision, activation, retirement and disabling');
  await tab('ops');
  await snapshot('operations');
  await click('Open');
  await until('!!btn("Refresh account")');
  await tab('ops');
  await submit('Grant purchased time');
  await submit('Refund second charge');
  await submit('Release holds');
  const stuck = randomUUID();
  await createUsageService().run(id,'start',{id:stuck, deviceId:randomUUID()});
  await query(`UPDATE usage_sessions SET confirmed_at=now()-interval '4 minutes',
    authorized_until=now()-interval '210 seconds',started_at=now()-interval '4 minutes' WHERE id=$1`, [stuck]);
  await query(`WITH p AS (INSERT INTO payments(user_id,amount_paise,status,provider_mode,plan_id,
    plan_code,plan_name,plan_revision,grant_seconds,idempotency_key,razorpay_order_id)
    SELECT user_id,amount_paise,'pending',provider_mode,plan_id,plan_code,plan_name,plan_revision,
    grant_seconds,'pending-test','order_previewd' FROM payments WHERE razorpay_order_id='order_previewa' RETURNING id)
    INSERT INTO payment_attempts(razorpay_payment_id,payment_id,status,updated_at)
    SELECT 'pay_previewd',id,'authorized',now()-interval '30 minutes' FROM p`);
  await click('Refresh issues');
  await until('!!btn("Check with Razorpay")');
  await submit('Check with Razorpay');
  await submit('End session and release holds');
  assert.equal((await query("SELECT status FROM usage_sessions WHERE id=$1",[stuck])).rows[0].status,'timed_out');
  assert.equal((await query("SELECT status FROM payments WHERE razorpay_order_id='order_previewd'")).rows[0].status,'paid');
  assert.ok(await js('one("#tab-ops").innerText.includes("Open issues · 0")'));
  console.log('Passed operations account link, grant recovery, duplicate refund and hold release');
  await js('one("[data-tab=accounts]").click()');
  await customer();
  await submit('Refund',{rupees:125},'order_previewb');
  await js('window.old=one("#account");btn("Check status").click()');
  await until('!old.isConnected');
  assert.ok(await js('one("#account").textContent.includes("processed")'));
  const wallet = require('../src/credits/service').createCreditService();
  const reservationId = randomUUID();
  const {rows:[grant]}=await query(`SELECT g.id FROM credit_grants g JOIN payments p ON p.id::text=g.source_id WHERE p.razorpay_order_id='order_previewa'`);
  await wallet.apply(id,{kind:'reserve',grantId:grant.id,operationId:reservationId,seconds:30});
  await wallet.apply(id,{kind:'consume',reservationId,operationId:randomUUID(),seconds:30});
  await submit('Refund',{rupees:1000},'order_previewa');
  assert.ok(await js('!btn("Approve") && one("#account").textContent.includes("Another finance")'));
  await submit('Reject');
  await submit('Refund',{rupees:1000},'order_previewa');
  await login('finance2');
  await customer();
  await submit('Approve');
  assert.equal(Number((await query("SELECT sum(refunded_paise) total FROM payments")).rows[0].total),112500);
  console.log('Passed partial refund, sync, review, rejection, independent approval and full refund');
  await tab('reports');
  await snapshot('finance');
  assert.ok(await js('one("#tab-reports").innerText.includes("INR 1125.00")'));
  for(const label of ['Since tracking began','Refresh','Last 30 days']){
    await js('window.old=one("#tab-reports");true');
    await click(label);
    await until('!old.isConnected');
  }
  win.setContentSize(390,740);
  await wait(200);
  assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'));
  await js('one("[data-tab=accounts]").click()');
  await customer();
  assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'));
  await snapshot('narrow');
  await login('viewer');
  await customer();
  assert.ok(await js('!one("#account form")'));
  await tab('plans');
  assert.ok(await js('!one("#tab-plans form")'));
  await tab('reports');
  assert.ok(await js('!one(".metrics") && one("#tab-reports").innerText.includes("refund.approve")'));
  await wait(200);
  assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'));
  await click('Sign out');
  await until('one("#status").innerText.includes("Sign out failed") && !one("#signout").disabled');
  const loaded = require('node:events').once(win.webContents,'did-finish-load');
  await js('window.retryExit=true;btn("Sign out").click()');
  await loaded;
  assert.ok(await js('document.querySelector("#app").hidden && !document.querySelector("#who").textContent'));
  console.log('Passed finance periods, audit, read-only role and narrow layout');
  win.destroy();
  server.close();
  await close();
}
app.whenReady().then(run).then(()=>app.exit(0)).catch(error=>{console.error(error);app.exit(1)});
