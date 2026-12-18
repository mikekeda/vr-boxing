// Builds dist/: the folder you upload to a web host.
// Bundles the game code into content-hashed files (the desktop emulator is a separate chunk), so after
// an update the Quest browser can never mix old cached files with new ones.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, rmSync, mkdirSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = root + 'dist/';
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist + 'assets', { recursive: true });

const res = await build({
  entryPoints: [root + 'src/app/main.js'],
  bundle: true,
  splitting: true,              // the desktop emulator becomes a separate file, loaded only with ?emulate=1
  format: 'esm',
  minify: true,
  target: 'chrome110',
  outdir: dist + 'assets',
  entryNames: '[name]-[hash]',
  chunkNames: '[name]-[hash]',
  alias: { three: root + 'vendor/three/three.module.js' },
  metafile: true,
  logLevel: 'warning',
});
const main = Object.keys(res.metafile.outputs).find((f) => res.metafile.outputs[f].entryPoint).split('/').pop();

const css = readFileSync(root + 'styles.css');
const cssName = `styles-${createHash('sha256').update(css).digest('hex').slice(0, 8)}.css`;
copyFileSync(root + 'styles.css', dist + 'assets/' + cssName);

let html = readFileSync(root + 'index.html', 'utf8');
html = html.replace(/\s*<script type="importmap">[\s\S]*?<\/script>/, '');
html = html.replace('href="styles.css"', `href="assets/${cssName}"`);
html = html.replace('src="src/app/main.js"', `src="assets/${main}"`);
writeFileSync(dist + 'index.html', html);
writeFileSync(dist + '.nojekyll', '');
for (const f of ['favicon.svg', 'robots.txt', 'LICENSE', 'THIRD_PARTY_LICENSES.txt']) copyFileSync(root + f, dist + f);
const kb = Object.entries(res.metafile.outputs).map(([f, o]) => `${f.split('/').pop()} ${(o.bytes / 1024).toFixed(0)} KB`);
console.log('Built dist/:', ['index.html', 'assets/' + cssName, ...kb].join(', '));
