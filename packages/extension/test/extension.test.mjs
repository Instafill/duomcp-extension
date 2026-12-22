// node --test test/   (after node build.mjs; `pnpm --filter @duomcp/extension test` does both). No browser needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const { limits: L, tpl, plan, allowedUrl, etsyPack } = await import('../.test-build/pure.js');

// ---------------------------------------------------------------- limits (ported from legacy/etsy-ext)
const C = L.cfgOf({ minGapMs: 30000, jitterMs: 0, dailyCaps: { pageLoads: 200, runs: 40 } });
const T0 = new Date(2026, 11, 21, 10, 0, 0).getTime();

test('limits: config comes from the pack (Etsy: 30 s gap, 200 loads, 40 runs)', () => {
  const c = L.cfgOf(etsyPack.pacing);
  assert.equal(c.minGapMs, 30000); assert.equal(c.navCap, 200); assert.equal(c.runCap, 40); assert.equal(c.jitterMs, 4000);
  assert.deepEqual(L.cfgOf(undefined), { minGapMs: 30000, jitterMs: 0, navCap: 200, runCap: 40 });
});

test('limits: one page load per 30 s, counted from the last load', () => {
  let st = L.fresh();
  assert.equal(L.gate(C, st, T0, 'nav').ok, true);
  st = L.recordNav(C, st, T0);
  const g = L.gate(C, st, T0 + 10000, 'nav', 'Etsy');
  assert.equal(g.ok, false); assert.equal(g.stopped, false); assert.equal(g.waitMs, 20000); assert.match(g.why, /one Etsy page load per 30 s/);
  st = L.touch(st, T0 + 5000); // the page finished loading 5 s later: the gap counts from there
  assert.equal(L.gate(C, st, T0 + 31000, 'nav').ok, false);
  assert.equal(L.gate(C, st, T0 + 35000, 'nav').ok, true);
  assert.equal(L.closedFor(C, st, T0 + 6000), T0 + 35000);
  assert.equal(L.closedFor(C, st, T0 + 36000), 0);
});

test('limits: jitter lengthens the gap by up to jitterMs', () => {
  const cj = L.cfgOf({ minGapMs: 30000, jitterMs: 4000 });
  const st = L.recordNav(cj, L.fresh(), T0, 0.5);
  assert.equal(st.gap, 32000);
  assert.equal(L.gate(cj, st, T0 + 31000, 'nav').ok, false);
  assert.equal(L.gate(cj, st, T0 + 32000, 'nav').ok, true);
  assert.equal(L.recordNav(cj, L.fresh(), T0, 1).gap, 34000);
});

test('limits: daily caps stop until local midnight, a new day starts again', () => {
  let st = L.fresh();
  for (let i = 0; i < 200; i++) st = L.recordNav(C, st, T0 + i);
  const g = L.gate(C, st, T0 + 3600000, 'nav');
  assert.equal(g.ok, false); assert.equal(g.stopped, true); assert.match(g.why, /daily cap of 200 page loads/);
  assert.equal(L.closedFor(C, st, T0 + 3600000), L.nextMidnight(T0));
  let r = L.fresh();
  for (let i = 0; i < 40; i++) r = L.recordRun(r, T0);
  assert.match(L.gate(C, r, T0, 'run').why, /daily cap of 40 runs/);
  const tomorrow = L.nextMidnight(T0) + 1000;
  assert.equal(L.gate(C, st, tomorrow, 'nav').ok, true);
  assert.equal(L.gate(C, r, tomorrow, 'run').ok, true);
});

test('limits: a restricted page stops everything until midnight, only lift opens it', () => {
  let st = L.trip(L.fresh(), T0, 'unusual activity');
  for (const k of ['nav', 'run']) { const g = L.gate(C, st, T0 + 1000, k); assert.equal(g.ok, false); assert.equal(g.stopped, true); assert.match(g.why, /unusual activity/); }
  assert.equal(L.closedFor(C, st, T0 + 1000), L.nextMidnight(T0));
  st = L.lift(st);
  assert.equal(L.gate(C, st, T0 + 1000, 'nav').ok, true);
  assert.equal(L.clock(new Date(2026, 0, 1, 9, 5).getTime()), '09:05');
});

