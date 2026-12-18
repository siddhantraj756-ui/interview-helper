'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { compareSemver } = require('../src/core/semver');

describe('client semver', () => {
  it('orders versions', () => {
    assert.ok(compareSemver('1.0.25', '1.0.26') < 0);
    assert.ok(compareSemver('1.1.0', '1.0.99') > 0);
    assert.equal(compareSemver('1.0.26', 'v1.0.26'), 0);
  });
});
