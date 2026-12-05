const test = require('node:test');
const assert = require('node:assert/strict');
const { context, load } = require('./helpers.cjs');

function updates() {
  const ctx = context();
  load(ctx, 'src/options/updates.js');
  return ctx.VTX.updates;
}

test('versions compare by number, not as text', () => {
  const { compareVersions } = updates();
  assert.equal(compareVersions('2.10.0', '2.9.0'), 1);
  assert.equal(compareVersions('2.0.0', '2.0.0'), 0);
  assert.equal(compareVersions('2.0', '2.0.0'), 0);
  assert.equal(compareVersions('1.9.9', '2.0.0'), -1);
});

test('only plain release tags count as versions', () => {
  const { versionFromTag } = updates();
  assert.equal(versionFromTag('v2.1.0'), '2.1.0');
  for (const tag of ['2.1.0', 'v2.1', 'v2.1.0-beta', 'latest', undefined]) assert.equal(versionFromTag(tag), null);
});

test('the status says what to do next', () => {
  const { describe } = updates();
  assert.match(describe('2.0.0', '2.0.0', '2.1.0').text, /2\.1\.0 is out\. Double-click Update VideoTune/);
  assert.equal(describe('2.0.0', '2.0.0', '2.1.0').reload, false);
  assert.equal(describe('2.0.0', '2.0.0', '2.0.0').text, 'This is the latest release.');
  assert.match(describe('2.2.0', '2.2.0', '2.1.0').text, /newer than the latest release/);
  assert.match(describe('2.0.0', '2.0.0', 'error').text, /Couldn't reach GitHub/);
  assert.match(describe('2.0.0', '2.0.0', null).text, /Check GitHub/);
});

test('new files in the folder ask for a reload, even before checking GitHub', () => {
  const { describe } = updates();
  const view = describe('2.0.0', '2.1.0', null);
  assert.equal(view.reload, true);
  assert.match(view.text, /2\.1\.0 is in the folder\. Click Reload/);
  assert.equal(describe('2.0.0', null, null).reload, false, 'an unreadable manifest is not an update');
});
