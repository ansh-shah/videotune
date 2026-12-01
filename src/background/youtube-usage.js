(function () {
  'use strict';

  const MAX_INTERVALS = 4096;
  let pending = Promise.resolve();

  function canReport(sender) {
    if (!sender || sender.frameId !== 0 || !sender.tab ||
        !Number.isInteger(sender.tab.id) || sender.tab.id < 0) return false;
    try {
      const url = new URL(sender.url);
      return (url.protocol === 'https:' || url.protocol === 'http:') &&
        globalThis.VTX.youtubePrefs.isYouTubeHost(url.hostname);
    } catch (e) {
      return false;
    }
  }

  function newDay(now) {
    const midnight = new Date(now);
    const dayStartMs = midnight.setHours(0, 0, 0, 0);
    // Advancing the local date also handles 23- and 25-hour days.
    const nextResetMs = midnight.setHours(24, 0, 0, 0);
    return { dayStartMs, nextResetMs, usedMs: 0, compactedThroughMs: dayStartMs, intervals: [] };
  }

  function addInterval(day, start, end) {
    start = Math.max(start, day.compactedThroughMs);
    if (end <= start) return false;

    const ranges = day.intervals;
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
    day.usedMs += end - start - replacedMs;

    // Keep recent ranges for late or retried reports. On very fragmented
    // days, retain the exact older total and seal that portion of the day.
    if (ranges.length > MAX_INTERVALS) {
      const count = MAX_INTERVALS / 4;
      day.compactedThroughMs = ranges[count - 1][1];
      ranges.splice(0, count);
    }
    return true;
  }

  // A time zone change moves local midnight. Keep any playback that still
  // falls within today in the new zone.
  function carryOverlap(previous, day) {
    if (!previous || !Array.isArray(previous.intervals) ||
        previous.nextResetMs <= day.dayStartMs || previous.dayStartMs >= day.nextResetMs) return;
    let olderMs = previous.usedMs;
    for (const [start, end] of previous.intervals) {
      olderMs -= end - start;
      const left = Math.max(start, day.dayStartMs);
      const right = Math.min(end, day.nextResetMs);
      if (left >= right) continue;
      day.intervals.push([left, right]);
      day.usedMs += right - left;
    }
    if (previous.compactedThroughMs > previous.dayStartMs && previous.compactedThroughMs > day.dayStartMs) {
      // Older ranges have only a total. Keep the part guaranteed to fit.
      day.compactedThroughMs = Math.min(previous.compactedThroughMs, day.nextResetMs);
      const outside = Math.max(0, day.dayStartMs - previous.dayStartMs) +
        Math.max(0, previous.compactedThroughMs - day.nextResetMs);
      day.usedMs += Math.max(0, olderMs - outside);
    }
  }

  async function handle(message, sender) {
    const { startMs, endMs } = message;
    const report = startMs !== undefined || endMs !== undefined;
    const now = Date.now();
    if (report && (!canReport(sender) || !Number.isSafeInteger(startMs) ||
        !Number.isSafeInteger(endMs) || startMs < 0 || endMs <= startMs || startMs > now)) {
      return { ok: false };
    }

    const { youtubeUsage } = await chrome.storage.local.get('youtubeUsage');
    let day = newDay(now);
    const sameDay = youtubeUsage && youtubeUsage.dayStartMs === day.dayStartMs &&
      youtubeUsage.nextResetMs === day.nextResetMs && Array.isArray(youtubeUsage.intervals);
    if (sameDay) day = youtubeUsage;
    else carryOverlap(youtubeUsage, day);
    const changed = report && addInterval(day, startMs, Math.min(now, endMs));
    if (changed || (youtubeUsage && !sameDay)) {
      await chrome.storage.local.set({ youtubeUsage: day });
    }
    return { ok: true, ...day };
  }

  chrome.runtime.onMessage.addListener(function (message, sender, respond) {
    if (!message || message.type !== 'VTX_YT_USAGE') return;
    // Reads join the queue too, so a snapshot sees every preceding write.
    const result = pending.then(() => handle(message, sender));
    pending = result.catch(() => {});
    result.then(respond, () => respond({ ok: false }));
    return true;
  });
})();
