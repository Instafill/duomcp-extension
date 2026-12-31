// The HTTP long-poll line (docs/protocol.md, "The live connection"), against a stubbed chrome.* and fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const etsyPack = JSON.parse(fs.readFileSync(path.join(root, '../../packs/etsy/pack.json'), 'utf8'));
const store = {};
globalThis.chrome = {
  storage: { local: {
    get: async (k) => Object.fromEntries((Array.isArray(k) ? k : [k]).filter((x) => x in store).map((x) => [x, store[x]])),
    set: async (o) => { Object.assign(store, o); },
    remove: async (k) => { for (const x of Array.isArray(k) ? k : [k]) delete store[x]; },
  } },
  runtime: { getManifest: () => ({ version: '0.2.0' }), getPlatformInfo: async () => ({}) },
};
// a fake service worker registration: push subscriptions ("chrome" allows silent ones, "edge" refuses them) and notifications
const notes = [];
const pm = { mode: 'chrome', sub: null, subscribes: [], unsubscribes: 0, n: 0 };
pm.getSubscription = async () => pm.sub;
pm.subscribe = async (o) => {
  pm.subscribes.push({ userVisibleOnly: o.userVisibleOnly, keyLen: o.applicationServerKey.length });
  if (pm.mode === 'edge' && !o.userVisibleOnly) throw new Error("Push subscriptions that don't enable userVisibleOnly are not supported");
  if (pm.mode === 'none') throw new Error('denied');
  const sub = { endpoint: 'https://push.example/' + ++pm.n, toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'p', auth: 'a' } }; }, unsubscribe: async () => { pm.sub = null; pm.unsubscribes++; return true; } };
  pm.sub = sub;
  return sub;
};
globalThis.self = { registration: {
  pushManager: pm,
  showNotification: async (title, o) => { notes.push({ title, ...o, open: true }); },
  getNotifications: async ({ tag }) => notes.filter((x) => x.tag === tag && x.open).map((x) => ({ close() { x.open = false; } })),
} };
const session = {};
globalThis.chrome.storage.session = { get: async (k) => (k in session ? { [k]: session[k] } : {}), set: async (o) => { Object.assign(session, o); } };
const sent = [];
let script = [];
let pushRegistered = false; // like the server: 60 s backup polls once it has our push subscription
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const body = init.body ? JSON.parse(init.body) : undefined;
  sent.push({ path: u.pathname, auth: init.headers && init.headers.authorization, body });
  const step = script.find((s) => s.path === u.pathname && !s.used && (!s.when || s.when(body)));
  if (u.pathname === '/ext/push') pushRegistered = !!(body && body.sub);
  if (!step) return new Response(JSON.stringify({ calls: [], packsRev: body && body.packsRev, retryAfterMs: pushRegistered ? 60000 : 1000 }), { status: 200 }); // idle poll, answered at once, like the server
  step.used = true;
  if (step.fail) throw new TypeError('fetch failed');
  if (step.wait) await new Promise((r) => setTimeout(r, step.wait));
  return step.raw ? step.raw() : new Response(JSON.stringify(step.json ?? {}), { status: step.status ?? 200 });
};
const Conn = await import('../.test-build/conn.js');
const Files = await import('../.test-build/files.js');
const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 20)); } };

