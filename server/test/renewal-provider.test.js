'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID, randomBytes} = require('node:crypto');

test('Clerk outages allow retry while inactive and mismatched sessions revoke access', async t => {
  process.env.DESKTOP_SESSION_SECRET = randomUUID();
  const subject = 'user_' + randomUUID();
  const row = {id:randomUUID(),subject,clerk_session:'sid',status:'active'};
  let session, deletes = 0, updates = 0;
  t.mock.method(require('../src/db'),'query',async sql=>{
    if (sql.startsWith('DELETE')) deletes++;
    if (sql.startsWith('UPDATE')) updates++;
    return {rows:[row],rowCount:1};
  });
  const clerk = require('../src/auth/clerk');
  t.mock.method(clerk,'getClerkClient',()=>({sessions:{async getSession(id) {
    assert.equal(id,row.clerk_session);
    if (session instanceof Error) throw session;
    return session;
  }}}));
  t.mock.method(clerk,'getClerkUserProfile',async()=>({subject}));
  const {renew} = require('../src/auth/renewal');
  const rotate = () => renew(randomBytes(32).toString('base64url'),randomBytes(32).toString('base64url'));
  session = Error('offline');
  await assert.rejects(rotate(),/offline/);
  assert.equal(deletes,0);
  session = {userId:subject,status:'active'};
  assert.ok((await rotate()).token);
  for (session of [{userId:subject,status:'revoked'}, {userId:'other',status:'active'},
    Object.assign(Error('gone'),{status:404})]) {
    await assert.rejects(rotate(),{code:'AUTH_REQUIRED'});
  }
  assert.equal(deletes,3);
  assert.equal(updates,1);
});
