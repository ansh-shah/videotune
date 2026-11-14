const test = require('node:test');
const assert = require('node:assert/strict');
const { context, load } = require('./helpers.cjs');
const ctx = context();
load(ctx, 'src/common/sites.js');
const sites = ctx.VTX.sites;

test('optional permission scope stays on the exact hostname, including shared hosting', () => {
  for (const host of ['www.example.com', 'alice.github.io', 'alice.blogspot.com', 'video.example.co.za', 'localhost', '127.0.0.1', '[::1]']) {
    assert.equal(sites.derivePattern(`https://${host}/watch?a=1`), `*://${host}/*`);
    assert.equal(sites.derivePattern(`https://${host}/watch`, 'domain'), `*://${host}/*`);
  }
});
test('restricted and malformed URLs cannot generate grants', () => {
  for (const url of ['chrome://extensions', 'file:///tmp/video.mp4', 'about:blank', 'javascript:alert(1)', 'not a URL']) {
    assert.equal(sites.derivePattern(url), null);
  }
});
test('only exact optional hosts and the two declared built-in wildcards are allowed', () => {
  for (const pattern of ['*://video.example.com/*', '*://localhost/*', '*://[::1]/*', '*://*.youtube.com/*', '*://*.nebula.tv/*']) {
    assert.equal(sites.isAllowedPattern(pattern), true, pattern);
  }
  for (const pattern of ['<all_urls>', '*://*/*', '*://*.github.io/*', '*://*.com/*', '*://user@example.com/*', '*://example.com:8080/*', '*://example.com/path', '*://EXAMPLE.com/*']) {
    assert.equal(sites.isAllowedPattern(pattern), false, pattern);
  }
});
test('matching respects exact hosts and domain boundaries', () => {
  assert.equal(sites.matchesUrl('*://video.example.com/*', 'https://video.example.com/watch'), true);
  assert.equal(sites.matchesUrl('*://video.example.com/*', 'https://other.video.example.com/watch'), false);
  assert.equal(sites.matchesUrl('*://*.youtube.com/*', 'https://www.youtube.com/watch?v=1'), true);
  assert.equal(sites.matchesUrl('*://*.youtube.com/*', 'https://notyoutube.com/watch'), false);
  assert.equal(sites.matchesUrl('*://video.example.com/*', 'ftp://video.example.com/watch'), false);
});
