/* The YouTube watch time section of the settings page. */
(function () {
  'use strict';

  const VTX = globalThis.VTX;
  const L = VTX.limits;
  const { el, sendMessage } = VTX.ui;
  const $ = id => document.getElementById(id);

  const STEP = 5;
  const TOP = 37;              // slider stop for "no limit", above 3 hours
  const WEEK = [1, 2, 3, 4, 5, 6, 0]; // Monday first

  let flash = function () {};
  let record;
  let wanted = L.normalize(null);
  let day = null;
  let history = {};
  let group = null;
  let midnightTimer = null;
  const columns = new Map();

  function showError(text) {
    $('limitError').textContent = text;
    $('limitError').hidden = !text;
  }

  async function save(patch) {
    showError('');
    try {
      apply(await L.save(patch));
      flash();
    } catch (e) {
      render();
      showError('Couldn\'t save this change. Try again.');
    }
  }

  // ------------------------------------------------------------------- week --

  function dayName(index, style) {
    // 2026-11-29 is a Sunday.
    return new Date(2026, 10, 29 + index).toLocaleDateString([], { weekday: style });
  }

  function shortDuration(minutes) {
    if (minutes === null) return 'No limit';
    if (minutes === 0) return 'None';
    const hours = Math.floor(minutes / 60);
    return hours ? hours + ' h' + (minutes % 60 ? ' ' + String(minutes % 60).padStart(2, '0') : '') : minutes + ' min';
  }

  function groupOf(minutes) {
    const weekdays = minutes.slice(1, 6);
    const flat = list => list.every(m => m === list[0]);
    if (flat(minutes)) return 'all';
    return flat(weekdays) && minutes[0] === minutes[6] ? 'split' : 'each';
  }

  function peers(index) {
    if (group === 'all') return [0, 1, 2, 3, 4, 5, 6];
    if (group === 'split') return index === 0 || index === 6 ? [0, 6] : [1, 2, 3, 4, 5];
    return [index];
  }

  function setDays(index, value, commit) {
    const minutes = wanted.minutes.slice();
    for (const i of peers(index)) minutes[i] = value;
    wanted = { ...wanted, minutes };
    renderWeek();
    if (commit) save({ minutes });
  }

  function buildWeek() {
    const today = new Date().getDay();
    WEEK.forEach(function (index, position) {
      const col = el('div', index === today ? 'col now' : 'col');
      col.style.setProperty('--bar', 'var(--bar-' + position + ')');
      const value = el('span', 'value');
      const range = document.createElement('input');
      range.type = 'range';
      range.min = 0;
      range.max = TOP;
      range.setAttribute('aria-label', dayName(index, 'long') + ' limit');
      range.setAttribute('aria-orientation', 'vertical');
      const number = document.createElement('input');
      number.type = 'number';
      number.min = 0;
      number.max = 1440;
      number.step = 1;
      number.placeholder = 'Any';
      number.setAttribute('aria-label', dayName(index, 'long') + ' limit in minutes, empty for no limit');
      const read = () => Number(range.value) === TOP ? null : Number(range.value) * STEP;
      range.addEventListener('input', () => setDays(index, read(), false));
      range.addEventListener('change', () => setDays(index, read(), true));
      number.addEventListener('change', function () {
        if (!number.validity.valid) {
          renderWeek();
          showError('Enter whole minutes from 0 to 1440, or leave it empty for no limit.');
          return;
        }
        setDays(index, number.value === '' ? null : number.valueAsNumber, true);
      });
      col.append(value, range, el('span', 'day-name', dayName(index, 'short')), number);
      $('days').append(col);
      columns.set(index, { value, range, number });
    });
  }

  function renderWeek() {
    $('week').classList.toggle('disabled', !wanted.daily);
    let total = 0;
    let unlimited = false;
    columns.forEach(function (col, index) {
      const minutes = wanted.minutes[index];
      const stop = minutes === null ? TOP : Math.min(TOP - 1, Math.round(minutes / STEP));
      if (minutes === null) unlimited = true;
      else total += minutes;
      col.value.textContent = shortDuration(minutes);
      col.range.value = stop;
      col.range.setAttribute('aria-valuetext', shortDuration(minutes));
      col.range.style.setProperty('--fill', 100 * stop / TOP + '%');
      col.range.classList.toggle('open-top', minutes === null);
      col.number.value = minutes === null ? '' : minutes;
      col.range.disabled = col.number.disabled = !wanted.daily;
    });
    $('weekTotal').textContent = unlimited ? '' : L.duration(total) + ' a week';
    for (const radio of document.getElementsByName('group')) {
      radio.checked = radio.value === group;
      radio.disabled = !wanted.daily;
    }
  }

  // --------------------------------------------------------------- overview --

  function currentDay(now) {
    return day && day.dayStartMs <= now && now < day.nextResetMs ? day
      : { ...L.dayBounds(now), usedMs: 0, shorts: { usedMs: 0 }, extensions: 0, bonusMs: 0, shortsBonusMs: 0, passUntil: 0 };
  }

  function renderToday() {
    const now = Date.now();
    const settings = L.resolve(record || null, now);
    const today = currentDay(now);
    const limit = L.dayLimit(settings, now);
    const left = L.dailyLeft(settings, today);
    const bedNow = L.bedtime(settings, now).active && now >= today.passUntil;
    const used = Math.floor(today.usedMs / L.MINUTE);
    $('today').classList.toggle('over', left <= 0 || bedNow);
    $('todayLeft').textContent = bedNow ? 'Bedtime now' : left <= 0 ? 'Time\'s up for today'
      : Number.isFinite(left) ? L.duration(Math.ceil(left / L.MINUTE)) + ' left today'
      : L.tracks(settings) ? L.duration(used) + ' watched today' : 'No limit set';
    $('todayMeter').hidden = limit === null;
    const total = (limit || 0) * L.MINUTE + (today.bonusMs || 0);
    $('todayMeter').firstElementChild.style.width = (total > 0 ? Math.min(100, 100 * today.usedMs / total) : 100) + '%';
    const lines = [];
    if (limit !== null) {
      lines.push(limit === 0 ? 'Today is set to no YouTube.' : L.duration(used) + ' of ' + L.duration(limit) + ' used.');
      const n = L.extensionsLeft(settings, today);
      if (settings.extensions && limit !== 0) lines.push(n + (n === 1 ? ' extension left.' : ' extensions left.'));
    } else if (!L.restricts(settings)) {
      lines.push('Turn on the daily limit below, or set Shorts, bedtime and breaks on their own.');
    }
    if (settings.shorts === 'block') lines.push('Shorts are blocked.');
    if (settings.shorts === 'limit') {
      lines.push(L.duration(Math.max(0, Math.ceil(L.shortsLeft(settings, today) / L.MINUTE))) + ' of Shorts left.');
    }
    $('todayMeta').textContent = lines.join(' ');
    clearTimeout(midnightTimer);
    midnightTimer = setTimeout(loadDay, Math.min(60000, today.nextResetMs - now));
  }

  function lastDays(now, count) {
    const settings = L.resolve(record || null, now);
    const today = currentDay(now);
    const out = [];
    for (let back = count - 1; back >= 0; back--) {
      const date = new Date(now);
      date.setHours(12, 0, 0, 0);
      date.setDate(date.getDate() - back);
      const saved = history[L.dayKey(date)];
      out.push(back === 0
        ? { date, usedMs: today.usedMs, shortsMs: today.shorts ? today.shorts.usedMs : 0, limit: L.dayLimit(settings, now), extensions: today.extensions || 0, known: today.usedMs > 0, today: true }
        : saved ? { date, ...saved, known: true } : { date, usedMs: 0, shortsMs: 0, limit: null, extensions: 0, known: false });
    }
    return out;
  }

  function axis(maxMinutes) {
    const steps = [10, 15, 30, 60, 120, 180, 240, 360];
    const step = steps.find(s => maxMinutes / s <= 2.6) || 480;
    return { step, top: Math.max(step, maxMinutes * 1.06) };
  }

  function describe(d) {
    return d.date.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
  }

  function showTip(target, d) {
    const tip = $('tip');
    tip.textContent = '';
    tip.append(el('b', '', describe(d)));
    tip.append(L.duration(d.usedMs / L.MINUTE) + ' watched');
    if (d.shortsMs) tip.append(el('div', '', L.duration(d.shortsMs / L.MINUTE) + ' of it Shorts'));
    if (d.limit !== null) tip.append(el('div', '', 'Limit ' + (d.limit === 0 ? 'none allowed' : L.duration(d.limit))));
    if (d.extensions) tip.append(el('div', '', d.extensions + (d.extensions === 1 ? ' extension' : ' extensions')));
    tip.hidden = false;
    const box = target.getBoundingClientRect();
    const width = tip.offsetWidth;
    tip.style.left = Math.max(8, Math.min(innerWidth - width - 8, box.left + box.width / 2 - width / 2)) + 'px';
    tip.style.top = Math.max(8, box.top - tip.offsetHeight - 6) + 'px';
  }

  function renderChart() {
    const now = Date.now();
    const days = lastDays(now, 14);
    const chart = $('chart');
    chart.textContent = '';
    $('tip').hidden = true;
    const any = days.some(d => d.usedMs > 0);
    const peak = Math.max(...days.map(d => Math.max(d.usedMs / L.MINUTE, d.usedMs || d.today ? d.limit || 0 : 0)));
    const { step, top } = axis(Math.max(peak, 10));
    if (any) {
      for (let m = step; m <= top; m += step) {
        const line = el('div', 'grid-line');
        line.style.bottom = 100 * m / top + '%';
        line.append(el('span', '', m < 60 ? m + ' m' : m / 60 + ' h'));
        chart.append(line);
      }
    }
    for (const d of days) {
      const button = el('button', d.today ? 'day now' : 'day');
      button.type = 'button';
      button.setAttribute('aria-label', describe(d) + ': ' + L.duration(d.usedMs / L.MINUTE) + ' watched');
      const stack = el('span', 'stack');
      const shorts = Math.min(d.shortsMs, d.usedMs);
      for (const [ms, name] of [[shorts, 'k-shorts'], [d.usedMs - shorts, 'k-video']]) {
        if (ms < 1000) continue;
        const bar = el('i', name);
        bar.style.height = ms / L.MINUTE / top * 138 + 'px';
        stack.append(bar);
      }
      button.append(stack);
      if (any && d.limit !== null && (d.known || d.today)) {
        const mark = el('span', 'limit');
        mark.style.bottom = 100 * d.limit / top + '%';
        button.append(mark);
      }
      button.append(el('span', 'name', d.date.toLocaleDateString([], { weekday: 'narrow' })));
      for (const type of ['pointerenter', 'focus']) button.addEventListener(type, () => showTip(button, d));
      for (const type of ['pointerleave', 'blur']) button.addEventListener(type, () => { $('tip').hidden = true; });
      chart.append(button);
    }
    if (!any) chart.append(el('div', 'chart-none', L.tracks(L.resolve(record || null, now))
      ? 'Your watch time appears here as you use YouTube.'
      : 'Nothing is counted yet. Set a limit, or turn on counting below.'));

    const first = days.findIndex(d => d.known);
    const week = first < 0 ? [] : days.slice(Math.max(first, 6), 13);
    const limited = days.filter(d => d.known && !d.today && d.limit !== null);
    const parts = [];
    if (week.length) parts.push('About ' + L.duration(week.reduce((sum, d) => sum + d.usedMs, 0) / week.length / L.MINUTE) + ' a day this past week');
    if (limited.length) parts.push(limited.filter(d => d.usedMs <= d.limit * L.MINUTE + 60000).length + ' of ' + limited.length + (limited.length === 1 ? ' day' : ' days') + ' within the limit');
    $('chartStats').textContent = parts.join(', ');
    $('chartTable').hidden = !any;
    const body = $('chartTable').querySelector('tbody');
    body.textContent = '';
    for (const d of days.filter(x => x.known || x.today).reverse()) {
      const tr = document.createElement('tr');
      const th = el('th', '', d.date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }));
      th.scope = 'row';
      tr.append(th, el('td', '', L.duration(d.usedMs / L.MINUTE)), el('td', '', L.duration(d.shortsMs / L.MINUTE)),
        el('td', '', d.limit === null ? 'None set' : L.duration(d.limit)), el('td', '', String(d.extensions)));
      body.append(tr);
    }
  }

  async function checkSite() {
    const reply = await sendMessage({ type: 'VTX_LIST_SITES' });
    const sites = reply && reply.sites;
    $('todayOff').hidden = !sites || Object.keys(sites).some(p => VTX.sites.matchesUrl(p, 'https://www.youtube.com/'));
  }

  async function loadDay() {
    const reply = await sendMessage({ type: 'VTX_YT_USAGE' });
    if (reply && reply.ok) day = reply;
    renderToday();
    renderChart();
  }

  // --------------------------------------------------------------- controls --

  const timeText = minute => String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');

  function setSelect(select, value) {
    if (!Array.from(select.options).some(o => o.value === String(value))) {
      // A value synced from elsewhere still has to show as itself.
      const unit = { extensions: '', extensionWait: ' seconds' }[select.dataset.limit];
      select.append(new Option(value + (unit === undefined ? ' min' : unit), String(value)));
    }
    select.value = String(value);
  }

  function renderControls() {
    for (const input of document.querySelectorAll('[data-limit]')) {
      const value = wanted[input.dataset.limit];
      if (input.type === 'checkbox') input.checked = value;
      else setSelect(input, value);
    }
    for (const radio of document.getElementsByName('shorts')) radio.checked = radio.value === wanted.shorts;
    $('shortsMinutesWrap').hidden = wanted.shorts !== 'limit';
    if (document.activeElement !== $('shortsMinutes')) $('shortsMinutes').value = wanted.shortsMinutes;
    $('shortsHelp').textContent = {
      allow: 'Shorts count toward the daily limit like any other video.',
      limit: 'Shorts get their own daily allowance, inside the daily limit.',
      block: 'Opening a Short pauses it. Regular videos still play.'
    }[wanted.shorts];
    $('bedTimes').hidden = !wanted.bedtime;
    if (document.activeElement !== $('bedStart')) $('bedStart').value = timeText(wanted.bedStart);
    if (document.activeElement !== $('bedEnd')) $('bedEnd').value = timeText(wanted.bedEnd);
    const noExtensions = wanted.extensions === 0;
    document.querySelector('[data-limit="extensionMinutes"]').disabled = noExtensions;
    document.querySelector('[data-limit="extensionWait"]').disabled = noExtensions;
    $('pendingBanner').hidden = !L.pending(record, Date.now());
  }

  function render() {
    wanted = L.pending(record, Date.now()) || L.resolve(record || null, Date.now());
    if (!group || (group !== 'each' && groupOf(wanted.minutes) !== 'all' && groupOf(wanted.minutes) !== group)) group = groupOf(wanted.minutes);
    renderWeek();
    renderControls();
    renderToday();
    renderChart();
  }

  function apply(next) {
    record = next;
    render();
  }

  function setMinuteField(id, key) {
    $(id).addEventListener('change', function () {
      const match = /^(\d\d):(\d\d)/.exec($(id).value);
      if (!match) return renderControls();
      const minute = Number(match[1]) * 60 + Number(match[2]);
      const other = key === 'bedStart' ? wanted.bedEnd : wanted.bedStart;
      if (minute === other) {
        $(id).value = timeText(wanted[key]);
        showError('Bedtime needs different start and end times.');
        return;
      }
      save({ [key]: minute });
    });
  }

  function wire() {
    for (const input of document.querySelectorAll('[data-limit]')) {
      input.addEventListener('change', function () {
        const key = input.dataset.limit;
        const value = input.type === 'checkbox' ? input.checked : typeof L.DEFAULTS[key] === 'number' ? Number(input.value) : input.value;
        save({ [key]: value });
      });
    }
    for (const radio of document.getElementsByName('shorts')) {
      radio.addEventListener('change', () => save({ shorts: radio.value }));
    }
    for (const radio of document.getElementsByName('group')) {
      radio.addEventListener('change', function () {
        group = radio.value;
        renderWeek();
      });
    }
    $('shortsMinutes').addEventListener('change', function () {
      if (!$('shortsMinutes').validity.valid) {
        $('shortsMinutes').value = wanted.shortsMinutes;
        showError('Enter whole minutes of Shorts from 1 to 1440.');
        return;
      }
      save({ shortsMinutes: $('shortsMinutes').valueAsNumber });
    });
    setMinuteField('bedStart', 'bedStart');
    setMinuteField('bedEnd', 'bedEnd');
    $('discardPending').addEventListener('click', async function () {
      try {
        apply(await L.discardPending());
        flash();
      } catch (e) {
        showError('Couldn\'t save this change. Try again.');
      }
    });
    const clear = $('clearHistory');
    let armed = null;
    clear.addEventListener('click', async function () {
      if (!armed) {
        clear.textContent = 'Click again to clear';
        armed = setTimeout(function () { armed = null; clear.textContent = 'Clear history'; }, 4000);
        return;
      }
      clearTimeout(armed);
      armed = null;
      clear.textContent = 'Clear history';
      await chrome.storage.local.set({ youtubeHistory: {} });
      flash();
    });
  }

  function start(onSaved) {
    flash = onSaved;
    buildWeek();
    wire();
    L.onChange(apply);
    L.readRecord().then(function (next) {
      if (record === undefined) apply(next);
    }, function () {
      showError('Couldn\'t load your limits. Reopen settings to try again.');
    });
    loadDay();
    checkSite();
    chrome.storage.local.get('youtubeHistory').then(function (values) {
      history = values.youtubeHistory || {};
      renderChart();
    });
    chrome.storage.local.onChanged.addListener(function (changes) {
      if (changes.sites) checkSite();
      if (changes.youtubeHistory) history = changes.youtubeHistory.newValue || {};
      if (changes.youtubeUsage) day = changes.youtubeUsage.newValue;
      if (changes.youtubeHistory || changes.youtubeUsage) {
        renderToday();
        renderChart();
      }
    });
  }

  VTX.watchTime = { start };
})();
