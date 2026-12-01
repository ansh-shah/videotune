import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
function walk(folder) {
  return readdirSync(folder).sort().flatMap(name => {
    const path = resolve(folder, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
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
const sources = walk(resolve(root, 'src'));
for (const file of sources.filter(file => file.endsWith('.js'))) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
}
for (const file of sources.filter(file => file.endsWith('.html'))) {
  const html = readFileSync(file, 'utf8');
  for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    assert.ok(!/^https?:/.test(match[1]), 'UI resources must be bundled.');
    assert.ok(statSync(resolve(dirname(file), match[1].split("#")[0])).isFile(), `Missing ${match[1]}`);
  }
}
for (const file of sources) {
  assert.ok(!file.includes('..'), relative(root, file));
}
console.log('Manifest, UI references and JavaScript syntax checked.');
