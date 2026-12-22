// "Deliver when ready" (src/follow.ts, docs/protocol.md "Delivery"), against a stubbed chrome.storage and fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pack = JSON.parse(fs.readFileSync(path.join(root, '../../packs/midjourney/pack.json'), 'utf8'));
const store = {};
globalThis.chrome = { storage: { local: {
  get: async (k) => (k in store ? { [k]: store[k] } : {}),
  set: async (o) => { Object.assign(store, JSON.parse(JSON.stringify(o))); }, // what does not survive JSON does not survive a restart
} } };
const posts = [];
let answer = () => new Response('ok', { status: 200 });
globalThis.fetch = async (url, init) => { posts.push({ url: String(url), type: init.headers['content-type'], body: JSON.parse(init.body) }); return answer(); };
const F = await import('../.test-build/follow.js');
Object.assign(F.timing, { fastMs: 10, slowMs: 10, thenTries: 3 });

const MJ = '11111111-2222-3333-4444-555555555555';
const imagine = pack.tools.find((t) => t.id === 'mj_imagine');
const input = { prompt: 'a red car', deliver_to: 'https://hook.example/in/KEY?sig=S' };
const started = { job: MJ, kind: 'imagine', indexes: [0, 1, 2, 3] };
const reports = [];
const report = async (l) => { reports.push(l); };
const reset = () => { posts.length = 0; reports.length = 0; delete store.follows; answer = () => new Response('ok', { status: 200 }); };
/** Tick until the list is empty (or `rounds` ticks). */
const drain = async (run, rounds = 30) => { for (let i = 0; i < rounds && (await F.pending()).length; i++) { await F.tick({ run, report }); await new Promise((r) => setTimeout(r, 15)); } };

test('follow: only https or this computer; a tool without follow refuses deliver_to; no link means no delivery', () => {
  assert.equal(F.wanted(imagine, { prompt: 'x' }), false);
  assert.equal(F.wanted(imagine, input), true);
  assert.equal(F.wanted(imagine, { deliver_to: 'http://127.0.0.1:8797/hook/k' }), true);
  for (const bad of ['http://example.com/x', 'nope', 'https://u:p@example.com/x', 'https://example.com/x#a', 'https://example.com/{n}', 'http://intranet.example/x']) assert.throws(() => F.wanted(imagine, { deliver_to: bad }), /deliver_to/, bad);
  assert.throws(() => F.wanted(pack.tools.find((t) => t.id === 'mj_job'), input), /does not take deliver_to/);
  assert.equal(F.filesUrl('https://hook.example/in/KEY/?sig=S'), 'https://hook.example/in/KEY/{n}?sig=S');
});

test('follow: the plan comes from the pack: poll mj_job, then mj_save_images to <link>/{n} with the job\'s own versions', () => {
  const it = F.plan(pack, imagine, input, 'c_1', started, 1000);
  assert.deepEqual(it.poll, { tool: 'mj_job', args: { job: MJ, wait_seconds: 0 } });
  assert.deepEqual(it.then, [{ tool: 'mj_save_images', args: { job: MJ, upload_url: 'https://hook.example/in/KEY/{n}?sig=S', indexes: [0, 1, 2, 3] } }]);
  assert.throws(() => F.plan(pack, imagine, input, 'c_1', {}, 1000), /missing value|result/); // an answer without a job id cannot be followed
  for (const id of ['mj_imagine', 'mj_edit', 'mj_upscale', 'mj_vary']) assert.ok(pack.tools.find((t) => t.id === id).follow, id);
});