test('poll loop: hello, calls answered, packsRev change says hello again, 401 forgets the token', async () => {
  Object.assign(store, { base: 'http://localhost:8787', token: 'tok123', email: '' });
  script = [
    { path: '/ext/hello', json: { email: 'a@example.com', packs: [etsyPack], packsRev: 'r1' } },
    { path: '/ext/poll', when: (b) => b.packsRev === 'r1', json: { calls: [{ id: 'c1', pack: 'etsy', tool: 'etsy_nope', args: {} }], packsRev: 'r1' } },
    { path: '/ext/poll', when: (b) => b.packsRev === 'r1', json: { calls: [], packsRev: 'r2' } },
    { path: '/ext/hello', json: { email: 'a@example.com', packs: [etsyPack], packsRev: 'r2' } },
    { path: '/ext/poll', when: (b) => b.packsRev === 'r2', status: 401, json: { error: 'bad token' } },
  ];
  Conn.connect();
  await until(() => Conn.status().state === 'unpaired');
  const paths = sent.map((s) => s.path);
  assert.deepEqual(paths.slice(0, 2), ['/ext/hello', '/ext/poll']);
  assert.equal(paths.filter((p) => p === '/ext/hello').length, 2, 'hello again after packsRev changed');
  assert.ok(sent.every((s) => s.auth === 'Bearer tok123'), 'every request carries the device token');
  const { boot, ...hello } = sent[0].body;
  assert.deepEqual(hello, { version: '0.2.0', interpreter: '1', packs: ['etsy', 'midjourney', 'gsc', 'x', 'chatgpt'], serves: [] }, 'no serves setting: every site');
  assert.match(boot, /^[a-z0-9]{8,}$/, 'a start id per worker');
  const res = sent.find((s) => s.path === '/ext/result');
  assert.equal(res.body.id, 'c1'); assert.equal(res.body.ok, false); assert.match(res.body.error, /no tool etsy_nope/);
  assert.equal(store.token, undefined, '401 forgets the token');
  assert.equal(store.email, undefined);
});

test('poll loop: a network error is retried after a backoff, then connected', async () => {
  sent.length = 0;
  Object.assign(store, { base: 'http://localhost:8787', token: 'tok456' });
  script = [
    { path: '/ext/hello', fail: true },
    { path: '/ext/hello', json: { email: 'b@example.com', packs: [etsyPack], packsRev: 'x' } },
    { path: '/ext/poll', json: { calls: [], packsRev: 'x' } },
  ];
  Conn.connect();
  await until(() => Conn.status().state === 'offline');
  assert.match(Conn.status().lastError, /could not reach http:\/\/localhost:8787/);
  await until(() => Conn.status().state === 'connected', 6000);
  assert.equal(store.email, 'b@example.com');
  Conn.disconnect(true);
  assert.equal(Conn.status().state, 'unpaired');
});

test('files: a downloaded photo is fetched with the device token and handed over as base64', async () => {
  Object.assign(store, { base: 'http://localhost:8787', token: 'tok789' });
  sent.length = 0;
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x41]);
  script = [{ path: '/ext/file/f_abc', raw: () => new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } }) }];
  const f = await Files.fetchFile({ file: 'f_abc', name: 'a.png' });
  assert.deepEqual(f, { b64: Buffer.from(bytes).toString('base64'), name: 'a.png', type: 'image/png' });
  assert.equal(sent[0].auth, 'Bearer tok789');
  await assert.rejects(Files.fetchFile({ file: '../x' }), /bad file id/);
  script = [{ path: '/ext/file/gone', status: 404, json: {} }];
  await assert.rejects(Files.fetchFile({ file: 'gone' }), /could not be fetched \(404/);
});

test('files: a bucket file is read and written with its key headers and never the token; without a bucket the server gets the token', async () => {
  Object.assign(store, { base: 'http://localhost:8787', token: 'tok789' });
  const orig = globalThis.fetch;
  const seen = [];
  const R2 = 'https://acct.r2.cloudflarestorage.com/duomcp-files/u/u_1/';
  const KEY = { 'x-amz-server-side-encryption-customer-key': 'a2V5' };
  let mode = 'bucket';
  globalThis.fetch = async (url, init = {}) => {
    seen.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body });
    if (String(url).startsWith(R2 + 'in/')) return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } });
    if (String(url).endsWith('/ext/file/new')) {
      assert.deepEqual(JSON.parse(init.body), { type: 'image/jpeg', size: 4 });
      return new Response(JSON.stringify(mode === 'bucket'
        ? { file: 'f_out1', put: R2 + 'out/f_out1?X-Amz-Signature=s', headers: { ...KEY, 'if-none-match': '*' }, auth: false, url: R2 + 'out/f_out1?X-Amz-Signature=g', get_headers: KEY }
        : { file: 'f_out2', put: 'http://localhost:8787/ext/file/f_out2', headers: {}, auth: true, url: 'http://localhost:8787/files/f_out2', get_headers: {} }), { status: 200 });
    }
    if (init.method === 'PUT') return new Response('{}', { status: 200 });
    return new Response('{}', { status: 404 });
  };
  try {
    const f = await Files.fetchFile({ file: 'f_in1', name: 'm.png', get: { url: R2 + 'in/f_in1?X-Amz-Signature=x', headers: KEY } });
    assert.equal(f.b64, Buffer.from([1, 2, 3]).toString('base64'));
    assert.deepEqual(seen[0].headers, KEY); // the file's key, and no device token, goes to the bucket
    const blob = new Blob([new Uint8Array([9, 9, 9, 9])], { type: 'image/jpeg' });
    seen.length = 0;
    assert.deepEqual(await Files.putFile(blob, 'image/jpeg'), { file: 'f_out1', url: R2 + 'out/f_out1?X-Amz-Signature=g', headers: KEY });
    assert.equal(seen[1].method, 'PUT'); assert.match(seen[1].url, /\/out\/f_out1\?/);
    assert.deepEqual(seen[1].headers, { 'content-type': 'image/jpeg', ...KEY, 'if-none-match': '*' });
    mode = 'server'; seen.length = 0;
    assert.deepEqual(await Files.putFile(blob, 'image/jpeg'), { file: 'f_out2', url: 'http://localhost:8787/files/f_out2', headers: {} });
    assert.equal(seen[1].url, 'http://localhost:8787/ext/file/f_out2'); assert.equal(seen[1].headers.authorization, 'Bearer tok789');
  } finally {
    globalThis.fetch = orig;
  }
});

