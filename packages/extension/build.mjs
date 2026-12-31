// Builds the extension into dist/ (the folder "Load unpacked" points at) and the pure modules into .test-build/ for
// node --test.   node build.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, 'dist');
const alias = { '@duomcp/recipe': path.join(here, '../recipe/src/index.ts') };
const manifest = JSON.parse(fs.readFileSync(path.join(here, 'manifest.json'), 'utf8'));
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, 'native'), { recursive: true });

const common = { bundle: true, target: 'chrome116', alias, logLevel: 'warning', legalComments: 'none' };
await esbuild.build({ ...common, entryPoints: { background: 'src/background.ts' }, format: 'esm', outdir: dist, absWorkingDir: here });
await esbuild.build({ ...common, entryPoints: { popup: 'src/ui/popup.ts', options: 'src/ui/options.ts', connect: 'src/content/connect.ts', watch: 'src/content/watch.ts', bridge: 'src/content/bridge.ts', rec: 'src/content/rec.ts', 'rec-main': 'src/content/rec-main.ts' }, format: 'iife', outdir: dist, absWorkingDir: here });

// the Etsy page code: core + ops + run joined, as the legacy build did
const page = ['core.js', 'ops.js', 'run.js'].map((f) => fs.readFileSync(path.join(here, 'src/native/etsy/page', f), 'utf8')).join('\n').replaceAll('@VERSION@', manifest.version);
fs.writeFileSync(path.join(dist, 'native/etsy-page.js'), page);

for (const f of ['popup.html', 'options.html', 'style.css']) fs.copyFileSync(path.join(here, 'src/ui', f), path.join(dist, f));
fs.cpSync(path.join(here, 'icons'), path.join(dist, 'icons'), { recursive: true });
fs.writeFileSync(path.join(dist, 'manifest.json'), JSON.stringify(manifest, null, 2));

// pure modules for the tests
await esbuild.build({ ...common, entryPoints: { pure: 'src/pure.ts', conn: 'src/conn.ts', follow: 'src/follow.ts', files: 'src/files.ts', config: 'src/config.ts', mjjudge: 'src/native/midjourney/judge.ts', mjpage: 'src/native/midjourney/page.ts', gscparse: 'src/native/gsc/parse.ts', xparse: 'src/native/x/parse.ts', chatgptparse: 'src/native/chatgpt/parse.ts', recsan: 'src/recsan.ts' }, format: 'esm', platform: 'node', outdir: path.join(here, '.test-build'), absWorkingDir: here });
// the recorder stand-in for a browser without the extension (scripts/rec-standalone.ts): not part of the extension
const devOut = path.join(here, 'dist-dev');
fs.mkdirSync(devOut, { recursive: true });
await esbuild.build({ ...common, entryPoints: ['scripts/rec-standalone.ts'], format: 'iife', outfile: path.join(devOut, 'rec-standalone.js'), absWorkingDir: here, minify: true });
for (const f of ['rec-main', 'rec']) await esbuild.build({ ...common, entryPoints: [`src/content/${f}.ts`], format: 'iife', outfile: path.join(devOut, `${f}.js`), absWorkingDir: here, minify: true, banner: { js: '(function (chrome) {' }, footer: { js: '})(globalThis.chrome_shim);' } });
console.log('dist/ built, version', manifest.version);
