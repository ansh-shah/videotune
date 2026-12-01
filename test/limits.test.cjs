const test = require('node:test');
const assert = require('node:assert/strict');
const { context, load } = require('./helpers.cjs');
process.env.TZ = 'America/Chicago';

function limits(sync = {}) {
  const listeners = new Set();
  const chrome = { storage: { sync: {
    get: async () => structuredClone(sync),
    set: async values => { Object.assign(sync, structuredClone(values)); },
    onChanged: { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) }
  } } };
  const ctx = context({ chrome });
  load(ctx, 'src/common/limits.js');
  return { L: ctx.VTX.limits, sync };
}
const plain = value => JSON.parse(JSON.stringify(value));
const at = text => Date.parse(text);

test('limits from 1.3 carry over without getting looser', async () => {
  const { L } = limits({ youtubeDailyMinutes: 45, youtubeBlockShorts: true });
  const settings = await L.read();
  assert.equal(settings.daily, true);
  assert.deepEqual(plain(settings.minutes), Array(7).fill(45));
  assert.equal(settings.shorts, 'block');
  assert.equal(settings.extensions, 0);
  const fresh = await limits().L.read();
  assert.equal(fresh.daily, false);
  assert.equal(fresh.shorts, 'allow');
});

test('stored garbage falls back per field and bad saves are rejected', async () => {
  const { L, sync } = limits();
  const settings = L.normalize({ daily: 'yes', minutes: [1, 2], shorts: 'maybe', extensions: -1, bedStart: 1440, breakEvery: 30 });
  assert.equal(settings.daily, false);
  assert.equal(settings.minutes.length, 7);
  assert.equal(settings.shorts, 'allow');
  assert.equal(settings.breakEvery, 30);
  await assert.rejects(L.save({ extensions: 1.5 }));
  await assert.rejects(L.save({ minutes: [1, 2, 3] }));
  await assert.rejects(L.save({ unknown: 1 }));
  assert.equal(sync.youtubeLimits, undefined);
  await L.save({ minutes: [null, 0, 1440, 1, 1, 1, 1] });
  assert.deepEqual(sync.youtubeLimits.now.minutes, [null, 0, 1440, 1, 1, 1, 1]);
});

test('each weekday has its own limit', () => {
  const { L } = limits();
  const settings = L.normalize({ daily: true, minutes: [90, 30, 31, 32, 33, 34, null] });
  assert.equal(L.dayLimit(settings, at('2026-11-29T12:00:00-06:00')), 90);
  assert.equal(L.dayLimit(settings, at('2026-11-30T00:00:00-06:00')), 30);
  assert.equal(L.dayLimit(settings, at('2026-12-05T23:59:00-06:00')), null);
  assert.equal(L.dailyLeft(settings, { dayStartMs: at('2026-12-05T00:00:00-06:00'), usedMs: 9e9 }), Infinity);
});

test('bedtime handles overnight and same-day windows and their edges', () => {
  const { L } = limits();
  const night = L.normalize({ bedtime: true, bedStart: 23 * 60, bedEnd: 7 * 60 });
  const check = (settings, time) => L.bedtime(settings, at(time));
  assert.equal(check(night, '2026-11-30T22:59:59-06:00').active, false);
  assert.equal(check(night, '2026-11-30T22:59:00-06:00').changesAt, at('2026-11-30T23:00:00-06:00'));
  assert.equal(check(night, '2026-11-30T23:00:00-06:00').active, true);
  assert.equal(check(night, '2026-11-30T23:30:00-06:00').changesAt, at('2026-12-01T07:00:00-06:00'));
  assert.equal(check(night, '2026-12-01T06:59:59-06:00').active, true);
  assert.equal(check(night, '2026-12-01T07:00:00-06:00').active, false);
  const work = L.normalize({ bedtime: true, bedStart: 9 * 60, bedEnd: 17 * 60 });
  assert.equal(check(work, '2026-11-30T12:00:00-06:00').active, true);
  assert.equal(check(work, '2026-11-30T18:00:00-06:00').active, false);
  assert.equal(L.bedtime(L.normalize({ bedtime: true, bedStart: 60, bedEnd: 60 }), Date.now()).active, false);
});

