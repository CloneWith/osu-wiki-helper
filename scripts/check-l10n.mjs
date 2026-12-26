// Verifies that:
//  - every `l10n.t('...')` message in src/ has a Chinese translation in l10n/bundle.l10n.zh-cn.json
//  - every `%key%` referenced from package.json exists in package.nls.json and package.nls.zh-cn.json
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let failed = false;

function fail(msg) {
  failed = true;
  console.error('FAIL ' + msg);
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

const used = new Map(); // key -> first file
for (const file of walk(join(root, 'src'))) {
  const text = readFileSync(file, 'utf8');
  const re = /l10n\.t\(\s*'((?:[^'\\]|\\.)*)'/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const key = m[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\');
    if (!used.has(key)) used.set(key, file.slice(root.length + 1));
  }
}

const bundlePath = join(root, 'l10n', 'bundle.l10n.zh-cn.json');
const bundle = existsSync(bundlePath) ? JSON.parse(readFileSync(bundlePath, 'utf8')) : {};

for (const [key, file] of used) {
  if (!(key in bundle)) fail(`missing zh-cn translation for ${JSON.stringify(key)} (used in ${file})`);
}
for (const key of Object.keys(bundle)) {
  if (!used.has(key)) fail(`unused translation key ${JSON.stringify(key)}`);
}
if (bundle.__comment) delete bundle.__comment;

// package.nls coverage
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const pkgText = JSON.stringify(pkg);
const nlsKeys = new Set([...pkgText.matchAll(/%([\w.\-]+)%/g)].map((m) => m[1]));
for (const nls of ['package.nls.json', 'package.nls.zh-cn.json']) {
  const p = join(root, nls);
  if (!existsSync(p)) {
    fail(`missing ${nls}`);
    continue;
  }
  const data = JSON.parse(readFileSync(p, 'utf8'));
  for (const key of nlsKeys) {
    if (!(key in data)) fail(`${nls}: missing key ${JSON.stringify(key)}`);
  }
  for (const key of Object.keys(data)) {
    if (!nlsKeys.has(key)) fail(`${nls}: unused key ${JSON.stringify(key)}`);
  }
}

console.log(`l10n keys in source: ${used.size}; bundle keys: ${Object.keys(bundle).length}; nls keys: ${nlsKeys.size}`);
if (failed) process.exit(1);
console.log('l10n OK');
