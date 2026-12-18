const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  defaultShareSubtitleIndex,
  shareSubtitleSelectKey,
  shareSubtitleIndexFromSelectKey,
} = require('../dist/webserver/shareSubtitles');

describe('shareSubtitles defaults', () => {
  it('defaults to No subtitles (null index)', () => {
    assert.equal(defaultShareSubtitleIndex(), null);
    assert.equal(shareSubtitleSelectKey(null), 'none');
  });

  it('round-trips select keys', () => {
    assert.equal(shareSubtitleIndexFromSelectKey('none'), null);
    assert.equal(shareSubtitleIndexFromSelectKey('3'), 3);
    assert.equal(shareSubtitleSelectKey(2), '2');
  });
});
