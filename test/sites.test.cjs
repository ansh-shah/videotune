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

/* Chrome accepts permissions.request() only if ONE manifest pattern contains
 * the requested pattern (URLPatternSet::ContainsPattern). A "*" scheme means
 * http and https, so "http://*\/*" plus "https://*\/*" never covers it. */
function chromeContains(declared, requested) {
  const parse = p => /^(\*|https?):\/\/([^/]+)(\/.*)$/.exec(p);
  const d = parse(declared);
  const r = parse(requested);
  if (!d || !r) return false;
  const schemes = p => (p === '*' ? ['http', 'https'] : [p]);
  const schemeOk = schemes(r[1]).every(s => schemes(d[1]).includes(s));
  const rHost = r[2].replace(/^\*\./, '');
  const hostOk = d[2] === '*' || d[2] === r[2] || (d[2].startsWith('*.') && !r[2].startsWith('*.') &&
    (rHost === d[2].slice(2) || rHost.endsWith('.' + d[2].slice(2))));
  return schemeOk && hostOk && d[3] === '/*';
}
test('a single declared host permission covers every grant the popup requests', () => {
  const manifest = require('../manifest.json');
  const declared = [...manifest.host_permissions, ...manifest.optional_host_permissions];
  assert.equal(chromeContains('https://*/*', '*://www.paramountplus.com/*'), false, 'checker models Chrome');
  for (const url of ['https://www.paramountplus.com/shows/video/x', 'http://localhost:8080/v', 'https://www.youtube.com/watch?v=1', 'https://nebula.tv/videos/x']) {
    const pattern = sites.derivePattern(url);
    assert.ok(declared.some(d => chromeContains(d, pattern)), `${pattern} is not inside one declared pattern`);
  }
});
