const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { resetShareMode } = require('../dist/webserver/shareMode');

describe('resetShareMode', () => {
  it('starts unset on Lounge so destination radio is required', () => {
    assert.equal(resetShareMode(true), null);
  });

  it('defaults to watchTogether on FriendPlay (no radio)', () => {
    assert.equal(resetShareMode(false), 'watchTogether');
  });
});