// ---------------------------------------------------------------- templating, allowedUrl
test('template: whole values, text, url encoding, missing values refused', () => {
  const ctx = { input: { listing_id: '123', name: 'a b/c', nested: { x: 1 } }, steps: { open: { url: 'u' } } };
  assert.deepEqual(tpl.template('{{input}}', ctx), ctx.input);
  assert.deepEqual(tpl.template({ mode: 'edit', input: '{{input}}' }, ctx), { mode: 'edit', input: ctx.input });
  assert.equal(tpl.template('https://www.etsy.com/x/edit/{{input.listing_id}}', ctx, encodeURIComponent), 'https://www.etsy.com/x/edit/123');
  assert.equal(tpl.template('q={{ input.name }}', ctx, encodeURIComponent), 'q=a%20b%2Fc');
  assert.equal(tpl.template('{{steps.open.url}}', ctx), 'u');
  assert.throws(() => tpl.template('https://www.etsy.com/x/edit/{{input.nope}}', ctx), /missing value/);
  assert.throws(() => tpl.template('{{window.x}}', ctx), /unknown template root/);
  assert.equal(tpl.supports('1'), true); assert.equal(tpl.supports('2'), false); assert.equal(tpl.supports(undefined), true);
});

test('allowedUrl: https on the pack domains only', () => {
  assert.equal(allowedUrl(etsyPack, 'https://www.etsy.com/your/shops/me/listing-editor/create'), true);
  assert.equal(allowedUrl(etsyPack, 'http://www.etsy.com/'), false);
  assert.equal(allowedUrl(etsyPack, 'https://www.etsy.com.evil.example/'), false);
  assert.equal(allowedUrl(etsyPack, 'https://evil.example/?u=https://www.etsy.com'), false);
  assert.equal(allowedUrl(etsyPack, 'not a url'), false);
});

test('pack: every native step names a function the extension has', () => {
  const src = fs.readFileSync(path.join(root, 'src/native/index.ts'), 'utf8');
  for (const t of etsyPack.tools) for (const s of t.steps) if (s.op === 'native') assert.match(src, new RegExp('"' + s.fn.replace(/\./g, '\\.') + '"'), s.fn);
  for (const t of etsyPack.tools) for (const s of t.steps) if (s.op === 'navigate') assert.equal(allowedUrl(etsyPack, s.url.replace(/\{\{[^}]+\}\}/g, '1')), true, s.url);
});

// ---------------------------------------------------------------- tool input -> page plan
test('plan: snake_case tool input maps to the page code keys', () => {
  const p = plan.toPlan('edit', {
    listing_id: '4643881802', title: 'T', tags: ['a'], price: 12.5, photo_urls: [{ b64: 'AAAA', name: 'a.jpg', type: 'image/png' }, { b64: 'BBBB' }],
    photo_mode: 'replace', variations: [{ name: 'Size', options: ['S', 'M'] }], rows: [{ opts: ['S'], price: 10 }],
    personalization: [{ type: 'text', title: 'Name', required: true }], processing_profile: 'Ready', shipping_profile: 'Free', returns_policy: '30',
    who_made: 'I did', when_made: 'Made to order', is_supply: false, production_partners: ['Prodigi'], attributes: { Orientation: 'Vertical' }, save: 'draft',
  });
  assert.deepEqual(p.target, { mode: 'edit', id: '4643881802' });
  assert.deepEqual(p.photos, [{ b64: 'AAAA', name: 'a.jpg', type: 'image/png' }, { b64: 'BBBB', name: 'photo-2.jpg', type: 'image/jpeg' }]);
  assert.equal(p.photoMode, 'replace'); assert.equal(p.processing, 'Ready'); assert.equal(p.shipping, 'Free'); assert.equal(p.returns, '30');
  assert.equal(p.whoMade, 'I did'); assert.equal(p.whenMade, 'Made to order'); assert.equal(p.isSupply, false); assert.deepEqual(p.partners, ['Prodigi']);
  assert.deepEqual(p.customOptions, [{ type: 'text', title: 'Name', required: true }]); assert.equal(p.personalization, undefined);
  assert.equal(p.saveDraft, true); assert.equal(p.publish, undefined); assert.equal(p.dryRun, undefined);
  assert.deepEqual(plan.toPlan('create', {}), { dryRun: true, target: { mode: 'create' } });
  assert.equal(plan.toPlan('copy', { listing_id: '12345', save: 'publish' }).publish, true);
});

