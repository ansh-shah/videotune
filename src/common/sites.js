(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});

  // Both dynamic registrations and one-off injections use the same load order.
  const playerFiles = [
    'src/common/constants.js',
    'src/common/settings.js',
    'src/common/sites.js',
    'src/common/displays.js',
    'src/content/video-finder.js',
    'src/content/hud.js',
    'src/content/transform.js',
    'src/content/auto-align.js',
    'src/content/cursor-hide.js',
    'src/content/speed-lock.js',
    'src/content/keybinds.js'
  ];
  const CONTENT_FILES = playerFiles.concat('src/content/main.js');
  const youtubeFiles = playerFiles.concat(
    'src/common/limits.js',
    'src/content/limit-overlay.js',
    'src/content/youtube-limits.js',
    'src/content/main.js'
  );

  function contentFilesForHost(hostname) {
    return VTX.limits.isYouTubeHost(hostname) ? youtubeFiles : CONTENT_FILES;
  }

  const BUILT_IN_PATTERNS = ['*://*.youtube.com/*', '*://*.nebula.tv/*'];

  /** Optional grants cover the exact hostname shown in the popup. */
  function derivePattern(url) {
    const builtIn = BUILT_IN_PATTERNS.find(function (pattern) { return matchesUrl(pattern, url); });
    if (builtIn) return builtIn;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      return parsed.hostname ? '*://' + parsed.hostname.toLowerCase() + '/*' : null;
    } catch (e) {
      return null;
    }
  }

  function isAllowedPattern(pattern) {
    if (BUILT_IN_PATTERNS.indexOf(pattern) !== -1) return true;
    if (typeof pattern !== 'string') return false;
    const match = /^\*:\/\/([^/*]+)\/\*$/.exec(pattern);
    if (!match || match[1].includes('@')) return false;
    try {
      const url = new URL('https://' + match[1]);
      return url.hostname.toLowerCase() === match[1] && !url.port;
    } catch (e) {
      return false;
    }
  }

  /* 1.3 and earlier local builds could enable a whole domain. Those grants keep
   * working until the user turns the site off; new ones cover one hostname. */
  function isSavedDomain(pattern, record) {
    return !!record && record.scope === 'domain' &&
      /^\*:\/\/\*\.(?:[a-z0-9-]+\.)+[a-z0-9-]+\/\*$/.test(String(pattern));
  }

  /**
   * Stable script id for a pattern. The "vtx-" prefix matters: Chrome rejects
   * dynamic content script ids that begin with an underscore, and the sanitizer
   * below turns most pattern punctuation into underscores.
   */
  function scriptIdFor(pattern) {
    return 'vtx-' + String(pattern).replace(/[^a-zA-Z0-9.]/g, '_');
  }

  /** Human-readable host for a pattern, for display in the popup/options UI. */
  function hostOf(pattern) {
    let s = String(pattern || '');
    if (s === '<all_urls>') return 'all sites';
    s = s.replace(/^\*:\/\/\*\./, '');
    s = s.replace(/^\*:\/\//, '');
    s = s.replace(/^https?:\/\/\*\./, '');
    s = s.replace(/^https?:\/\//, '');
    s = s.replace(/\/\*$/, '');
    s = s.replace(/\/$/, '');
    return s;
  }

  function parsePattern(pattern) {
    const s = String(pattern || '');
    if (s === '<all_urls>') return { scheme: '*', host: '*', anySub: true, path: '/*' };
    const m = /^(\*|https?|file):\/\/([^/]*)(\/.*)?$/.exec(s);
    if (!m) return null;
    let host = m[2];
    let anySub = false;
    if (host === '*') {
      anySub = true;
    } else if (host.slice(0, 2) === '*.') {
      anySub = true;
      host = host.slice(2);
    }
    return { scheme: m[1], host: host.toLowerCase(), anySub: anySub, path: m[3] || '/*' };
  }

  /** Does a match pattern cover this URL? */
  function matchesUrl(pattern, url) {
    const p = parsePattern(pattern);
    if (!p) return false;

    let u;
    try {
      u = new URL(url);
    } catch (e) {
      return false;
    }

    const scheme = u.protocol.replace(':', '');
    if (p.scheme === '*') {
      if (scheme !== 'http' && scheme !== 'https') return false;
    } else if (p.scheme !== scheme) {
      return false;
    }

    const host = (u.hostname || '').toLowerCase();
    if (p.host !== '*') {
      if (p.anySub) {
        if (host !== p.host && !(host.length > p.host.length && host.slice(-(p.host.length + 1)) === '.' + p.host)) {
          return false;
        }
      } else if (host !== p.host) {
        return false;
      }
    }

    if (p.path === '/*') return true;
    const rx = new RegExp('^' + p.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
    return rx.test(u.pathname + u.search);
  }

  /** Patterns that must never become site entries — far too wide to opt into. */
  function isBroadPattern(pattern) {
    return !isAllowedPattern(pattern);
  }

  function getSites() {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.get(['sites'], function (res) {
          if (chrome.runtime && chrome.runtime.lastError) resolve({});
          else resolve(res && res.sites && typeof res.sites === 'object' ? res.sites : {});
        });
      } catch (e) {
        resolve({});
      }
    });
  }

  function setSites(sites) {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.set({ sites: sites || {} }, function () {
          if (chrome.runtime && chrome.runtime.lastError) resolve(false);
          else resolve(true);
        });
      } catch (e) {
        resolve(false);
      }
    });
  }

  VTX.sites = {
    CONTENT_FILES: CONTENT_FILES,
    contentFilesForHost: contentFilesForHost,
    derivePattern: derivePattern,
    isAllowedPattern: isAllowedPattern,
    isSavedDomain: isSavedDomain,
    BUILT_IN_PATTERNS: BUILT_IN_PATTERNS,
    scriptIdFor: scriptIdFor,
    hostOf: hostOf,
    matchesUrl: matchesUrl,
    isBroadPattern: isBroadPattern,
    getSites: getSites,
    setSites: setSites
  };
})();
