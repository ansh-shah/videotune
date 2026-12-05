import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
function walk(folder) {
  return readdirSync(folder).sort().flatMap(name => {
    const path = resolve(folder, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}
function loadSites() {
  const ctx = vm.createContext({ URL });
  for (const file of ['src/common/limits.js', 'src/common/sites.js']) vm.runInContext(readFileSync(resolve(root, file), 'utf8'), ctx);
  return ctx.VTX.sites;
}
const manifest = JSON.parse(readFileSync(resolve(root, 'manifest.json'), 'utf8'));
const packageInfo = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.version, packageInfo.version);
assert.deepEqual(manifest.permissions, ['storage', 'scripting', 'activeTab']);
assert.equal(manifest.content_scripts, undefined, 'Use per-site dynamic registration.');
const references = [manifest.background.service_worker, manifest.action.default_popup,
  manifest.options_ui.page, ...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon)];
for (const file of references) assert.ok(statSync(resolve(root, file)).isFile(), `Missing ${file}`);
const { contentFilesForHost } = loadSites();
for (const host of ['www.youtube.com', 'nebula.tv']) {
  for (const file of contentFilesForHost(host)) assert.ok(statSync(resolve(root, file)).isFile(), `Missing ${file}`);
}
for (const file of ['update/update.sh', 'Update VideoTune.command']) {
  assert.ok(statSync(resolve(root, file)).mode & 0o111, `${file} must be executable so it can be double-clicked or run.`);
}
for (const file of ['update/update.ps1', 'Update VideoTune.bat']) assert.ok(statSync(resolve(root, file)).isFile(), `Missing ${file}`);
const sources = walk(resolve(root, 'src'));
for (const file of sources.filter(file => file.endsWith('.js'))) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
}
for (const file of sources.filter(file => file.endsWith('.html'))) {
  const html = readFileSync(file, 'utf8');
  for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    assert.ok(!/^https?:/.test(match[1]), 'UI resources must be bundled.');
    const [path, anchor] = match[1].split('#');
    const target = path ? resolve(dirname(file), path) : file;
    assert.ok(statSync(target).isFile(), `Missing ${match[1]}`);
    if (anchor) assert.ok(readFileSync(target, 'utf8').includes(`id="${anchor}"`), `Missing ${match[1]}`);
  }
}
for (const file of sources) {
  assert.ok(!file.includes('..'), relative(root, file));
}
console.log('Manifest, UI references and JavaScript syntax checked.');
