// The recorder's sanitizer (src/recsan.ts): structure kept, values never.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Tokens, netEvent, element, address, skeleton } from '../.test-build/recsan.js';

const PROP = 'sc-domain:example-shop.com';
const PAGE = 'https://example-shop.com/products/blue-mug?ref=home';

test('a typed value and the same value in a request share one token; the value itself is nowhere', () => {
  const t = new Tokens();
  const typed = t.typed(PAGE);
  const freq = JSON.stringify([[['VtCJsb', JSON.stringify([PAGE, PROP, null, 'generic', 3]), null, 'generic']]]);
  const body = new URLSearchParams({ 'f.req': freq, at: 'XSRF-SECRET-VALUE' }).toString();
  const answer = ")]}'\n\n123\n" + JSON.stringify([['wrb.fr', 'VtCJsb', JSON.stringify([[PAGE, 'CRAWLED', 1735689600, 42, 'Alex Example', 'alex@example.com']]), null, null, null, 'generic']]);
  const ev = netEvent({ url: 'https://search.google.com/_/SearchConsoleAggReportUi/data/batchexecute?rpcids=VtCJsb&source-path=%2Fsearch-console%2Finspect&f.sid=-123456&bl=boq_x&hl=en&_reqid=5', method: 'POST', reqType: 'application/x-www-form-urlencoded;charset=UTF-8', body, status: 200, resType: 'application/json', resText: answer, via: 'xhr' }, t);
  const s = JSON.stringify(ev);
  for (const secret of [PAGE, 'example-shop.com', 'XSRF-SECRET-VALUE', 'Alex Example', 'alex@example.com', '-123456', 'boq_x']) assert.ok(!s.includes(secret), 'leaked ' + secret + ' in ' + s);
  assert.equal(ev.calls[0].rpc, 'VtCJsb');
  assert.deepEqual(ev.rpcs, ['VtCJsb']);
  assert.equal(ev.calls[0].payload[0], typed, 'the typed URL is the payload\'s first field');
  assert.match(ev.calls[0].payload[1], /^sc-domain:<DOMAIN#\d+>$/);
  assert.equal(ev.calls[0].payload[3], 'generic');
  assert.equal(ev.answers[0].answer[0][0], typed);
  assert.equal(ev.answers[0].answer[0][1], 'CRAWLED', 'codes are vocabulary, kept');
  assert.equal(ev.answers[0].answer[0][3], 42);
  // header names are kept (never values, never cookie/authorization); )]}', JSON is read whatever its content type
  const ga = netEvent({ url: 'https://analytics.google.com/analytics/app/data/v2/venus?accessmode=read', method: 'POST', headers: ['Content-Type', 'X-Framework-Xsrf-Token', 'Cookie'], reqType: 'application/json', body: '{"entity":{"propertyId":"530563125"}}', status: 400, resType: 'text/plain', resText: ")]}',\n" + JSON.stringify({ er: { errorCode: 3 } }), via: 'fetch' }, new Tokens());
  assert.deepEqual(ga.headers, ['x-framework-xsrf-token']);
  assert.deepEqual(ga.answer, { er: { errorCode: 3 } });
  // an answer's lowercase words are the site's data (a one-word query, a country): tokens, never kept
  const t2 = new Tokens();
  const a2 = netEvent({ url: 'https://search.google.com/_/x/data/batchexecute?rpcids=nDAfwb', method: 'POST', body: '', status: 200, resText: ")]}'\n" + JSON.stringify([['wrb.fr', 'nDAfwb', JSON.stringify([['hello', 'usa', 'CRAWLED', 3]])]]), via: 'fetch' }, t2);
  assert.deepEqual(a2.answers[0].answer[0].slice(2), ['CRAWLED', 3]);
  assert.match(a2.answers[0].answer[0][0], /^<TEXT#\d+>$/);
  assert.match(a2.answers[0].answer[0][1], /^<TEXT#\d+>$/);
  const vals = JSON.stringify(t.table());
  assert.ok(!vals.includes('example'), 'the value table holds tokens and kinds only');
});

test('addresses keep their route; ids and query values become tokens; session values are dropped', () => {
  const t = new Tokens();
  const a = address('https://search.google.com/search-console/index?resource_id=sc-domain%3Aexample.com&authuser=1&hl=en', t);
  assert.match(a, /^https:\/\/search\.google\.com\/search-console\/index\?resource_id=sc-domain:<DOMAIN#1>&hl=en$/);
  assert.equal(address('https://search.google.com/_/SearchConsoleAggReportUi/data/batchexecute?rpcids=gydQ5d,mKtLlc&source-path=%2Fsearch-console%2Finspect&bl=x', t), 'https://search.google.com/_/SearchConsoleAggReportUi/data/batchexecute?rpcids=gydQ5d,mKtLlc&source-path=/search-console/inspect');
  // an SPA's hash route keeps its ids as tokens; a composite id shares the numbers' tokens
  const ga = address('https://analytics.google.com/analytics/web/#/a309440439p530563125/reports/explorer?params=x', t);
  assert.match(ga, /#\/a<NUM#\d+>p<NUM#\d+>\/reports\/explorer$/);
  assert.equal(t.str('530563125'), ga.match(/p(<NUM#\d+>)/)[1], 'the property id alone is the same token');
  assert.match(t.str('abc12345678'), /^<TEXT#\d+>$/, 'a lowercase word with a long number is an id, not vocabulary');
  const b = address('https://www.etsy.com/your/shops/me/listing-editor/edit/4643881802', t);
  assert.match(b, /\/edit\/<NUM#\d+>$/);
});

test('UI labels are kept, links and addresses inside them are not; secrets never', () => {
  const t = new Tokens();
  const el = element({ tag: 'div', role: 'button', text: 'Request indexing', selector: 'div[aria-label="Request indexing"]' }, t);
  assert.equal(el.text, 'Request indexing');
  assert.equal(t.ui('URL is on Google https://example.com/a'), 'URL is on Google <URL#1>');
  assert.equal(t.typed('hunter2', true), '<SECRET>');
  assert.deepEqual(skeleton([[1], [2], [3], [4], [5]], t, 3), [[1], [2], [3], '<+2 more>'], 'rows are cut');
  assert.deepEqual(skeleton([1, 2, 3, 4, 5, 6], t, 3), [1, 2, 3, 4, 5, 6], 'a tuple keeps its positions');
});

// The recording of 2026-12-27 (packs/gsc/recorded): a person's tour of Search Console, recorded in the page and tokenized.
// Every request the hand-written GSC pack makes (parse.ts, mapped in 2026-12 by reading DevTools) must be in it with the
// same shape: the recorder extracts the actions the pack is built on, without anyone reading DevTools.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
// the recording and the analyzer stay in the private repo: the public copy of the extension skips these two tests
const recPath = fileURLToPath(new URL('../../../packs/gsc/recorded/2026-12-27-tour.trace.json', import.meta.url));
const havePrivate = fs.existsSync(recPath) && fs.existsSync(fileURLToPath(new URL('../../../scripts/trace-actions.mjs', import.meta.url)));
const recorded = havePrivate ? JSON.parse(fs.readFileSync(recPath, 'utf8')) : { events: [] };
const G = await import('../.test-build/gscparse.js');
const V = /<(URL|DOMAIN|EMAIL|DATE|NUM|TEXT)#\d+>|sc-domain:[^"]*|CA[A-Z0-9]{6}|https:\/\/example\.com[^"]*|example\.org|\bv1\b/g; // tokens and the test's own example values
const shapeOf = (p) => JSON.stringify(p).replace(V, '<v>');
const seen = new Set(recorded.events.filter((e) => e.t === 'net').flatMap((e) => (e.calls || []).map((c) => c.rpc + ' ' + shapeOf(c.payload))));

test('the recorded tour holds every request the GSC pack makes, in the same shape', { skip: !havePrivate }, () => {
  const P = 'sc-domain:example.com', F = G.pageSetFilter('all_known'), S = G.pageSetFilter('sitemap:https://example.com/sitemap.xml'), R = G.indexingRequests;
  const want = [
    ['BWF8he', []],
    ['OLiH4d', G.totalsRequest(P)],
    ...['external.top_linked_pages', 'external.top_linking_text', 'internal.top_linked_pages', 'external.top_linking_sites'].map((k) => ['nDAfwb', G.linksRequest(P, k)]),
    ['nDAfwb', G.linksRequest(P, 'internal.linking_pages', { page: 'https://example.com/a' })],
    ['nDAfwb', G.linksRequest(P, 'external.site_target_pages', { site: 'example.org' })],
    ['nDAfwb', G.linksRequest(P, 'external.linking_pages', { page: 'https://example.com/', site: 'example.org' })],
    R.sitemaps(P), R.totals(P, S), R.appearanceChart(P, F), R.reasons(P, F, false), R.reasons(P, F, true), R.reasons(P, S, false),
    R.urls(P, F, ''), R.urls(P, F, 'CAMYDSAC'), R.reasonChart(P, F, '', 'OK'), R.reasonChart(P, F, 'CAMYDSAC', 'INFORMATIONAL'),
    R.validation(P, 'CAMYDSAC'), R.validate(P, 'CAMYDSAC', 'v1'),
  ];
  const missing = want.map(([rpc, req]) => rpc + ' ' + shapeOf(req)).filter((k) => !seen.has(k));
  assert.deepEqual(missing, [], 'requests of the pack not found in the recording');
});

test('the recorded tour shows its three writes, and where their values came from', { skip: !havePrivate }, async () => {
  const { execFileSync } = await import('node:child_process');
  const out = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('../../../scripts/trace-actions.mjs', import.meta.url)), fileURLToPath(new URL('../../../packs/gsc/recorded/2026-12-27-tour.trace.json', import.meta.url)), '--json', '-'], { encoding: 'utf8' }).replace(/^[^{]*/, ''));
  assert.deepEqual(out.writes.sort(), ['CyYwI', 'Fj3Owf', 'RYZlBc']);
  const from = (rpc) => Object.fromEntries(out.rpcs.find((r) => r.rpc === rpc).inputs.map((x) => [x.path, x.from]));
  assert.equal(from('CyYwI')['[1]'], 'typed', 'the sitemap address is what the person typed');
  assert.equal(from('RVtklb')['[0]'], 'typed', 'URL inspection takes the typed URL');
  assert.match(from('RYZlBc')['[5]'], /answer of R9twCc at \[2\]/, "Validate fix sends the version R9twCc's answer gave");
  assert.match(from('Fj3Owf')['[1]'], /never seen/, 'Request indexing carries a value the page made itself (reCAPTCHA): it cannot be replayed');
});

// 0.8: the layout the admin wall draws; a table row's words are data (a buyer's name), not UI
test('layout boxes keep their place and UI labels; rows, row cells and a clicked row become tokens', async () => {
  const { traceEvent } = await import('../.test-build/recsan.js');
  const t = new Tokens();
  const page = traceEvent({ t: 'page', url: 'https://www.etsy.com/your/orders', title: 'Orders', headings: ['Orders'], layout: { vw: 1280, vh: 800, boxes: [
    { k: 'h', x: 10.4, y: 20, w: 300, h: 40, l: 'Orders' },
    { k: 'btn', x: 900, y: 20, w: 120, h: 36, l: 'Mark as shipped' },
    { k: 'row', x: 0, y: 100, w: 1280, h: 48, l: 'Jane Buyer' },
    { k: 'evil', x: 0, y: 0, w: 1, h: 1, l: 'x' },
  ] } }, t, ['www.etsy.com']);
  assert.deepEqual(page.layout.boxes.map((b) => b.k), ['h', 'btn', 'row'], 'unknown kinds are dropped');
  assert.equal(page.layout.boxes[0].x, 10);
  assert.equal(page.layout.boxes[1].l, 'Mark as shipped');
  assert.match(page.layout.boxes[2].l, /^<TEXT#\d+>$/);
  const click = traceEvent({ t: 'click', el: { tag: 'tr', text: 'Jane Buyer' }, ctx: { row: { index: 0, of: 3, cells: ['Jane Buyer', 'PAID', '42'] }, columns: ['Buyer', 'Status', 'Total'] }, at: { x: 50.7, y: 120 }, rect: { x: 0, y: 100, w: 1280, h: 48 }, vw: 1280, vh: 800 }, t, ['www.etsy.com']);
  assert.match(click.el.text, /^<TEXT#\d+>$/);
  assert.equal(click.el.text, page.layout.boxes[2].l, 'the same name is the same token');
  assert.deepEqual(click.ctx.row.cells.slice(1), ['PAID', '42']);
  assert.deepEqual(click.ctx.columns, ['Buyer', 'Status', 'Total']);
  assert.deepEqual(click.at, { x: 51, y: 120 });
  assert.ok(!JSON.stringify([page, click]).includes('Jane'), 'no name survives');
});

// The detection algorithm, chosen on a recorded session with an answer key (docs/recorded/compare/README.md): actions
// are user events the page answered; a request belongs to the action before it STARTED; a field's click, typing and
// Enter are one action; a control named by an icon is named by the page it opened.
const cmpPath = fileURLToPath(new URL('../../../docs/recorded/compare/2026-12-28-gsc-session.trace.json', import.meta.url));
test('the analyzer on the scored session: every real action, no noise, every request on its action', { skip: !fs.existsSync(cmpPath) }, async () => {
  const { analyze } = await import('../../../internal/web/static/trace-analyze.mjs');
  const trace = JSON.parse(fs.readFileSync(cmpPath, 'utf8'));
  const r = analyze(trace);
  assert.equal(r.summary.method, 'ui effect + start time');
  const acts = r.actions.filter((a) => a.i >= 0);
  assert.deepEqual(acts.map((a) => a.i), [1, 7, 12, 18, 23, 30, 31, 37, 41, 54, 57]);
  assert.deepEqual(r.ignored.map((x) => x.i), [16, 50, 51, 52, 53, 59], 'clicks the page did not answer');
  const owner = (net) => acts.find((a) => a.requests.some((q) => q.i === net)).i;
  assert.equal(owner(60), 57, 'the 28-day data started after "28 days" and arrived after the next click: it is still the 28-day click\'s');
  assert.equal(owner(34), 31, 'the sitemap write is on SUBMIT');
  assert.deepEqual(r.summary.writes, ['CyYwI']);
  assert.match(acts.find((a) => a.i === 41).what, /^typed <URL#\d+> into ".*", Enter$/);
  assert.match(acts.find((a) => a.i === 54).what, /^open "search analytics"$/, 'a late tab title does not name the page');
});
