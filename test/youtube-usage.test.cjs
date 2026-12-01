const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

process.env.TZ = 'America/Chicago';
const source = readFileSync(join(__dirname, '../src/background/youtube-usage.js'), 'utf8');
const prefs = readFileSync(join(__dirname, '../src/common/limits.js'), 'utf8');
const desktop = { frameId: 0, tab: { id: 1 }, url: 'https://www.youtube.com/watch?v=a' };
const mobile = { frameId: 0, tab: { id: 2 }, url: 'https://m.youtube.com/watch?v=b' };

function browser(now) {
  let listener;
  const state = {
    now, writes: 0, storage: {}, sync: {},
    async send(message = {}, sender = desktop) {
      return new Promise(resolve => {
        const handled = listener({ type: 'VTX_YT_USAGE', ...message }, sender, resolve);
        assert.equal(handled, true);
      });
    },
    restart() {
      const context = vm.createContext({
        URL,
        Date: class extends Date { static now() { return state.now; } },
        chrome: {
          runtime: { onMessage: { addListener(fn) { listener = fn; } } },
          storage: { sync: { async get() { return structuredClone(state.sync); } }, local: {
            async get() { return structuredClone(state.storage); },
            async set(items) {
              if (state.storageFailure) throw Error('storage unavailable');
              Object.assign(state.storage, structuredClone(items));
              state.writes++;
            }
          } }
        }
      });
      vm.runInContext(prefs, context);
      vm.runInContext(source, context);
    }
  };
  state.restart();
  return state;
}

test('concurrent tabs, retries, late arrivals, and a worker restart preserve the union', async () => {
  const start = Date.parse('2026-09-02T12:00:00-05:00');
  const client = browser(start + 120_000);
  const range = (s, e) => ({ startMs: start + s * 1000, endMs: start + e * 1000 });
  const [, , , snapshot] = await Promise.all([
    client.send(range(30, 90), desktop),
    client.send(range(10, 50), mobile),
    client.send(range(0, 5), desktop),
    client.send()
  ]);
  // From 0 to 5 seconds and from 10 to 90 seconds.
  assert.equal(snapshot.usedMs, 85_000);
  assert.equal(client.writes, 3);
  assert.equal((await client.send(range(15, 80), mobile)).usedMs, 85_000);
  assert.equal(client.writes, 3);
  client.restart();
  assert.equal((await client.send(range(4, 10))).usedMs, 90_000);
  assert.equal((await client.send()).intervals.length, 1);
});

test('counts only the elapsed portion of a report and changes day at local midnight', async () => {
  for (const [start, next] of [
    ['2026-03-08T00:00:00-06:00', '2026-03-09T00:00:00-05:00'],
    ['2026-11-01T00:00:00-05:00', '2026-11-02T00:00:00-06:00']
  ]) {
    const midnight = Date.parse(start);
    const client = browser(midnight + 5_000);
    const snapshot = await client.send({ startMs: midnight - 10_000, endMs: midnight + 10_000 });
    assert.equal(snapshot.usedMs, 5_000);
    assert.equal(snapshot.dayStartMs, midnight);
    assert.equal(snapshot.nextResetMs, Date.parse(next));
    client.now = Date.parse(next);
    assert.equal((await client.send()).usedMs, 0);
    assert.equal((await client.send({ startMs: midnight, endMs: midnight + 5_000 })).usedMs, 0);
  }
});

test('changing time zones keeps playback that falls within the new local day', async t => {
  t.after(() => { process.env.TZ = 'America/Chicago'; });
  const now = Date.parse('2026-07-06T12:00:00-05:00');
  const midnight = Date.parse('2026-07-06T00:00:00-05:00');
  const client = browser(now);
  await client.send({ startMs: midnight, endMs: midnight + 1_000 });
  await client.send({ startMs: now - 1_000, endMs: now });
  process.env.TZ = 'America/Los_Angeles';
  const snapshot = await client.send();
  assert.equal(snapshot.dayStartMs, Date.parse('2026-07-06T00:00:00-07:00'));
  assert.equal(snapshot.usedMs, 1_000);
});