test('without the lock every change applies at once', () => {
  const { L } = limits();
  const now = at('2026-11-30T12:00:00-06:00');
  const record = L.schedule(null, { daily: true, minutes: Array(7).fill(30) }, now);
  const looser = L.schedule(record, { daily: false }, now);
  assert.equal(looser.next, null);
  assert.equal(L.resolve(looser, now).daily, false);
});

test('with the lock, stricter parts apply now and looser parts wait for midnight', () => {
  const { L } = limits();
  const now = at('2026-11-30T12:00:00-06:00');
  const midnight = at('2026-12-01T00:00:00-06:00');
  const locked = L.schedule(null, {
    daily: true, minutes: [60, 60, 60, 60, 60, 60, 60], shorts: 'block', extensions: 1,
    bedtime: true, bedStart: 23 * 60, bedEnd: 7 * 60, breakEvery: 30, lock: true
  }, now);
  assert.equal(L.resolve(locked, now).lock, true);
  const wanted = {
    ...L.resolve(locked, now), minutes: [120, 30, 60, 60, 60, 60, null], shorts: 'allow', extensions: 5,
    bedStart: 22 * 60, breakEvery: 0, lock: false
  };
  const changed = L.schedule(locked, wanted, now);
  const today = L.resolve(changed, now);
  assert.deepEqual(plain(today.minutes), [60, 30, 60, 60, 60, 60, 60]);
  assert.equal(today.shorts, 'block');
  assert.equal(today.extensions, 1);
  assert.equal(today.bedStart, 22 * 60);   // a longer bedtime is stricter
  assert.equal(today.breakEvery, 30);
  assert.equal(today.lock, true);
  assert.equal(L.resolve(changed, midnight - 1).lock, true);
  const tomorrow = L.resolve(changed, midnight);
  assert.deepEqual(plain(tomorrow.minutes), wanted.minutes);
  assert.equal(tomorrow.shorts, 'allow');
  assert.equal(tomorrow.lock, false);
});

test('saving twice before midnight cannot slip a looser limit through', () => {
  const { L } = limits();
  const now = at('2026-11-30T12:00:00-06:00');
  const locked = L.schedule(null, { daily: true, minutes: Array(7).fill(30), lock: true }, now);
  const first = L.schedule(locked, { ...L.resolve(locked, now), lock: false }, now);
  const second = L.schedule(first, { ...L.pending(first, now), daily: false }, now + 1000);
  assert.equal(L.resolve(second, now + 1000).daily, true);
  assert.equal(L.resolve(second, now + 1000).lock, true);
});

test('a bedtime window that moves covers both times until midnight', () => {
  const { L } = limits();
  const now = at('2026-11-30T12:00:00-06:00');
  const locked = L.schedule(null, { bedtime: true, bedStart: 23 * 60, bedEnd: 7 * 60, lock: true }, now);
  const moved = L.schedule(locked, { ...L.resolve(locked, now), bedStart: 60, bedEnd: 9 * 60 }, now);
  assert.equal(L.resolve(moved, now).bedStart, 23 * 60);
  assert.equal(L.resolve(moved, now).bedEnd, 9 * 60);
  assert.equal(L.resolve(moved, at('2026-12-01T00:00:00-06:00')).bedStart, 60);
  const apart = L.schedule(locked, { ...L.resolve(locked, now), bedStart: 12 * 60, bedEnd: 13 * 60 }, now);
  assert.equal(L.resolve(apart, now).bedStart, 23 * 60);
  assert.equal(L.resolve(apart, now).bedEnd, 7 * 60);
});

test('undoing a waiting change keeps the current limits', async () => {
  const { L, sync } = limits();
  await L.save({ daily: true, minutes: Array(7).fill(30), lock: true });
  await L.save({ daily: false });
  assert.ok(sync.youtubeLimits.next);
  await L.discardPending();
  assert.equal(sync.youtubeLimits.next, null);
  assert.equal(sync.youtubeLimits.now.daily, true);
});

test('quick successive saves both land', async () => {
  const { L, sync } = limits();
  await Promise.all([L.save({ breakEvery: 30 }), L.save({ warnMinutes: 10 })]);
  assert.equal(sync.youtubeLimits.now.breakEvery, 30);
  assert.equal(sync.youtubeLimits.now.warnMinutes, 10);
});

test('durations read naturally', () => {
  const { L } = limits();
  assert.equal(L.duration(0), '0 min');
  assert.equal(L.duration(59.6), '1 h');
  assert.equal(L.duration(80), '1 h 20 min');
});
