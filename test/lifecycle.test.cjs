const test = require('node:test');
const assert = require('node:assert/strict');
const { background } = require('./helpers.cjs');

test('enable registers the exact grant and disable tears down before dropping permission', async () => {
  const pattern = '*://video.example.com/*';
  const app = background({ permissions: [pattern], tabs: [
    { id: 1, url: 'https://video.example.com/watch' }, { id: 2, url: 'https://other.example.com/' }, { id: 3 }
  ] });
  const enabled = await app.send({ type: 'VTX_ENABLE_SITE', pattern, tabId: 1 });
  assert.equal(enabled.ok, true);
  assert.equal(app.registered.size, 1);
  const registration = [...app.registered.values()][0];
  assert.deepEqual(registration.matches, [pattern]);
  assert.ok(registration.js.includes('src/common/sites.js'));
  const disabled = await app.send({ type: 'VTX_DISABLE_SITE', pattern });
  assert.equal(disabled.ok, true);
  assert.equal(app.registered.size, 0);
  assert.equal(app.data.sites[pattern], undefined);
  assert.deepEqual(app.messages.map(message => message.tabId), [1, 3]);
  assert.ok(app.messages.every(message => message.pattern === pattern));
  assert.ok(app.calls.indexOf('teardown') < app.calls.indexOf('remove-permission'));
});
test('missing grants and registration failures do not create enabled entries', async () => {
  const pattern = '*://video.example.com/*';
  const denied = background();
  assert.equal((await denied.send({ type: 'VTX_ENABLE_SITE', pattern })).ok, false);
  assert.equal(denied.data.sites, undefined);
  const failed = background({ permissions: [pattern], failRegistration: true });
  assert.equal((await failed.send({ type: 'VTX_ENABLE_SITE', pattern })).ok, false);
  assert.equal(failed.data.sites, undefined);
});
test('concurrent enables retain both sites and repeated enable is idempotent', async () => {
  const a = '*://a.example.com/*', b = '*://b.example.com/*';
  const app = background({ permissions: [a, b] });
  const results = await Promise.all([a, b, a].map(pattern => app.send({ type: 'VTX_ENABLE_SITE', pattern })));
  assert.ok(results.every(result => result.ok));
  assert.deepEqual(Object.keys(app.data.sites).sort(), [a, b]);
  assert.equal(app.registered.size, 2);
});
test('broad optional patterns are rejected even with a grant', async () => {
  const pattern = '*://*.github.io/*';
  const app = background({ permissions: [pattern] });
  assert.equal((await app.send({ type: 'VTX_ENABLE_SITE', pattern })).ok, false);
  assert.equal(app.registered.size, 0);
});
test('a built-in site can be turned off and on again without touching its permission', async () => {
  const pattern = '*://*.youtube.com/*';
  const app = background({ permissions: [pattern] });
  app.chrome.runtime.onInstalled.emit({ reason: 'install' });
  assert.equal((await app.send({ type: 'VTX_DISABLE_SITE', pattern })).ok, true);
  assert.equal(app.registered.size, 0);
  assert.ok(app.permissions.has(pattern));
  app.chrome.runtime.onInstalled.emit({ reason: 'update' });
  assert.equal((await app.send({ type: 'VTX_LIST_SITES' })).sites[pattern], undefined);
  assert.equal((await app.send({ type: 'VTX_ENABLE_SITE', pattern })).ok, true);
  assert.equal(app.registered.size, 1);
  assert.equal(app.ctx.VTX.sites.derivePattern('https://www.youtube.com/watch?v=1'), pattern);
});
test('turning a site back on reaches every open tab on it', async () => {
  const pattern = '*://*.youtube.com/*';
  const app = background({ permissions: [pattern], tabs: [
    { id: 1, url: 'https://www.youtube.com/watch?v=1' }, { id: 2, url: 'https://m.youtube.com/' },
    { id: 3, url: 'https://example.com/' }, { id: 4 }
  ] });
  const injected = [];
  app.chrome.scripting.executeScript = async injection => { injected.push(injection.target.tabId); };
  await app.send({ type: 'VTX_ENABLE_SITE', pattern, tabId: 1 });
  assert.deepEqual(injected.sort(), [1, 2]);
});
test('locked limits keep YouTube on but leave other sites alone', async () => {
  const youtube = '*://*.youtube.com/*', nebula = '*://*.nebula.tv/*';
  const app = background({ permissions: [youtube, nebula] });
  for (const pattern of [youtube, nebula]) await app.send({ type: 'VTX_ENABLE_SITE', pattern });
  app.data.youtubeLimits = { v: 2, now: { lock: true, daily: true }, next: null, nextFrom: 0 };
  assert.equal((await app.send({ type: 'VTX_DISABLE_SITE', pattern: youtube })).reason, 'locked');
  assert.equal((await app.send({ type: 'VTX_DISABLE_SITE', pattern: nebula })).ok, true);
  assert.equal(app.registered.size, 1);
});
test('a whole-domain site saved by an earlier build survives the upgrade, and TLD wildcards do not', async () => {
  const saved = '*://*.example.com/*', tld = '*://*.com/*';
  const app = background({ permissions: [saved, tld] });
  app.data.seeded = true;
  app.data.sites = {
    [saved]: { id: 'vtx-a', host: 'example.com', scope: 'domain' },
    [tld]: { id: 'vtx-b', host: 'com', scope: 'domain' }
  };
  app.chrome.runtime.onInstalled.emit({ reason: 'update' });
  const listed = await app.send({ type: 'VTX_LIST_SITES' });
  assert.deepEqual(Object.keys(listed.sites), [saved]);
  assert.deepEqual([...app.registered.keys()], ['vtx-a']);
});
test('revoking permission removes its site and registration', async () => {
  const pattern = '*://video.example.com/*';
  const app = background({ permissions: [pattern] });
  await app.send({ type: 'VTX_ENABLE_SITE', pattern });
  app.permissions.delete(pattern);
  app.chrome.permissions.onRemoved.emit({ origins: [pattern] });
  const listed = await app.send({ type: 'VTX_LIST_SITES' });
  assert.equal(listed.sites[pattern], undefined);
  assert.equal(app.registered.size, 0);
});
test('installation seeds built-in sites and startup restores their registrations', async () => {
  const permissions = ['*://*.youtube.com/*', '*://*.nebula.tv/*'];
  const app = background({ permissions });
  app.chrome.runtime.onInstalled.emit({ reason: 'install' });
  const listed = await app.send({ type: 'VTX_LIST_SITES' });
  assert.deepEqual(Object.keys(listed.sites).sort(), [...permissions].sort());
  assert.ok(Object.values(listed.sites).every(site => site.required));
  assert.equal(app.registered.size, 2);
  app.registered.clear();
  app.chrome.runtime.onStartup.emit();
  await app.send({ type: 'VTX_LIST_SITES' });
  assert.equal(app.registered.size, 2);
});
test('a granted permission enables its host even if the popup closes', async () => {
  const pattern = '*://video.example.com/*';
  const app = background({ permissions: [pattern] });
  app.chrome.permissions.onAdded.emit({ origins: [pattern] });
  const listed = await app.send({ type: 'VTX_LIST_SITES' });
  assert.ok(listed.sites[pattern]);
  assert.equal(app.registered.size, 1);
});
