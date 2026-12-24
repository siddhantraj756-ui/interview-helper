const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

// Load helpers first to isolate the test environment.
require('./helpers');
const { hasFreeAccess } = require('../src/config/access');
const { toPublicUser } = require('../src/users/service');

describe('free access + entitlements', () => {
  it('grants free access only to listed emails', () => {
    const previous = process.env.FREE_ACCESS_EMAILS;
    process.env.FREE_ACCESS_EMAILS = 'tester@opencluely.test, Other@Example.com';
    try {
      assert.equal(hasFreeAccess('tester@opencluely.test'), true);
      assert.equal(hasFreeAccess('OTHER@example.com'), true);
      assert.equal(hasFreeAccess('stranger@example.com'), false);
      assert.equal(hasFreeAccess(''), false);
      assert.equal(hasFreeAccess(null), false);
    } finally {
      process.env.FREE_ACCESS_EMAILS = previous;
    }
  });

  it('marks complimentary users as managedAi + managedSpeech', () => {
    const previous = process.env.FREE_ACCESS_EMAILS;
    process.env.FREE_ACCESS_EMAILS = 'free@opencluely.test';
    process.env.AZURE_SPEECH_KEY = process.env.AZURE_SPEECH_KEY || 'k';
    process.env.AZURE_SPEECH_REGION = process.env.AZURE_SPEECH_REGION || 'eastus';
    try {
      const me = toPublicUser(
        { id: 'u1', email: 'free@opencluely.test', status: 'active' },
        null,
        { displayName: 'Free' }
      );
      assert.equal(me.entitlements.managedAi, true);
      assert.equal(me.entitlements.managedSpeech, true);
      assert.equal(me.entitlements.complimentary, true);
      assert.equal(me.subscription?.planCode, 'tester');
    } finally {
      process.env.FREE_ACCESS_EMAILS = previous;
    }
  });

  it('denies managed AI for non-subscriber without free access', () => {
    const previous = process.env.FREE_ACCESS_EMAILS;
    process.env.FREE_ACCESS_EMAILS = '';
    try {
      const me = toPublicUser(
        { id: 'u2', email: 'payer@example.com', status: 'active' },
        null,
        {}
      );
      assert.equal(me.entitlements.managedAi, false);
      assert.equal(me.entitlements.managedSpeech, false);
      assert.equal(me.subscription, null);
    } finally {
      process.env.FREE_ACCESS_EMAILS = previous;
    }
  });

  it('grants managed AI for active subscription', () => {
    const previous = process.env.FREE_ACCESS_EMAILS;
    process.env.FREE_ACCESS_EMAILS = '';
    try {
      const me = toPublicUser(
        { id: 'u3', email: 'paid@example.com', status: 'active' },
        {
          id: 'sub1',
          plan_code: 'pro',
          status: 'active',
          period_start: new Date(),
          period_end: new Date(Date.now() + 60000),
          cancel_at_period_end: false,
        },
        {}
      );
      assert.equal(me.entitlements.managedAi, true);
      assert.equal(me.subscription.planCode, 'pro');
      assert.equal(me.subscription.status, 'active');
    } finally {
      process.env.FREE_ACCESS_EMAILS = previous;
    }
  });
});