test('only top-level YouTube documents can report valid elapsed intervals', async () => {
  const now = Date.parse('2026-07-06T12:00:00-05:00');
  const client = browser(now);
  const report = { startMs: now - 2_000, endMs: now };
  for (const sender of [
    { ...desktop, frameId: 1 },
    { ...desktop, url: 'https://youtube.com.example.org/' },
    { ...desktop, url: 'https://music.youtube.com/' },
    { ...desktop, url: 'about:blank' },
    { url: 'chrome-extension://extension-id/popup.html' }
  ]) {
    assert.equal((await client.send(report, sender)).ok, false);
  }
  for (const invalid of [
    { startMs: now }, { endMs: now }, { startMs: String(now - 100), endMs: now },
    { startMs: now, endMs: now - 1 }, { startMs: now + 20, endMs: now + 50 }
  ]) {
    assert.equal((await client.send(invalid)).ok, false);
  }
  assert.equal(client.writes, 0);
  assert.equal((await client.send(report, { ...desktop, url: 'https://youtube.com/' })).usedMs, 2_000);
});

test('a failed write can be retried and never grants credit twice', async () => {
  const now = Date.parse('2026-07-06T12:00:00-05:00');
  const client = browser(now);
  const report = { startMs: now - 500, endMs: now };
  client.storageFailure = true;
  assert.equal((await client.send(report)).ok, false);
  delete client.storageFailure;
  assert.equal((await client.send()).usedMs, 0);
  assert.equal((await client.send(report)).usedMs, 500);
  assert.equal((await client.send(report)).usedMs, 500);
  assert.equal(client.writes, 1);
});

test('a fragmented day keeps its total when older intervals are compacted', async () => {
  const midnight = Date.parse('2026-07-06T00:00:00-05:00');
  const client = browser(midnight + 12 * 3_600_000);
  const { ok, ...day } = await client.send();
  assert.equal(ok, true);
  // One millisecond of playback followed by one millisecond of silence.
  for (let i = 0; i < 4096; i++) {
    day.intervals.push([midnight + 2 * i, midnight + 2 * i + 1]);
  }
  day.usedMs = 4096;
  client.storage.youtubeUsage = day;
  const compacted = await client.send({ startMs: midnight + 10_000, endMs: midnight + 10_001 });
  assert.equal(compacted.usedMs, 4097);
  assert.ok(compacted.intervals.length <= 4096);
  assert.ok(compacted.compactedThroughMs > midnight);
  assert.equal((await client.send({ startMs: midnight, endMs: midnight + 1 })).usedMs, 4097);
  // A report received out of order can still fill a gap in the retained ranges.
  assert.equal((await client.send({ startMs: midnight + 8190, endMs: midnight + 8200 })).usedMs, 4106);
});

const MIN = 60_000;
const withSettings = (client, now) => { client.sync.youtubeLimits = { v: 2, now, next: null, nextFrom: 0 }; };

test('an extension gives its full minutes past an overshot limit and stops at the allowance', async () => {
  const now = Date.parse('2026-07-06T12:00:00-05:00');
  const client = browser(now);
  withSettings(client, { daily: true, minutes: Array(7).fill(10), extensions: 2, extensionMinutes: 5 });
  // Nothing is blocked yet, so there is nothing to extend.
  assert.equal((await client.send({ type: 'VTX_YT_EXTEND' })).ok, false);
  await client.send({ startMs: now - 12 * MIN, endMs: now });
  const first = await client.send({ type: 'VTX_YT_EXTEND' });
  assert.equal(first.ok, true);
  // 12 watched + 5 more = 17 allowed, against a 10 minute limit.
  assert.equal(first.bonusMs, 7 * MIN);
  assert.equal(first.extensions, 1);
  // A second request before the five minutes run out spends nothing.
  assert.equal((await client.send({ type: 'VTX_YT_EXTEND' })).ok, false);
  client.now += 5 * MIN;
  await client.send({ startMs: now, endMs: now + 5 * MIN });
  assert.equal((await client.send({ type: 'VTX_YT_EXTEND' })).extensions, 2);
  client.now += 5 * MIN;
  await client.send({ startMs: now + 5 * MIN, endMs: now + 10 * MIN });
  const spent = await client.send({ type: 'VTX_YT_EXTEND' });
  assert.equal(spent.ok, false);
  assert.equal(spent.extensions, 2);
  assert.equal((await client.send({ type: 'VTX_YT_EXTEND' }, { url: 'https://example.com/', frameId: 0, tab: { id: 1 } })).ok, false);
});

