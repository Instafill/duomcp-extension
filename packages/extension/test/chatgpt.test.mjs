// ChatGPT's plugin directory: the pack's shape and the pure helpers (src/native/chatgpt/parse.ts). Shapes as measured
// 2026-12-09..30 in a signed-in chatgpt.com tab (Builders HQ's hand crawl of the directory).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const P = await import('../.test-build/chatgptparse.js');
const pack = JSON.parse(fs.readFileSync(path.join(here, '../../../packs/chatgpt/pack.json'), 'utf8'));
const docs = JSON.parse(fs.readFileSync(path.join(here, '../../../packs/chatgpt/docs.json'), 'utf8'));
const native = fs.readFileSync(path.join(here, '../src/native/index.ts'), 'utf8');
const page = fs.readFileSync(path.join(here, '../src/native/chatgpt/page.ts'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(here, '../manifest.json'), 'utf8'));

test('chatgpt pack: opt-in, chatgpt.com only, reads only, native steps that exist, a docs line per tool', () => {
  assert.equal(pack.optIn, true);
  assert.deepEqual(pack.domains, ['chatgpt.com']);
  assert.ok(manifest.host_permissions.includes('https://chatgpt.com/*'));
  assert.deepEqual(pack.tools.map((t) => t.id), ['chatgpt_status', 'chatgpt_plugin_list', 'chatgpt_plugin_details', 'chatgpt_plugin_search']);
  for (const t of pack.tools) {
    assert.equal(t.kind, 'read', t.id);
    assert.equal(t.steps.length, 1); assert.equal(t.steps[0].op, 'native');
    assert.ok(native.includes('"' + t.steps[0].fn + '"'), t.steps[0].fn + ' is not in the extension');
    assert.ok(!('reason' in t.input.properties), t.id);
    assert.ok(docs.tools[t.id] && docs.tools[t.id].title && docs.tools[t.id].summary && docs.tools[t.id].alt, t.id + ' has no docs.json entry');
  }
  assert.equal(pack.tools.find((t) => t.id === 'chatgpt_plugin_details').input.properties.ids.maxItems, P.MAX_DETAILS);
});

test('page code never reads or sends an auth header or token', () => {
  assert.doesNotMatch(page, /authorization|bearer|accessToken|api\/auth\/session|oai-device|openai-sentinel/i);
  assert.match(page, /credentials: "include"/);
});

test('category and id checks', () => {
  assert.equal(P.categoryOf(' Productivity '), 'productivity');
  assert.equal(P.categoryOf('new-and-noteworthy'), 'new-and-noteworthy');
  assert.equal(P.categoryOf('../x'), null);
  assert.equal(P.idOf('plugin_asdk_app_6a789d2ee20c8191a7abd7c3736a7c2c'), 'plugin_asdk_app_6a789d2ee20c8191a7abd7c3736a7c2c');
  assert.equal(P.idOf('https://chatgpt.com/plugins/plugin_connector_1p_fd0f?search=cal'), 'plugin_connector_1p_fd0f');
  assert.equal(P.idOf('a/b'), null);
  const r = P.idsOf(['plugin_a1', 'plugin_a1', 'https://chatgpt.com/plugins/plugin_b2', 'bad id']);
  assert.deepEqual(r.ids, ['plugin_a1', 'plugin_b2']);
  assert.deepEqual(r.bad, ['bad id']);
  assert.deepEqual(P.idsOf('plugin_a1, plugin_c3').ids, ['plugin_a1', 'plugin_c3']);
});

test('search result links become ids in DOM order, once each, without directory pages', () => {
  const hrefs = ['/plugins/category/productivity', '/plugins/plugin_x1?search=seo', '/plugins/plugin_x2?search=seo', 'https://chatgpt.com/plugins/plugin_x1?search=seo', '/plugins', '/gpts/abc', '/plugins/search?q=seo'];
  assert.deepEqual(P.idsFromHrefs(hrefs), ['plugin_x1', 'plugin_x2']);
});

test('a category list page', () => {
  const p = P.listPage({ plugins: [{ id: 'plugin_a' }, { id: 'plugin_b', display_name: 'B' }, null], pagination: { next_page_token: 'tok==' }, category: { slug: 'sales' } });
  assert.deepEqual(p.ids, ['plugin_a', 'plugin_b']);
  assert.equal(p.next_page_token, 'tok==');
  assert.equal(P.listPage({ plugins: [], pagination: {} }).next_page_token, null);
  assert.equal(P.listPage({ error: 'x' }), null);
  assert.equal(P.listPath('sales', 'a+b/='), '/backend-api/ps/plugin-categories/sales/plugins?scope=GLOBAL&limit=50&pageToken=a%2Bb%2F%3D');
  assert.equal(P.detailPath('plugin_a'), '/backend-api/ps/plugins/plugin_a?useTemplatePresentation=true');
});

test('the page fetches only directory paths (pageGet allow-list)', () => {
  const m = page.match(/if \(!(\/\^\\\/backend-api.*?\$\/)\.test\(path\)\)/);
  assert.ok(m, 'allow-list regex found');
  const re = eval(m[1]);
  assert.ok(re.test(P.listPath('sales', 'a+b/=')));
  assert.ok(re.test(P.detailPath('plugin_asdk_app_6a78')));
  assert.ok(!re.test('/backend-api/conversations'));
  assert.ok(!re.test('https://evil.example/backend-api/ps/x'));
});

test('a large page splits into parts under the limit, the same way every time', () => {
  const items = Array.from({ length: 10 }, (_, k) => ({ id: 'plugin_' + k, pad: 'x'.repeat(k === 3 ? 500 : 90) }));
  const parts = P.splitParts(items, 300);
  assert.deepEqual(parts[0][0], 0); assert.equal(parts.at(-1)[1], 10);
  for (let k = 1; k < parts.length; k++) assert.equal(parts[k][0], parts[k - 1][1]);
  assert.ok(parts.some(([a, b]) => b - a === 1 && a === 3), 'a single item larger than the limit gets a part of its own');
  assert.deepEqual(P.splitParts(items, 300), parts);
  assert.deepEqual(P.splitParts([], 300), [[0, 0]]);
});