test('plan: bad input is refused before anything runs', () => {
  assert.throws(() => plan.toPlan('edit', {}), /listing_id/);
  assert.throws(() => plan.toPlan('edit', { listing_id: '../x' }), /listing_id/);
  assert.throws(() => plan.toPlan('create', { photo_urls: ['https://x.example/a.jpg'] }), /not downloaded/);
  assert.throws(() => plan.toPlan('create', { save: 'yes' }), /save must be/);
});

test('plan: the page report is read for the listing id and outcome', () => {
  const pub = plan.parseReport('T 40s: done\nok title\nread back: everything as planned\nok publish: pressed\nok listing: listing 4643881802 (active) https://www.etsy.com/listing/4643881802');
  assert.deepEqual([pub.ok, pub.listingId, pub.status, pub.published], [true, '4643881802', 'active', true]);
  const draft = plan.parseReport('x: done\nok save draft: saved\ndraft is listing 555666 ');
  assert.deepEqual([draft.listingId, draft.status, draft.saved], ['555666', 'draft', true]);
  const dry = plan.parseReport('x: 1 step(s) failed\nFAIL tags: no input\nNOT PUBLISHED (dry run). Editor: https://www.etsy.com/your/shops/me/listing-editor/edit/777888');
  assert.deepEqual([dry.ok, dry.failed, dry.listingId, dry.published], [true, 1, '777888', false]);
  assert.equal(plan.parseReport('STOP RATE LIMIT: stopped for the day').ok, false);
  assert.equal(plan.parseReport('FAIL plan invalid:\ntitle must be').ok, false);
});

// ---------------------------------------------------------------- the Etsy page code (ported from legacy)
function load(reply, pathname = '/your/shops/me/listing-editor/create') {
  const listeners = [];
  const g = {
    addEventListener: (t, f) => listeners.push([t, f]),
    postMessage(m) { if (m && m.duo === 'req') setTimeout(() => { for (const [t, f] of listeners) if (t === 'message') f({ source: g, data: { duo: 'res', id: m.id, ...reply(m) } }); }, 1); },
    location: { pathname, href: 'https://www.etsy.com' + pathname },
  };
  const doc = { querySelector: () => null, querySelectorAll: () => [], getElementById: (id) => (id === 'listing-title-input' ? { value: '' } : null), title: 'Etsy' };
  const src = fs.readFileSync(path.join(root, 'dist/native/etsy-page.js'), 'utf8');
  const fn = new Function('window', 'document', 'sessionStorage', 'location', src + '\nreturn window.duoEtsy;');
  return fn(g, doc, { getItem() {}, setItem() {} }, g.location);
}

test('page code: plan normalize and validation catch what Etsy would refuse', () => {
  const E = load(() => ({ ok: true }));
  assert.equal(typeof E.run, 'function'); assert.equal(typeof E.read, 'function'); assert.equal(typeof E.result, 'function');
  const bad = E._plan.normalize({ title: 'x'.repeat(141), tags: Array(14).fill('a').concat(['y'.repeat(21)]), customOptions: [{ title: 'q', instructions: 'ONE TWO words' }], variations: [{ name: 'a', options: ['1', '1'] }], rows: [{ opts: ['1', '2'] }] });
  const errs = E._plan.validate(bad).join('\n');
  for (const w of ['title must be', 'more than 13 tags', 'tag over 20', 'ALL-CAPS', 'duplicate options', 'wrong number']) assert.match(errs, new RegExp(w));
});

test('page code: never publishes without publish:true, no purchase path, no PostersHQ leftovers', () => {
  const src = fs.readFileSync(path.join(root, 'dist/native/etsy-page.js'), 'utf8');
  assert.match(src, /p\.publish === true && p\.dryRun !== true/);
  assert.match(src, /const NEVER = /);
  assert.doesNotMatch(src, /\.submit\(\)/);
  assert.doesNotMatch(src, /phq|PostersHQ|server\.mjs|127\.0\.0\.1/i);
});

