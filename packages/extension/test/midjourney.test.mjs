// Midjourney: which job a click made comes only from Midjourney's own answer to that click; anything else is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const { judgeAnswers, crossCheck } = await import('../.test-build/mjjudge.js');
const pack = JSON.parse(fs.readFileSync(path.join(here, '../../../packs/midjourney/pack.json'), 'utf8'));
const A = '11111111-2222-4333-8444-555555555555';
const B = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const ans = (req, success, failure = []) => ({ status: 200, req: JSON.stringify(req), res: { success: success.map((job_id) => ({ job_id })), failure } });

test('midjourney: one answer with one id that carries the prompt is this job', () => {
  const job = { kind: 'imagine', prompt: 'a red 1967 coupe, studio photo --ar 3:2' };
  assert.deepEqual(judgeAnswers(job, [ans({ prompt: 'a red 1967 coupe, studio photo --ar 3:2 --v 7' }, [A])]), { mj: A });
  // Midjourney rewrites links and dashes: still the same prompt
  const edit = { kind: 'edit', prompt: 'paint it \u2014 gouache https://x.example/a.png' };
  assert.deepEqual(judgeAnswers(edit, [ans({ t: 'https://s.mj.run/zz paint it -- gouache' }, [A])]), { mj: A });
});

test('midjourney: anything else is unknown-id or not sent, never a guess', () => {
  const job = { kind: 'imagine', prompt: 'a blue boat' };
  assert.match(judgeAnswers(job, []).error, /^unknown-id/);
  assert.match(judgeAnswers(job, [ans({ prompt: 'a blue boat' }, [A, B])]).error, /^unknown-id/);
  assert.match(judgeAnswers(job, [ans({ prompt: 'a blue boat' }, [A]), ans({ prompt: 'a blue boat' }, [B])]).error, /^unknown-id/);
  assert.match(judgeAnswers(job, [ans({ prompt: 'another prompt' }, [A])]).error, /^unknown-id.*prompt/);
  assert.match(judgeAnswers(job, [ans({ prompt: 'a blue boat' }, [], [{ message: 'Queue full' }])]).error, /^not sent: Queue full/);
});

test('midjourney: upscale and vary must name the source job and version', () => {
  const up = { kind: 'upscale', source_job: A, source_index: 2 };
  assert.deepEqual(judgeAnswers(up, [ans({ parent: A, index: 2, type: 'upscale' }, [B])]), { mj: B });
  assert.match(judgeAnswers(up, [ans({ parent: A, index: 1 }, [B])]).error, /^unknown-id/);
  assert.match(judgeAnswers(up, [ans({ parent: B, index: 2 }, [B])]).error, /^unknown-id/);
  assert.equal(crossCheck(up, { id: B, type: 'v7_upscale_4k', parent_id: A, parent_grid: 2, cmd: '', t: '' }), null);
  assert.match(crossCheck(up, { id: B, type: 'v7_diffusion', parent_id: A, parent_grid: 2, cmd: '', t: '' }), /type/);
  assert.match(crossCheck({ kind: 'imagine', prompt: 'a blue boat' }, { id: A, type: '', parent_id: null, parent_grid: null, cmd: 'a red car', t: '' }), /not this prompt/);
});

test('midjourney pack: every tool is a native step, write tools are marked, ids take the uuid form', () => {
  const ids = pack.tools.map((t) => t.id);
  assert.deepEqual(ids, ['mj_status', 'mj_imagine', 'mj_edit', 'mj_upscale', 'mj_vary', 'mj_job', 'mj_recent', 'mj_folder_add', 'mj_images', 'mj_upload', 'mj_save_images']);
  for (const t of pack.tools) {
    assert.equal(t.steps.length, 1); assert.equal(t.steps[0].op, 'native');
    assert.equal(t.kind, ['mj_status', 'mj_job', 'mj_recent', 'mj_images'].includes(t.id) ? 'read' : 'write', t.id);
    if (t.input.properties.job) assert.match(t.input.properties.job.pattern, /\[0-9a-f\]\{8\}/);
  }
  assert.deepEqual(pack.domains, ['www.midjourney.com']);
});

test('midjourney pack: mj_upload takes its pictures through the server (x-duo-fetch), so ids and data values work too', () => {
  const up = pack.tools.find((t) => t.id === 'mj_upload');
  assert.equal(up.input.properties.image['x-duo-fetch'], 'image');
  assert.deepEqual(up.input.required, ['image']);
  const im = pack.tools.find((t) => t.id === 'mj_images');
  assert.deepEqual(im.input.properties.size.enum, ['preview', 'full']);
});

test('midjourney upload: the request is the one midjourney.com sends (form file + optimistic_id = SHA-256, CSRF header)', async () => {
  const { pageUpload } = await import('../.test-build/mjpage.js');
  const bytes = Buffer.from('\x89PNG\r\n\x1a\nsome picture bytes', 'latin1');
  const want = (await import('node:crypto')).createHash('sha256').update(bytes).digest('hex');
  const seen = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url, init });
    return new Response(JSON.stringify({ shortUrl: 'https://s.mj.run/abc', bucketPathname: 'u1/x.png' }), { status: 200 });
  };
  try {
    const r = await pageUpload(bytes.toString('base64'), 'image/png', 'image.png');
    assert.deepEqual(r, { url: 'https://s.mj.run/abc', path: 'u1/x.png', status: 200 });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, '/api/storage-upload-file');
    assert.equal(seen[0].init.method, 'POST');
    assert.equal(seen[0].init.headers['X-CSRF-Protection'], '1');
    const fd = seen[0].init.body;
    assert.equal(fd.get('optimistic_id'), want);
    const f = fd.get('file');
    assert.equal(f.type, 'image/png');
    assert.deepEqual(Buffer.from(await f.arrayBuffer()), bytes);
    globalThis.fetch = async () => new Response(JSON.stringify({ error: 'image_denied' }), { status: 400 });
    assert.match((await pageUpload(bytes.toString('base64'), 'image/png', 'image.png')).error, /answered 400 \(image_denied\)/);
  } finally {
    globalThis.fetch = orig;
  }
});