test('Shorts time counts toward both totals', async () => {
  const now = Date.parse('2026-07-06T12:00:00-05:00');
  const client = browser(now);
  withSettings(client, { shorts: 'limit', shortsMinutes: 2, extensions: 1, extensionMinutes: 5 });
  await client.send({ startMs: now - 10 * MIN, endMs: now - 5 * MIN });
  const day = await client.send({ startMs: now - 3 * MIN, endMs: now, shorts: true });
  assert.equal(day.usedMs, 8 * MIN);
  assert.equal(day.shorts.usedMs, 3 * MIN);
  const extended = await client.send({ type: 'VTX_YT_EXTEND', shorts: true });
  assert.equal(extended.shortsBonusMs, 6 * MIN);
  assert.equal(extended.bonusMs, 0);
});

test('a bedtime extension survives midnight and then lapses', async () => {
  const now = Date.parse('2026-07-06T23:58:00-05:00');
  const client = browser(now);
  withSettings(client, { bedtime: true, bedStart: 23 * 60, bedEnd: 7 * 60, extensions: 1, extensionMinutes: 5 });
  await client.send({ startMs: now - MIN, endMs: now });
  assert.equal((await client.send({ type: 'VTX_YT_EXTEND' })).passUntil, now + 5 * MIN);
  client.now += 3 * MIN;
  assert.equal((await client.send()).passUntil, now + 5 * MIN);
});

test('finishing a video is offered once a day and only when enabled', async () => {
  const now = Date.parse('2026-07-06T12:00:00-05:00');
  const client = browser(now);
  assert.equal((await client.send({ type: 'VTX_YT_FINISH' })).ok, false);
  withSettings(client, { daily: true, finishMinutes: 10 });
  assert.equal((await client.send({ type: 'VTX_YT_FINISH' })).ok, true);
  assert.equal((await client.send({ type: 'VTX_YT_FINISH' })).ok, false);
});

test('yesterday moves to history with its limit, and an unwatched day leaves no entry', async () => {
  const now = Date.parse('2026-07-06T12:00:00-05:00');
  const client = browser(now);
  // 2026-07-06 is a Monday.
  withSettings(client, { daily: true, minutes: [1, 45, 1, 1, 1, 1, 1] });
  await client.send({ startMs: now - 30 * MIN, endMs: now });
  await client.send({ startMs: now - 60 * MIN, endMs: now - 50 * MIN, shorts: true });
  client.now = Date.parse('2026-07-07T09:00:00-05:00');
  assert.equal((await client.send()).usedMs, 0);
  assert.deepEqual(client.storage.youtubeHistory, {
    '2026-07-06': { usedMs: 40 * MIN, shortsMs: 10 * MIN, limit: 45, extensions: 0 }
  });
  client.now = Date.parse('2026-07-08T09:00:00-05:00');
  await client.send();
  assert.deepEqual(Object.keys(client.storage.youtubeHistory), ['2026-07-06']);
});

test('a ledger saved by 1.3 keeps counting after the upgrade', async () => {
  const now = Date.parse('2026-07-06T12:00:00-05:00');
  const client = browser(now);
  const dayStartMs = Date.parse('2026-07-06T00:00:00-05:00');
  client.storage.youtubeUsage = {
    dayStartMs, nextResetMs: dayStartMs + 24 * 60 * MIN, usedMs: 5 * MIN, compactedThroughMs: dayStartMs,
    intervals: [[now - 20 * MIN, now - 15 * MIN]]
  };
  const day = await client.send({ startMs: now - MIN, endMs: now, shorts: true });
  assert.equal(day.usedMs, 6 * MIN);
  assert.equal(day.shorts.usedMs, MIN);
  assert.equal(day.extensions, 0);
});

test('the report that crosses midnight is split between both days', async () => {
  const midnight = Date.parse('2026-07-07T00:00:00-05:00');
  const client = browser(midnight - 60_000);
  await client.send({ startMs: midnight - 120_000, endMs: midnight - 60_000 });
  client.now = midnight + 10_000;
  const day = await client.send({ startMs: midnight - 60_000, endMs: midnight + 10_000 });
  assert.equal(day.usedMs, 10_000);
  assert.equal(client.storage.youtubeHistory['2026-07-06'].usedMs, 120_000);
});

test('a Shorts extension is refused while Shorts time remains', async () => {
  const now = Date.parse('2026-07-06T12:00:00-05:00');
  const client = browser(now);
  withSettings(client, { shorts: 'limit', shortsMinutes: 10, extensions: 1, extensionMinutes: 5 });
  await client.send({ startMs: now - 3 * MIN, endMs: now, shorts: true });
  const day = await client.send({ type: 'VTX_YT_EXTEND', shorts: true });
  assert.equal(day.ok, false);
  assert.equal(day.extensions, 0);
});
