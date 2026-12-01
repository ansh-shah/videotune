const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = path.resolve(__dirname, '..');

function context(extra = {}) {
  return vm.createContext({ console, URL, setTimeout, clearTimeout, setInterval, clearInterval, ...extra });
}
function load(ctx, file) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), ctx, { filename: file });
}
function event() {
  const listeners = [];
  return { addListener(fn) { listeners.push(fn); }, emit(...args) { return listeners.map(fn => fn(...args)); } };
}
function background(options = {}) {
  const data = {};
  const registered = new Map();
  const permissions = new Set(options.permissions || []);
  const messages = [];
  const calls = [];
  const chrome = {
    runtime: { onInstalled: event(), onStartup: event(), onMessage: event() },
    permissions: {
      onAdded: event(), onRemoved: event(),
      contains({ origins }, cb) { cb(origins.every(origin => permissions.has(origin))); },
      remove({ origins }, cb) { calls.push('remove-permission'); for (const origin of origins) permissions.delete(origin); cb(true); }
    },
    storage: { sync: { async get() { return structuredClone(data); } }, local: {
      get(keys, cb) { setImmediate(() => cb(structuredClone(data))); },
      set(values, cb) { setImmediate(() => { Object.assign(data, structuredClone(values)); cb(); }); }
    } },
    scripting: {
      async updateContentScripts(scripts) { for (const script of scripts) Object.assign(registered.get(script.id), script); },
      async getRegisteredContentScripts() { return [...registered.values()]; },
      async registerContentScripts(scripts) {
        if (options.failRegistration) throw new Error('Registration unavailable');
        for (const script of scripts) registered.set(script.id, structuredClone(script));
      },
      async unregisterContentScripts({ ids }) { calls.push('unregister'); for (const id of ids) registered.delete(id); },
      async executeScript(injection) { calls.push('inject'); return injection; }
    },
    tabs: {
      async query() { return options.tabs || []; },
      async sendMessage(tabId, message) { calls.push('teardown'); messages.push({ tabId, ...message }); }
    }
  };
  const ctx = context({ chrome });
  ctx.importScripts = (...files) => files.forEach(file => load(ctx, path.posix.normalize('src/background/' + file)));
  load(ctx, 'src/background/service-worker.js');
  function send(message) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No response to ' + message.type)), 2000);
      chrome.runtime.onMessage.emit(message, {}, value => { clearTimeout(timer); resolve(value); });
    });
  }
  return { ctx, chrome, data, registered, permissions, messages, calls, send };
}
module.exports = { context, load, event, background };
