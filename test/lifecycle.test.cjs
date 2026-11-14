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
test('built-in sites cannot be removed through internal messages', async () => {
  const pattern = '*://*.youtube.com/*';
  const app = background({ permissions: [pattern] });
  await app.send({ type: 'VTX_ENABLE_SITE', pattern });
  assert.equal((await app.send({ type: 'VTX_DISABLE_SITE', pattern })).reason, 'built-in-site');
  assert.equal(app.registered.size, 1);
  assert.ok(app.permissions.has(pattern));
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