test('follow: not ready, a poll that fails, then ready: files handed over, the outcome POSTed once, one log line without the link', async () => {
  reset();
  await F.add(F.plan(pack, imagine, input, 'c_1', started, Date.now()));
  const ran = [];
  let n = 0;
  const run = async (p, tool, args) => {
    ran.push(tool);
    if (tool === 'mj_job') { n++; if (n === 2) throw new Error('the page did not answer'); return n < 4 ? { text: 'not ready', data: { job: MJ, ready: false } } : { text: 'Job is ready.', data: { job: MJ, ready: true, images: ['a', 'b', 'c', 'd'] } }; }
    return { text: 'Uploaded 4 picture(s).', data: { saved: [0, 1, 2, 3] } };
  };
  await drain(run);
  assert.deepEqual(ran, ['mj_job', 'mj_job', 'mj_job', 'mj_job', 'mj_save_images']);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, input.deliver_to);
  assert.equal(posts[0].type, 'application/json');
  assert.deepEqual({ ...posts[0].body, steps: posts[0].body.steps.map((s) => s.tool) }, { delivery: 'c_1', pack: 'midjourney', tool: 'mj_imagine', ok: true, text: 'Job is ready.', data: { job: MJ, ready: true, images: ['a', 'b', 'c', 'd'] }, steps: ['mj_save_images'] });
  assert.deepEqual(reports, [{ id: 'c_1', pack: 'midjourney', tool: 'mj_imagine', ok: true, delivered: true, host: 'hook.example', note: 'Uploaded 4 picture(s).' }]);
  assert.ok(!JSON.stringify(reports).includes('KEY') && !JSON.stringify(reports).includes('sig'));
});

test('follow: the site says the job failed: the failure is delivered, nothing is handed over', async () => {
  reset();
  await F.add(F.plan(pack, imagine, input, 'c_2', started, Date.now()));
  const ran = [];
  await drain(async (p, tool) => { ran.push(tool); return { text: 'Job: moderated', data: { job: MJ, ready: false, error: 'moderated' } }; });
  assert.deepEqual(ran, ['mj_job']);
  assert.equal(posts[0].body.ok, false);
  assert.equal(posts[0].body.error, 'moderated');
  assert.deepEqual([reports[0].ok, reports[0].delivered], [false, true]);
});

test('follow: a hand-over that keeps failing is tried thenTries times, then the failure is delivered', async () => {
  reset();
  await F.add(F.plan(pack, imagine, input, 'c_3', started, Date.now()));
  let saves = 0;
  await drain(async (p, tool) => { if (tool === 'mj_job') return { text: 'ready', data: { ready: true } }; saves++; throw new Error('the upload of picture 2 answered 500'); });
  assert.equal(saves, 3);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.ok, false);
  assert.match(posts[0].body.error, /mj_save_images: the upload of picture 2 answered 500/);
});

test('follow: the link is down: kept and tried again; a 4xx is final and logged as not delivered', async () => {
  reset();
  await F.add(F.plan(pack, imagine, input, 'c_4', started, Date.now()));
  let saves = 0;
  const run = async (p, tool) => { if (tool === 'mj_job') return { text: 'ready', data: { ready: true } }; saves++; return { text: 'Uploaded.', data: {} }; };
  answer = () => new Response('down', { status: 503 });
  await drain(run, 3);
  assert.equal((await F.pending()).length, 1);
  assert.equal((await F.pending())[0].phase, 'report');
  answer = () => { throw new TypeError('Failed to fetch'); }; // offline, or no CORS
  await drain(run, 2);
  assert.equal((await F.pending()).length, 1);
  answer = () => new Response('ok', { status: 200 });
  await drain(run);
  assert.equal(saves, 1, 'the files are not handed over again when only the last POST failed');
  assert.equal(reports.length, 1);
  assert.equal(reports[0].delivered, true);

  reset();
  await F.add(F.plan(pack, imagine, input, 'c_5', started, Date.now()));
  answer = () => new Response('no such key', { status: 404 });
  await drain(run);
  assert.deepEqual([posts.length, reports[0].delivered, reports[0].note], [1, false, 'the link refused the result']);
});

test('follow: never ready: after maxAgeMs a failure is delivered; the list survives a restart (it is plain JSON in storage)', async () => {
  reset();
  await F.add(F.plan(pack, imagine, input, 'c_6', started, Date.now() - F.timing.maxAgeMs - 1000));
  assert.deepEqual(Object.keys(store), ['follows']);
  assert.equal(await F.nextIn(), 0);
  await drain(async () => { throw new Error('must not run'); });
  assert.equal(posts[0].body.ok, false);
  assert.match(posts[0].body.error, /not ready after 60 minutes/);
  assert.equal(await F.nextIn(), null);
});
