(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});
  if (VTX.youtubePrefs) return;

  const dailyKey = 'youtubeDailyMinutes';
  const shortsKey = 'youtubeBlockShorts';

  function isYouTubeHost(hostname) {
    return hostname === 'www.youtube.com' || hostname === 'm.youtube.com' || hostname === 'youtube.com';
  }

  function validMinutes(value) {
    return Number.isInteger(value) && value >= 0 && value <= 1440;
  }

  async function read() {
    const values = await chrome.storage.sync.get([dailyKey, shortsKey]);
    return {
      dailyMinutes: validMinutes(values[dailyKey]) ? values[dailyKey] : 0,
      blockShorts: values[shortsKey] === true
    };
  }

  function onChange(callback) {
    let revision = 0;
    function listener(changes) {
      if (!changes[dailyKey] && !changes[shortsKey]) return;
      const current = ++revision;
      read().then(function (prefs) {
        if (current === revision) callback(prefs);
      }, function () { /* Keep the last known settings if sync is unavailable. */ });
    }
    chrome.storage.sync.onChanged.addListener(listener);
    return function () {
      revision++;
      chrome.storage.sync.onChanged.removeListener(listener);
    };
  }

  async function setDailyMinutes(minutes) {
    if (!validMinutes(minutes)) throw new RangeError('Enter a whole number from 0 to 1440.');
    await chrome.storage.sync.set({ [dailyKey]: minutes });
  }

  async function setBlockShorts(blocked) {
    if (typeof blocked !== 'boolean') throw new TypeError('Expected a checkbox value.');
    await chrome.storage.sync.set({ [shortsKey]: blocked });
  }

  VTX.youtubePrefs = { read, onChange, setDailyMinutes, setBlockShorts, isYouTubeHost };
})();