test('poll loop: after calls poll again at once; after an empty answer wait retryAfterMs (clamped 1-60 s, default 3 s)', async () => {
  assert.equal(Conn.pollWait(3000), 3000); assert.equal(Conn.pollWait(undefined), 3000); assert.equal(Conn.pollWait('x'), 3000);
  assert.equal(Conn.pollWait(10), 1000); assert.equal(Conn.pollWait(60000), 60000); assert.equal(Conn.pollWait(120000), 60000);
  sent.length = 0;
  Object.assign(store, { base: 'http://localhost:8787', token: 'tokw' });
  script = [
    { path: '/ext/hello', json: { email: 'c@example.com', packs: [etsyPack], packsRev: 'w' } },
    { path: '/ext/poll', json: { calls: [{ id: 'c9', pack: 'etsy', tool: 'etsy_nope', args: {} }], packsRev: 'w', retryAfterMs: 3000 } },
    { path: '/ext/poll', json: { calls: [], packsRev: 'w', retryAfterMs: 1500 } },
  ];
  const stamp = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => { stamp.push([new URL(url).pathname, Date.now()]); return orig(url, init); };
  Conn.connect();
  await until(() => stamp.filter(([p]) => p === '/ext/poll').length >= 3, 6000);
  Conn.disconnect(true);
  globalThis.fetch = orig;
  const polls = stamp.filter(([p]) => p === '/ext/poll').map(([, t]) => t);
  assert.ok(polls[1] - polls[0] < 500, 'after calls: again at once (' + (polls[1] - polls[0]) + ' ms)');
  assert.ok(polls[2] - polls[1] >= 1450, 'after an empty answer: waits retryAfterMs 1500 (' + (polls[2] - polls[1]) + ' ms)');
});

// ---------------------------------------------------------------- Web Push (docs/push.md)
const KEY = 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM'; // a P-256 public key, 65 bytes
const reset = (mode) => { Conn.disconnect(true); pushRegistered = false; sent.length = 0; notes.length = 0; Object.assign(pm, { mode, sub: null, subscribes: [], unsubscribes: 0 }); for (const k of ['pushKey', 'pushVisible']) delete store[k]; Object.assign(store, { base: 'http://localhost:8787', token: 'tokp' }); };
const helloWith = (pushKey) => ({ path: '/ext/hello', json: { email: 'p@example.com', packs: [etsyPack], packsRev: 'p', ...(pushKey ? { pushKey } : {}) } });
const nope = { calls: [{ id: 'j1', pack: 'etsy', tool: 'etsy_nope', args: {} }], packsRev: 'p', retryAfterMs: 60000 };