test('page code: a run does not start when the extension says stop, or cannot be asked', async () => {
  const stopped = load((m) => (m.op === 'gate' ? { ok: true, open: false, stopped: true, waitMs: 60000, why: 'stopped for the day: unusual activity' } : { ok: true }));
  assert.match(await stopped.run({ title: 'x', dryRun: true }), /^STOP RATE LIMIT: stopped for the day/);
  const gap = load((m) => (m.op === 'gate' ? { ok: true, open: false, stopped: false, waitMs: 12000, why: 'one Etsy page load per 30 s' } : { ok: true }));
  assert.match(await gap.run({ title: 'x', dryRun: true }), /wait 12 s/);
  const errored = load(() => ({ ok: false, error: 'no extension' }));
  assert.match(await errored.run({ title: 'x', dryRun: true }), /rate limit could not be asked/);
  const named = load(() => ({ ok: true, open: true }));
  assert.match(await named.run('supra-poster'), /give the plan as an object/);
  const elsewhere = load(() => ({ ok: true, open: true }), '/your/shops/me/tools/listings');
  assert.match(await elsewhere.run({ title: 'x' }), /^NAVIGATE https:\/\/www\.etsy\.com\/your\/shops\/me\/listing-editor\/create/);
});

// ---------------------------------------------------------------- the built extension
test('build: every file the manifest names exists in dist/', () => {
  const dist = path.join(root, 'dist');
  const m = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
  assert.equal(m.manifest_version, 3); assert.equal(m.name, 'Duo MCP');
  const files = [m.background.service_worker, m.action.default_popup, m.options_ui.page, ...Object.values(m.icons), ...Object.values(m.action.default_icon), ...m.content_scripts.flatMap((c) => c.js)];
  for (const f of files) assert.ok(fs.existsSync(path.join(dist, f)), 'missing ' + f);
  for (const h of ['popup.html', 'options.html']) for (const [, ref] of fs.readFileSync(path.join(dist, h), 'utf8').matchAll(/(?:src|href)="([^"#:]+)"/g)) assert.ok(fs.existsSync(path.join(dist, ref)), h + ' -> ' + ref);
  for (const d of etsyPack.domains) assert.ok(m.host_permissions.includes('https://' + d + '/*'), 'host permission for ' + d);
  assert.ok(m.content_scripts.some((c) => c.matches.includes('https://duomcp.com/connect*') && c.js.includes('connect.js')));
  assert.equal(fs.readFileSync(path.join(dist, 'icons/icon128.png')).subarray(1, 4).toString(), 'PNG');
});

test('build: the service worker bundle is a self-contained module with no remote code', () => {
  const bg = fs.readFileSync(path.join(root, 'dist/background.js'), 'utf8');
  assert.doesNotMatch(bg, /^\s*import\s/m, 'no imports left after bundling');
  assert.doesNotMatch(bg, /\beval\(|new Function\(|importScripts\(/);
  assert.match(bg, /etsy_create_listing/); // the bundled pack
  assert.match(bg, /addEventListener\("push"/); assert.match(bg, /addEventListener\("pushsubscriptionchange"/);
  assert.match(bg, /periodInMinutes: 1/);
  const m = JSON.parse(fs.readFileSync(path.join(root, 'dist/manifest.json'), 'utf8'));
  assert.ok(m.permissions.includes('notifications'), 'silent push needs the notifications permission'); assert.equal(m.version, JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version, 'manifest and package.json versions match');
});

test('plan: photo_order and shipping_index count from 1 in the tool, from 0 in the page code; link_photos passes through', async () => {
  const p = plan.toPlan('edit', { listing_id: '4643881802', photo_order: [8, 1], shipping_profile: 'Prints', shipping_index: 2, variations: [{ name: 'Size', options: ['A4'], link_photos: true }] });
  assert.deepEqual(p.photoOrder, [7, 0]);
  assert.equal(p.shippingIndex, 1);
  assert.equal(p.variations[0].linkPhotos, true);
  assert.equal(p.dryRun, true);
});
