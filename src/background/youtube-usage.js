/* The daily watch ledger. Tabs report closed playback intervals; the ledger
 * stores their union, so two visible windows never count the same minute twice. */
(function () {
  'use strict';

  const L = globalThis.VTX.limits;
  const MAX_INTERVALS = 4096;
  const HISTORY_DAYS = 120;
  const TYPES = ['VTX_YT_USAGE', 'VTX_YT_EXTEND', 'VTX_YT_FINISH', 'VTX_YT_BREAK'];
  let pending = Promise.resolve();

  function fromYouTubePage(sender) {
    if (!sender || sender.frameId !== 0 || !sender.tab ||
        !Number.isInteger(sender.tab.id) || sender.tab.id < 0) return false;
    try {
      const url = new URL(sender.url);
      return (url.protocol === 'https:' || url.protocol === 'http:') && L.isYouTubeHost(url.hostname);
    } catch (e) {
      return false;
    }
  }

  function emptyUnion(dayStartMs) {
    return { usedMs: 0, compactedThroughMs: dayStartMs, intervals: [] };
  }

  function newDay(now) {
    const { dayStartMs, nextResetMs } = L.dayBounds(now);
    return {
      key: L.dayKey(now), dayStartMs, nextResetMs, ...emptyUnion(dayStartMs),
      shorts: emptyUnion(dayStartMs),
      recent: [], extensions: 0, bonusMs: 0, shortsBonusMs: 0, passUntil: 0, finishUsed: false, breakAckMs: 0
    };
  }

  function addInterval(union, start, end) {
    start = Math.max(start, union.compactedThroughMs);
    if (end <= start) return false;

    const ranges = union.intervals;
    let first = 0;
    while (first < ranges.length && ranges[first][1] < start) first++;
    if (first < ranges.length && ranges[first][0] <= start && ranges[first][1] >= end) return false;

    let last = first;
    let replacedMs = 0;
    while (last < ranges.length && ranges[last][0] <= end) {
      const [left, right] = ranges[last++];
      start = Math.min(start, left);
      end = Math.max(end, right);
      replacedMs += right - left;
    }
    ranges.splice(first, last - first, [start, end]);
    union.usedMs += end - start - replacedMs;

    // Keep recent ranges for late or retried reports. On very fragmented
    // days, retain the exact older total and seal that portion of the day.
    if (ranges.length > MAX_INTERVALS) {
      const count = MAX_INTERVALS / 4;
      union.compactedThroughMs = ranges[count - 1][1];
      ranges.splice(0, count);
    }
    return true;
  }

  // A time zone change moves local midnight. Keep any playback that still
  // falls within today in the new zone.
  function carryUnion(previous, union, from, to) {
    let olderMs = previous.usedMs;
    for (const [start, end] of previous.intervals) {
      olderMs -= end - start;
      const left = Math.max(start, to.dayStartMs);
      const right = Math.min(end, to.nextResetMs);
      if (left >= right) continue;
      union.intervals.push([left, right]);
      union.usedMs += right - left;
    }
    if (previous.compactedThroughMs > from.dayStartMs && previous.compactedThroughMs > to.dayStartMs) {
      // Older ranges have only a total. Keep the part guaranteed to fit.
      union.compactedThroughMs = Math.min(previous.compactedThroughMs, to.nextResetMs);
      const outside = Math.max(0, to.dayStartMs - from.dayStartMs) +
        Math.max(0, previous.compactedThroughMs - to.nextResetMs);
      union.usedMs += Math.max(0, olderMs - outside);
    }
  }

  function carryOverlap(previous, day) {
    if (!previous || !Array.isArray(previous.intervals) ||
        previous.nextResetMs <= day.dayStartMs || previous.dayStartMs >= day.nextResetMs) return;
    carryUnion(previous, day, previous, day);
    if (previous.shorts) carryUnion(previous.shorts, day.shorts, previous, day);
    // The same calendar date must not hand out a second set of extensions.
    if ((previous.key || L.dayKey(previous.dayStartMs)) === day.key) {
      for (const field of ['extensions', 'bonusMs', 'shortsBonusMs', 'passUntil', 'finishUsed', 'breakAckMs']) {
        if (previous[field] !== undefined) day[field] = previous[field];
      }
    }
  }

  async function currentSettings() {
    try {
      return await L.read();
    } catch (e) {
      return null;
    }
  }

  function archive(history, previous, currentKey) {
    const key = previous.key || L.dayKey(previous.dayStartMs + 12 * 3600000);
    if (key === currentKey || !(previous.usedMs > 0)) return history;
    const next = { ...history };
    next[key] = {
      usedMs: previous.usedMs,
      shortsMs: previous.shorts ? previous.shorts.usedMs : 0,
      limit: previous.limit === undefined ? null : previous.limit,
      extensions: previous.extensions || 0
    };
    for (const old of Object.keys(next).sort().slice(0, -HISTORY_DAYS)) delete next[old];
    return next;
  }

  function validReport(message, sender, now) {
    const { startMs, endMs } = message;
    return fromYouTubePage(sender) && Number.isSafeInteger(startMs) && Number.isSafeInteger(endMs) &&
      startMs >= 0 && endMs > startMs && startMs <= now;
  }

  function extend(day, settings, message, now) {
    if (!settings || L.extensionsLeft(settings, day) <= 0) return false;
    const ms = settings.extensionMinutes * L.MINUTE;
    let lifted = false;
    // Lift whatever is blocking playback now, so the minutes are really usable.
    if (L.bedtime(settings, now).active && now >= day.passUntil) {
      day.passUntil = now + ms;
      lifted = true;
    }
    if (message.shorts === true) {
      const left = L.shortsLeft(settings, day);
      if (left <= 1000) {
        day.shortsBonusMs += ms - left;
        lifted = true;
      }
    }
    const left = L.dailyLeft(settings, day);
    if (left <= 1000 && L.dayLimit(settings, day.dayStartMs) !== 0) {
      day.bonusMs += ms - left;
      lifted = true;
    }
    if (lifted) day.extensions++;
    return lifted;
  }

  async function handle(message, sender) {
    const now = Date.now();
    const report = message.type === 'VTX_YT_USAGE' && (message.startMs !== undefined || message.endMs !== undefined);
    if (report ? !validReport(message, sender, now)
               : message.type !== 'VTX_YT_USAGE' && !fromYouTubePage(sender)) return { ok: false };

    const { youtubeUsage, youtubeHistory } = await chrome.storage.local.get(['youtubeUsage', 'youtubeHistory']);
    let day = newDay(now);
    const sameDay = youtubeUsage && youtubeUsage.dayStartMs === day.dayStartMs &&
      youtubeUsage.nextResetMs === day.nextResetMs && Array.isArray(youtubeUsage.intervals);
    if (sameDay) day = { ...day, ...youtubeUsage };
    else {
      carryOverlap(youtubeUsage, day);
      // A bedtime extension that started before midnight still runs its course.
      if (youtubeUsage && youtubeUsage.passUntil > now) day.passUntil = youtubeUsage.passUntil;
      // Break reminders look back past midnight for continuous watching.
      if (youtubeUsage && youtubeUsage.nextResetMs === day.dayStartMs && Array.isArray(youtubeUsage.intervals)) {
        // The report that crosses midnight still owes yesterday its part.
        if (report && message.startMs < day.dayStartMs) {
          const end = Math.min(message.endMs, day.dayStartMs);
          addInterval(youtubeUsage, message.startMs, end);
          if (message.shorts === true && youtubeUsage.shorts) addInterval(youtubeUsage.shorts, message.startMs, end);
        }
        day.recent = youtubeUsage.intervals.slice(-200);
        day.breakAckMs = youtubeUsage.breakAckMs || 0;
      }
    }

    let changed = false;
    let ok = true;
    if (report) {
      const end = Math.min(now, message.endMs);
      changed = addInterval(day, message.startMs, end);
      if (message.shorts === true) changed = addInterval(day.shorts, message.startMs, end) || changed;
    } else if (message.type === 'VTX_YT_EXTEND') {
      ok = changed = extend(day, await currentSettings(), message, now);
    } else if (message.type === 'VTX_YT_FINISH') {
      const settings = await currentSettings();
      ok = changed = !!settings && settings.finishMinutes > 0 && !day.finishUsed;
      if (ok) day.finishUsed = true;
    } else if (message.type === 'VTX_YT_BREAK') {
      day.breakAckMs = now;
      changed = true;
    }

    if (changed || (youtubeUsage && !sameDay)) {
      const settings = await currentSettings();
      if (settings) day.limit = L.dayLimit(settings, day.dayStartMs);
      const values = { youtubeUsage: day };
      if (youtubeUsage && !sameDay) values.youtubeHistory = archive(youtubeHistory, youtubeUsage, day.key);
      await chrome.storage.local.set(values);
    }
    return { ...day, ok };
  }

  chrome.runtime.onMessage.addListener(function (message, sender, respond) {
    if (!message || !TYPES.includes(message.type)) return;
    // Reads join the queue too, so a snapshot sees every preceding write.
    const result = pending.then(() => handle(message, sender));
    pending = result.catch(() => {});
    result.then(respond, () => respond({ ok: false }));
    return true;
  });
})();
