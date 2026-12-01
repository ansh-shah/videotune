/* YouTube watch-limit settings: defaults, validation, storage, and the pure
 * date maths shared by the worker, the content script and the UI pages. */
(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});
  if (VTX.limits) return;

  const KEY = 'youtubeLimits';
  const OLD_DAILY = 'youtubeDailyMinutes';
  const OLD_SHORTS = 'youtubeBlockShorts';
  const DAY_MINUTES = 1440;
  const MINUTE = 60000;
  const BREAK_GAP_MS = 5 * MINUTE;

  const DEFAULTS = {
    daily: false,
    // Sunday to Saturday. 0 allows no watching; null means no limit that day.
    minutes: [60, 60, 60, 60, 60, 60, 60],
    shorts: 'allow',
    shortsMinutes: 15,
    extensions: 2,
    extensionMinutes: 5,
    extensionWait: 10,
    finishMinutes: 0,
    warnMinutes: 5,
    timer: 'ending',
    breakEvery: 0,
    bedtime: false,
    bedStart: 23 * 60,
    bedEnd: 7 * 60,
    lock: false,
    history: false
  };

  const SHORTS_ORDER = ['allow', 'limit', 'block'];
  const TIMERS = ['off', 'ending', 'always'];
  const RANGES = {
    shortsMinutes: [1, DAY_MINUTES],
    extensions: [0, 10],
    extensionMinutes: [1, 60],
    extensionWait: [0, 120],
    finishMinutes: [0, 60],
    warnMinutes: [0, 60],
    breakEvery: [0, 240],
    bedStart: [0, DAY_MINUTES - 1],
    bedEnd: [0, DAY_MINUTES - 1]
  };

  function isYouTubeHost(hostname) {
    return hostname === 'www.youtube.com' || hostname === 'm.youtube.com' || hostname === 'youtube.com';
  }

  function inRange(value, range) {
    return Number.isInteger(value) && value >= range[0] && value <= range[1];
  }

  function validDayLimit(value) {
    return value === null || inRange(value, [0, DAY_MINUTES]);
  }

  /** Complete, valid settings from anything that might be in storage. */
  function normalize(raw) {
    const input = raw && typeof raw === 'object' ? raw : {};
    const out = { ...DEFAULTS, minutes: DEFAULTS.minutes.slice() };
    for (const key of ['daily', 'bedtime', 'lock', 'history']) {
      if (typeof input[key] === 'boolean') out[key] = input[key];
    }
    for (const key in RANGES) if (inRange(input[key], RANGES[key])) out[key] = input[key];
    if (Array.isArray(input.minutes) && input.minutes.length === 7 && input.minutes.every(validDayLimit)) {
      out.minutes = input.minutes.slice();
    }
    if (SHORTS_ORDER.includes(input.shorts)) out.shorts = input.shorts;
    if (TIMERS.includes(input.timer)) out.timer = input.timer;
    return out;
  }

  function same(a, b) {
    return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
  }

  // ------------------------------------------------------------------- days --

  function dayBounds(time) {
    const date = new Date(time);
    const dayStartMs = date.setHours(0, 0, 0, 0);
    // Advancing the local date also handles 23- and 25-hour days.
    const nextResetMs = date.setHours(24, 0, 0, 0);
    return { dayStartMs, nextResetMs };
  }

  function dayKey(time) {
    const d = new Date(time);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  /** Minutes allowed on the local day containing `time`, or null for no limit. */
  function dayLimit(settings, time) {
    return settings.daily ? settings.minutes[new Date(time).getDay()] : null;
  }

  function minuteOfDay(time) {
    const d = new Date(time);
    return d.getHours() * 60 + d.getMinutes();
  }

  function inWindow(minute, start, end) {
    if (start === end) return false;
    return start < end ? minute >= start && minute < end : minute >= start || minute < end;
  }

  function nextClock(now, minute) {
    const date = new Date(now);
    date.setHours(Math.floor(minute / 60), minute % 60, 0, 0);
    if (date.getTime() <= now) date.setDate(date.getDate() + 1);
    return date.getTime();
  }

  /** Whether bedtime applies now, and when that next changes. */
  function bedtime(settings, now) {
    if (!settings.bedtime || settings.bedStart === settings.bedEnd) return { active: false, changesAt: Infinity };
    const active = inWindow(minuteOfDay(now), settings.bedStart, settings.bedEnd);
    return { active, changesAt: nextClock(now, active ? settings.bedEnd : settings.bedStart) };
  }

  /** True when a setting needs playback to be counted. */
  function tracks(settings) {
    return settings.daily || settings.shorts === 'limit' || settings.bedtime ||
      settings.breakEvery > 0 || settings.history;
  }

  function restricts(settings) {
    return settings.daily || settings.shorts !== 'allow' || settings.bedtime || settings.breakEvery > 0;
  }

  // ------------------------------------------------------------------- lock --

  function windowContains(outer, inner) {
    for (let minute = 0; minute < DAY_MINUTES; minute++) {
      if (inWindow(minute, inner.bedStart, inner.bedEnd) && !inWindow(minute, outer.bedStart, outer.bedEnd)) return false;
    }
    return true;
  }

  /** One window covering both when they overlap, otherwise the first. */
  function joinWindows(a, b) {
    const joined = {
      bedStart: inWindow(a.bedStart, b.bedStart, b.bedEnd) ? b.bedStart : a.bedStart,
      bedEnd: inWindow((a.bedEnd + DAY_MINUTES - 1) % DAY_MINUTES, b.bedStart, b.bedEnd) ? b.bedEnd : a.bedEnd
    };
    return windowContains(joined, a) && windowContains(joined, b) ? joined : a;
  }

  function smaller(a, b) {
    if (a === null) return b;
    if (b === null) return a;
    return Math.min(a, b);
  }

  /** The stricter of two settings, field by field. Display choices follow `wanted`. */
  function tighten(current, wanted) {
    const out = normalize(wanted);
    if (current.daily) {
      out.daily = true;
      out.minutes = wanted.daily ? wanted.minutes.map((m, i) => smaller(m, current.minutes[i])) : current.minutes.slice();
    }
    if (SHORTS_ORDER.indexOf(current.shorts) > SHORTS_ORDER.indexOf(wanted.shorts)) {
      out.shorts = current.shorts;
      out.shortsMinutes = current.shortsMinutes;
    } else if (current.shorts === 'limit' && wanted.shorts === 'limit') {
      out.shortsMinutes = Math.min(current.shortsMinutes, wanted.shortsMinutes);
    }
    out.extensions = Math.min(current.extensions, wanted.extensions);
    out.extensionMinutes = Math.min(current.extensionMinutes, wanted.extensionMinutes);
    out.extensionWait = Math.max(current.extensionWait, wanted.extensionWait);
    out.finishMinutes = Math.min(current.finishMinutes, wanted.finishMinutes);
    if (current.breakEvery) out.breakEvery = wanted.breakEvery ? Math.min(current.breakEvery, wanted.breakEvery) : current.breakEvery;
    if (current.bedtime) {
      const both = wanted.bedtime ? joinWindows(current, wanted) : current;
      out.bedtime = true;
      out.bedStart = both.bedStart;
      out.bedEnd = both.bedEnd;
    }
    out.lock = current.lock || wanted.lock;
    return out;
  }

  /** Apply `wanted` to a stored record. With the lock on, anything looser
   * waits for the next local midnight. */
  function schedule(record, wanted, now) {
    const current = resolve(record, now);
    const next = normalize(wanted);
    if (!current.lock) return { v: 2, now: next, next: null, nextFrom: 0 };
    const strict = tighten(current, next);
    if (same(strict, next)) return { v: 2, now: next, next: null, nextFrom: 0 };
    return { v: 2, now: strict, next, nextFrom: dayBounds(now).nextResetMs };
  }

  // ---------------------------------------------------------------- storage --

  function pending(record, now) {
    return record && record.next && now < record.nextFrom ? normalize(record.next) : null;
  }

  function resolve(record, now) {
    if (!record) return normalize(null);
    return normalize(record.next && now >= record.nextFrom ? record.next : record.now);
  }

  /** 1.3 kept a single allowance and a Shorts switch, with no extensions. */
  function migrate(values) {
    const minutes = values[OLD_DAILY];
    const blocked = values[OLD_SHORTS] === true;
    const limited = inRange(minutes, [1, DAY_MINUTES]);
    if (!limited && !blocked) return null;
    return {
      v: 2, next: null, nextFrom: 0,
      now: normalize({
        daily: limited,
        minutes: limited ? Array(7).fill(minutes) : undefined,
        shorts: blocked ? 'block' : 'allow',
        extensions: 0
      })
    };
  }

  async function readRecord() {
    const values = await chrome.storage.sync.get([KEY, OLD_DAILY, OLD_SHORTS]);
    const record = values[KEY];
    return record && record.v === 2 ? record : migrate(values);
  }

  async function read() {
    return resolve(await readRecord(), Date.now());
  }

  function onChange(callback) {
    let revision = 0;
    function listener(changes) {
      if (!changes[KEY] && !changes[OLD_DAILY] && !changes[OLD_SHORTS]) return;
      const current = ++revision;
      readRecord().then(function (record) {
        if (current === revision) callback(record);
      }, function () { /* Keep the last known settings if sync is unavailable. */ });
    }
    chrome.storage.sync.onChanged.addListener(listener);
    return function () {
      revision++;
      chrome.storage.sync.onChanged.removeListener(listener);
    };
  }

  let saving = Promise.resolve();

  /** Merge a patch into the settings the user last asked for. */
  function save(patch) {
    const result = saving.then(async function () {
      for (const key in patch) {
        const checked = normalize({ ...DEFAULTS, [key]: patch[key] });
        if (!(key in DEFAULTS) || JSON.stringify(checked[key]) !== JSON.stringify(patch[key])) {
          throw new RangeError('Invalid value for ' + key);
        }
      }
      const now = Date.now();
      const record = await readRecord();
      const base = pending(record, now) || resolve(record, now);
      const next = schedule(record, { ...base, ...patch }, now);
      await chrome.storage.sync.set({ [KEY]: next });
      return next;
    });
    saving = result.catch(function () {});
    return result;
  }

  /** Drop changes that are still waiting for midnight. */
  function discardPending() {
    const result = saving.then(async function () {
      const record = await readRecord();
      const next = { v: 2, now: resolve(record, Date.now()), next: null, nextFrom: 0 };
      await chrome.storage.sync.set({ [KEY]: next });
      return next;
    });
    saving = result.catch(function () {});
    return result;
  }

  // ---------------------------------------------------------------- budgets --

  /** Milliseconds of watch time left, or Infinity when nothing limits it. */
  function dailyLeft(settings, day) {
    const limit = dayLimit(settings, day.dayStartMs);
    return limit === null ? Infinity : limit * MINUTE + (day.bonusMs || 0) - day.usedMs;
  }

  function shortsLeft(settings, day) {
    if (settings.shorts !== 'limit') return Infinity;
    const used = day.shorts ? day.shorts.usedMs : 0;
    return settings.shortsMinutes * MINUTE + (day.shortsBonusMs || 0) - used;
  }

  function extensionsLeft(settings, day) {
    return Math.max(0, settings.extensions - (day.extensions || 0));
  }

  // ----------------------------------------------------------------- labels --

  /** "45 min", "1 h", "1 h 20 min" */
  function duration(minutes) {
    const total = Math.max(0, Math.round(minutes));
    const hours = Math.floor(total / 60);
    const rest = total % 60;
    if (!hours) return rest + ' min';
    return hours + ' h' + (rest ? ' ' + rest + ' min' : '');
  }

  function clock(minute) {
    const date = new Date(2026, 0, 1, Math.floor(minute / 60), minute % 60);
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  VTX.limits = {
    DEFAULTS, KEY, MINUTE, BREAK_GAP_MS,
    isYouTubeHost, normalize, same, tighten, schedule, resolve, pending, migrate,
    readRecord, read, onChange, save, discardPending,
    dayBounds, dayKey, dayLimit, bedtime, tracks, restricts,
    dailyLeft, shortsLeft, extensionsLeft, duration, clock
  };
})();