test('push: silent subscription first (Chrome), registered with POST /ext/push; idle loop stops, no keepalive', async () => {
  reset('chrome');
  script = [helloWith(KEY), { path: '/ext/push', json: { ok: true, retryAfterMs: 60000 } }, { path: '/ext/poll', json: { calls: [], packsRev: 'p', retryAfterMs: 60000 } }];
  Conn.connect();
  await until(() => sent.some((x) => x.path === '/ext/poll'));
  await new Promise((r) => setTimeout(r, 1500));
  assert.deepEqual(pm.subscribes, [{ userVisibleOnly: false, keyLen: 65 }]);
  const reg = sent.find((x) => x.path === '/ext/push');
  assert.equal(reg.body.visible, false); assert.equal(reg.body.sub.endpoint, pm.sub.endpoint); assert.equal(reg.auth, 'Bearer tokp');
  assert.equal(sent.filter((x) => x.path === '/ext/poll').length, 1, 'idle with push: no more polls until a push or the alarm');
  assert.equal(Conn.status().push, true); assert.equal(Conn.status().state, 'connected');
  assert.equal(Conn.keepaliveActive(), false, 'nothing keeps the worker awake while idle');
  assert.equal(store.pushVisible, false); assert.equal(store.pushKey, KEY);
});

test('push: a push polls at once and runs the call; a silent subscription shows no notification', async () => {
  script = [{ path: '/ext/poll', json: nope }];
  sent.length = 0;
  await Conn.onPush({ kind: 'call', tool: 'etsy_nope' });
  assert.deepEqual(sent.slice(0, 2).map((x) => x.path), ['/ext/poll', '/ext/result']);
  assert.equal(sent[1].body.id, 'j1');
  assert.equal(notes.length, 0, 'never a notification for a silent subscription');
  await until(() => !Conn.keepaliveActive());
});

test('push: Edge refuses silent push, so the extension subscribes visibly and shows one notification per job', async () => {
  reset('edge');
  script = [helloWith(KEY), { path: '/ext/push', json: { ok: true, retryAfterMs: 60000 } }, { path: '/ext/poll', json: { calls: [], packsRev: 'p', retryAfterMs: 60000 } }];
  Conn.connect();
  await until(() => sent.some((x) => x.path === '/ext/poll'));
  assert.deepEqual(pm.subscribes.map((x) => x.userVisibleOnly), [false, true]);
  assert.equal(sent.find((x) => x.path === '/ext/push').body.visible, true);
  assert.equal(store.pushVisible, true);
  Conn.timing.doneShownMs = 60;
  script = [{ path: '/ext/poll', json: nope }];
  const p = Conn.onPush({ kind: 'call', tool: 'etsy_nope' });
  await until(() => notes.length >= 2);
  assert.deepEqual(notes.map((x) => [x.title, x.body, x.tag]), [['Duo MCP', 'Working on etsy_nope', 'duo-job'], ['Duo MCP', 'Failed: this browser has no tool etsy_nope (update the Duo MCP extension)', 'duo-job']]);
  await p;
  assert.equal(notes.filter((x) => x.open).length, 0, 'closed after the job');
  // a push that finds nothing (the backup poll took the call) closes its notification at once
  notes.length = 0; script = [{ path: '/ext/poll', json: { calls: [], packsRev: 'p', retryAfterMs: 60000 } }];
  await Conn.onPush({ kind: 'call', tool: 'etsy_x' });
  assert.equal(notes.length, 1); assert.equal(notes[0].open, false);
});

test('push: a new server key replaces the subscription', async () => {
  reset('chrome');
  store.pushKey = 'OLDKEY'; pm.sub = { endpoint: 'https://push.example/old', toJSON() { return { endpoint: this.endpoint }; }, unsubscribe: async () => { pm.sub = null; pm.unsubscribes++; return true; } };
  script = [helloWith(KEY), { path: '/ext/push', json: { ok: true, retryAfterMs: 60000 } }, { path: '/ext/poll', json: { calls: [], packsRev: 'p', retryAfterMs: 60000 } }];
  Conn.connect();
  await until(() => sent.some((x) => x.path === '/ext/poll'));
  assert.equal(pm.unsubscribes, 1); assert.equal(pm.subscribes.length, 1);
  assert.notEqual(sent.find((x) => x.path === '/ext/push').body.sub.endpoint, 'https://push.example/old');
  // pushsubscriptionchange: subscribe again and register it
  pm.sub = null; sent.length = 0; script = [{ path: '/ext/push', json: { ok: true } }];
  await Conn.resubscribe();
  assert.equal(sent[0].path, '/ext/push'); assert.equal(pm.subscribes.length, 2);
});

test('push: no pushKey (or push refused) keeps polling every retryAfterMs with the keepalive', async () => {
  for (const [mode, key] of [['chrome', undefined], ['none', KEY]]) {
    reset(mode);
    script = [helloWith(key)];
    Conn.connect();
    await until(() => sent.filter((x) => x.path === '/ext/poll').length >= 3, 6000); // idle polls say retryAfterMs 1000
    assert.equal(sent.some((x) => x.path === '/ext/push'), false);
    assert.equal(Conn.status().push, false);
    assert.equal(Conn.keepaliveActive(), true, 'the worker is kept awake between polls');
    Conn.disconnect(true);
  }
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(Conn.keepaliveActive(), false);
});

test('push: when the server lost the subscription (retryAfterMs 3000 with push on), take a fresh one and register it', async () => {
  reset('chrome');
  script = [helloWith(KEY), { path: '/ext/push', json: { ok: true, retryAfterMs: 60000 } }, { path: '/ext/poll', json: { calls: [], packsRev: 'p', retryAfterMs: 60000 } }];
  Conn.connect();
  await until(() => sent.some((x) => x.path === '/ext/poll'));
  const first = pm.sub.endpoint;
  sent.length = 0;
  script = [{ path: '/ext/poll', json: { calls: [], packsRev: 'p', retryAfterMs: 3000 } }, helloWith(KEY), { path: '/ext/push', json: { ok: true, retryAfterMs: 60000 } }, { path: '/ext/poll', json: { calls: [], packsRev: 'p', retryAfterMs: 60000 } }];
  await Conn.onPush({ kind: 'call', tool: 'x' });
  await until(() => sent.some((x) => x.path === '/ext/push'));
  assert.equal(pm.unsubscribes, 1);
  assert.notEqual(sent.find((x) => x.path === '/ext/push').body.sub.endpoint, first);
});

test('pair.txt: an unpaired browser links itself once from the connect link in its folder, without any page', async () => {
  Conn.disconnect(true);
  for (const k of Object.keys(store)) delete store[k];
  globalThis.chrome.runtime.getURL = (p) => 'chrome-extension://duo/' + p;
  const orig = globalThis.fetch;
  const pairs = [];
  let file = 'https://duomcp.com/link/ABCD-EFGH\n';
  globalThis.fetch = async (url, init) => {
    if (url === 'chrome-extension://duo/pair.txt') return file === null ? new Response('', { status: 404 }) : new Response(file);
    if (new URL(url).pathname === '/api/pair') { pairs.push([new URL(url).origin, JSON.parse(init.body).code]); return new Response(JSON.stringify({ token: 'tokP', email: 'p@example.com' })); }
    return orig(url, init);
  };
  try {
    await Conn.pairFromFile();
    assert.deepEqual(pairs, [['https://duomcp.com', 'ABCD-EFGH']]);
    assert.equal(store.token, 'tokP'); assert.equal(store.base, 'https://duomcp.com');
    Conn.disconnect(true);
    delete store.token;
    await Conn.pairFromFile();
    assert.equal(pairs.length, 1, 'the same code is never tried twice');
    file = null;
    await Conn.pairFromFile();
    assert.equal(pairs.length, 1, 'no file, nothing to do');
  } finally { Conn.disconnect(true); globalThis.fetch = orig; }
});

test('serves: the settings page list wins; without it serves.txt in the extension folder; ids only', async () => {
  const Cfg = await import('../.test-build/config.js');
  const orig = globalThis.fetch;
  globalThis.chrome.runtime.getURL = (p) => 'chrome-extension://duo/' + p;
  globalThis.fetch = async (url) => (String(url).endsWith('/serves.txt') ? new Response('midjourney,\n etsy  BAD!id\n', { status: 200 }) : orig(url));
  try {
    delete store.serves;
    assert.deepEqual(await Cfg.getServes(), ['midjourney', 'etsy']);
    await Cfg.setServes(['etsy', '../x']);
    assert.deepEqual(await Cfg.getServes(), ['etsy']);
    await Cfg.setServes(null);
    assert.deepEqual(await Cfg.getServes(), ['midjourney', 'etsy']);
  } finally { globalThis.fetch = orig; delete store.serves; }
});
