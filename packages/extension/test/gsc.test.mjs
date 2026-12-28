// Google Search Console: how each report is asked for and how Search Console's answers become rows (src/native/gsc/parse.ts).
// The answer shapes are the ones Builders HQ's GSC Capture extension mapped from the real pages (2026-12-16/17).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const P = await import('../.test-build/gscparse.js');
const pack = JSON.parse(fs.readFileSync(path.join(here, '../../../packs/gsc/pack.json'), 'utf8'));
const native = fs.readFileSync(path.join(here, '../src/native/index.ts'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(here, '../manifest.json'), 'utf8'));
const SITE = 'sc-domain:example.com';

test('gsc pack: opt-in, one domain the extension may reach, native steps that exist, three write tools', () => {
  assert.equal(pack.optIn, true);
  assert.deepEqual(pack.domains, ['search.google.com']);
  assert.ok(manifest.host_permissions.includes('https://search.google.com/*'));
  assert.deepEqual(pack.tools.map((t) => t.id), ['gsc_sites', 'gsc_links', 'gsc_link_details', 'gsc_indexing', 'gsc_indexing_pages', 'gsc_validate_fix', 'gsc_request_indexing', 'gsc_performance', 'gsc_sitemaps']);
  for (const t of pack.tools) {
    assert.equal(t.steps.length, 1); assert.equal(t.steps[0].op, 'native');
    assert.ok(native.includes('"' + t.steps[0].fn + '"'), t.steps[0].fn + ' is not in the extension');
    assert.equal(t.kind, ['gsc_validate_fix', 'gsc_request_indexing', 'gsc_sitemaps'].includes(t.id) ? 'write' : 'read', t.id);
    assert.ok(!t.follow, 'every call is short: nothing to deliver later');
    assert.ok(!('reason' in t.input.properties), t.id + ': "reason" is the activity log\'s word, the server takes it off');
  }
  assert.equal(pack.tools.find((t) => t.id === 'gsc_link_details').input.properties.items.maxItems, 30);
});

test('gsc: a property is a domain property or a URL-prefix one', () => {
  for (const ok of ['sc-domain:example.com', 'https://example.com/', 'http://example.com/blog/']) assert.ok(P.PROPERTY.test(ok), ok);
  for (const bad of ['example.com', 'sc-domain:', 'sc-domain:exa mple.com', '']) assert.ok(!P.PROPERTY.test(bad), bad);
  for (const ok of ['all_known', 'all_submitted', 'unsubmitted', 'sitemap:https://example.com/sitemap.xml']) assert.ok(P.PAGE_SET.test(ok), ok);
  assert.ok(!P.PAGE_SET.test('sitemap:nope') && !P.PAGE_SET.test('everything'));
});

test('gsc links: the request of each table, with the internal, page and site filters', () => {
  assert.deepEqual(P.linksRequest(SITE, 'external.top_linked_pages'), [SITE, 40, [[13, 'false']]]);
  assert.deepEqual(P.linksRequest(SITE, 'internal.top_linked_pages'), [SITE, 40, [[13, 'true']]]);
  assert.deepEqual(P.linksRequest(SITE, 'external.top_linking_text'), [SITE, 39]);
  assert.deepEqual(P.linksRequest(SITE, 'external.target_linking_sites', { page: 'https://example.com/a' }), [SITE, 43, [[13, 'false'], [14, 'https://example.com/a'], [15, '']]]);
  assert.deepEqual(P.linksRequest(SITE, 'external.linking_pages', { page: 'https://example.com/a', site: 'other.org' }), [SITE, 38, [[13, 'false'], [14, 'https://example.com/a'], [15, 'other.org']]]);
  assert.deepEqual(P.totalsRequest(SITE), [SITE, 31]);
  assert.throws(() => P.linksRequest(SITE, 'nope'), /unknown report/);
  assert.deepEqual(P.DRILLDOWNS, ['external.target_linking_sites', 'external.site_target_pages', 'external.linking_pages', 'internal.linking_pages']);
});

test('gsc links: rows from an answer (text cells, number cells, unnamed extras dropped when empty)', () => {
  const answer = [['echo'], [[[[['https://www.example.com/a'], [null, 12], [null, 3]]], [[['https://example.com/b'], [null, 1], [null, 1]]]]]];
  assert.deepEqual(P.linkRows('external.top_linked_pages', answer), [
    { position: 1, page: 'https://www.example.com/a', links: 12, linking_sites: 3, page_host: 'example.com' },
    { position: 2, page: 'https://example.com/b', links: 1, linking_sites: 1, page_host: 'example.com' },
  ]);
  const pages = [['echo'], [[[[['https://blog.other.org/post'], [''], [null, 0]]], [[['https://other.org/x'], ['https://example.com/a?utm=1'], [null, 0]]]]]];
  assert.deepEqual(P.linkRows('external.linking_pages', pages), [
    { position: 1, linking_page: 'https://blog.other.org/post', linking_site: 'blog.other.org' },
    { position: 2, linking_page: 'https://other.org/x', target_url: 'https://example.com/a?utm=1', linking_site: 'other.org' },
  ]);
  assert.deepEqual(P.linkRows('external.top_linking_sites', null), []);
  assert.deepEqual(P.linkTotals([['echo'], [[[1765843200000, [321, 45]]]]]), { internal_links: 321, external_links: 45 });
  assert.equal(P.linkTotals([['echo'], []]), null);
});

test('gsc sites: the list and the access codes (5 owner, 1 full, 6 restricted)', () => {
  assert.deepEqual(P.siteList([[['sc-domain:example.com', 5, 1], ['https://example.org/', 5, 2], [null]]]), ['sc-domain:example.com', 'https://example.org/']);
  assert.deepEqual(P.accessOf([5, false, [[5, true], [1, true]], null, SITE, false]), { access: 'owner', access_code: 5, rights: [5, 1] });
  assert.equal(P.accessOf([1, false, []]).access, 'full');
  assert.equal(P.accessOf([6, false, []]).access, 'restricted');
  assert.equal(P.accessOf([9, false, []]).access, 'code 9');
  assert.equal(P.accessOf(null).access, 'unknown');
});

test('gsc indexing: page sets, the chart ("NaN" days are null), sitemaps', () => {
  const f12 = (n) => [12, null, null, null, null, null, null, null, null, null, null, n];
  assert.deepEqual(P.pageSetFilter('all_known'), [f12(3), [9, '']]);
  assert.deepEqual(P.pageSetFilter('all_submitted'), [f12(2), [9, '']]);
  assert.deepEqual(P.pageSetFilter('unsubmitted'), [f12(4), [9, '']]);
  assert.deepEqual(P.pageSetFilter('sitemap:https://example.com/sitemap.xml'), [f12(1), [9, 'https://example.com/sitemap.xml']]);
  const F = P.pageSetFilter('all_known');
  assert.deepEqual(P.indexingRequests.totals(SITE, F), ['OLiH4d', [SITE, 30, F]]);
  assert.deepEqual(P.indexingRequests.urls(SITE, F, 'k1'), ['nDAfwb', [SITE, 33, [[4, 'k1'], ...F], null, null, null, '', [null, null, [13, 'k1']]]]);
  assert.deepEqual(P.indexingRequests.urls(SITE, F, ''), ['nDAfwb', [SITE, 33, [[4], ...F], null, null, null, '', [null, null, [13, 'valid']]]]);
  assert.deepEqual(P.indexingRequests.reasonChart(SITE, F, '', 'x')[1][2].slice(0, 2), [[4], [10, 'OK']]);
  assert.deepEqual(P.indexingRequests.validate(SITE, 'k1', 77), ['RYZlBc', [SITE, 13, 'k1', 3, null, 77]]);
  assert.deepEqual(P.indexingChart([['echo'], [[[1765756800000, [10, 90, 5]], [1765843200000, ['NaN', 91, null]]]]]), [
    { date: '2025-12-15', not_indexed: 10, indexed: 90, impressions: 5 }, { date: '2025-12-16', not_indexed: null, indexed: 91, impressions: null }]);
  assert.deepEqual(P.pagesChart([['echo'], [[[1765843200000, [7]], [1765929600000, ['NaN']]]]]), [{ date: '2025-12-16', pages: 7 }, { date: '2025-12-17', pages: null }]);
  assert.deepEqual(P.sitemapsOf([[['https://example.com/sitemap.xml', 1], [['https://example.com/news.xml'], 'x', 'https://example.com/sitemap.xml']]]), ['https://example.com/sitemap.xml', 'https://example.com/news.xml']);
});

// a "Why pages aren't indexed" row as Search Console sends it: severity [0][0], key [1][0], the code inside
// [null, severity, CODE], pages [6][1], trend [5][7][1][i][1], validation state [4][6], history [4][9][0][9][0]
const row = (code, key, pages, state, history = []) => [[[2], [key], null, [[null, 2, code]], [null, null, null, null, null, null, state, null, null, [[null, null, null, null, null, null, null, null, null, [history]]]], [null, null, null, null, null, null, null, [null, [[0, 3], [1, 4], [2, pages]]]], [null, pages]]];

test('gsc indexing: a reason row gives its code, words, source, pages, trend and validation history', () => {
  const r = P.reasonOf(row('CRAWLED', 'k1', 83, 2, [[[1765929600], 3, 'id', 3, null, 80], [[1765000000], 1]]), 'not_indexed');
  assert.deepEqual({ ...r, validation: { ...r.validation, history: r.validation.history.length } }, {
    table: 'not_indexed', reason_key: 'k1', reason_code: 'CRAWLED', reason: 'Crawled - currently not indexed', source: 'Google systems', severity: 2, pages: 83, trend: [3, 4, 83],
    validation: { state: 'started', state_code: 2, started_at: '2025-12-17T00:00:00.000Z', ended_at: null, pages_at_start: 80, history: 2 },
  });
  assert.equal(r.validation.history[1].event, 'first detected');
  const failed = P.reasonOf(row('NOT_FOUND', 'k2', 5, 4, [[[1766000000], 3, null, 6], [[1765929600], 3, 'id', 3, null, 9]]), 'not_indexed');
  assert.deepEqual([failed.validation.state, failed.validation.pages_at_start, failed.validation.ended_at], ['failed', 9, new Date(1766000000 * 1000).toISOString()]);
  const unknown = P.reasonOf(row('SOMETHING_NEW', 'k3', 1, 3), 'improve_appearance');
  assert.deepEqual([unknown.reason, unknown.source, unknown.validation.state], ['SOMETHING_NEW', null, 'not started']);
});

test('gsc indexing: a reason is found by key, code or words; pages and validation lists are read', () => {
  const reasons = P.reasonRows([['echo'], [[row('CRAWLED', 'k1', 83, 2), row('NOT_FOUND', 'k2', 5, 3)]]], 'not_indexed');
  assert.equal(P.findReason(reasons, 'k2').reason_code, 'NOT_FOUND');
  assert.equal(P.findReason(reasons, 'crawled').reason_key, 'k1');
  assert.equal(P.findReason(reasons, 'Not found (404)').reason_key, 'k2');
  assert.equal(P.findReason(reasons, 'not found').reason_key, 'k2');
  assert.equal(P.findReason(reasons, 'redirect'), undefined);
  assert.equal(P.findReason(reasons, 'a'), undefined, 'a short word must not match by accident');
  assert.deepEqual(P.urlsOf([['echo'], [[[[['https://example.com/a'], [null, 1765929600]]], [[['https://example.com/b'], [null, 0]]], [[[null], [null, 5]]]]]]), [
    { url: 'https://example.com/a', last_crawled: '2025-12-17T00:00:00.000Z' }, { url: 'https://example.com/b', last_crawled: null }]);
  const v = [null, null, 77, [[null, null, 3, null, null, null, null, null, 80]], [[4, null, 2, [['https://example.com/a', 1765929600], ['https://example.com/b', 0]]], [3, null, 5, [['https://example.com/c', 1765929600]]], [8, null, 0, []]]];
  const g = P.validationGroups(v);
  assert.deepEqual(g.map((x) => [x.state, x.count, x.url_count, x.capped]), [['pending', 2, 2, false], ['failed', 5, 1, true], ['code 8', 0, 0, false]]);
  assert.equal(g[0].urls[1].last_crawled, null);
  assert.deepEqual(P.validationState(v), { version: 77, state_code: 3, pages: 80, groups: [['pending', 2], ['failed', 5], ['code 8', 0]] });
  assert.deepEqual(P.validationState(null), { version: null, state_code: null, pages: null, groups: [] });
});

test('gsc request indexing: a URL must be a page of the property', () => {
  for (const [prop, url] of [['sc-domain:example.com', 'https://example.com/a'], ['sc-domain:example.com', 'http://shop.example.com/'], ['https://example.com/blog/', 'https://example.com/blog/post'], ['https://example.com/', 'https://example.com']])
    assert.ok(P.urlInProperty(prop, url), prop + ' ' + url);
  for (const [prop, url] of [['sc-domain:example.com', 'https://notexample.com/'], ['sc-domain:example.com', 'ftp://example.com/'], ['https://example.com/blog/', 'https://example.com/shop'], ['https://example.com/', 'http://example.com/'], ['sc-domain:example.com', 'nope']])
    assert.ok(!P.urlInProperty(prop, url), prop + ' ' + url);
  const t = pack.tools.find((x) => x.id === 'gsc_request_indexing');
  assert.deepEqual(t.input.required, ['property', 'url']);
  assert.equal(t.input.properties.start.type, 'boolean');
});

// Performance and Sitemaps, mapped 2026-12-27 from the recorder's trace; answer shapes as Search Console sent them then.
test('gsc performance: requests as the page makes them; rows by dimension; the chart', () => {
  assert.deepEqual(P.perfRequests.table('sc-domain:example.com', 'query', 7, 'web'), ['nDAfwb', ['sc-domain:example.com', 32, null, null, null, [[2], null, [[null, null, 7]], [[6, ['WEB']]], null, null, null, null, null, null, 1, null, null, 2, null, 1]]]);
  assert.deepEqual(P.perfRequests.chart('sc-domain:example.com', 28, 'image')[1].slice(0, 2), ['sc-domain:example.com', 27]);
  const m = (v, id) => { const a = Array(9).fill(null); a[1] = v; a[8] = id; return a; };
  const ctr = (v) => { const a = Array(45).fill(null); a[8] = 7; a[44] = v; return a; };
  const pos = (v) => { const a = Array(44).fill(null); a[8] = 8; a[43] = v; return a; };
  const cell = (k) => { const a = Array(18).fill(null); a[16] = true; a[17] = k; return a; };
  const q = [null, [[[[['blue mug', null], m(3, 5), m(40, 6), ctr(0.075), pos(4.2)]], [[cell({ 519508101: ['usa'] }), m(1, 5), m(2, 6), ctr(0.5), pos(1)]]]]];
  assert.deepEqual(P.perfRows('query', q)[0], { key: 'blue mug', clicks: 3, impressions: 40, ctr: 0.075, position: 4.2 });
  assert.equal(P.perfRows('country', q)[1].key, 'usa');
  assert.equal(P.perfRows('device', [null, [[[[cell({ 1: [null, 2] }), m(5, 5)]]]]])[0].key, 'mobile');
  const d = Array(7).fill(null); d[6] = Date.UTC(2026, 11, 20);
  assert.equal(P.perfRows('date', [null, [[[[d, m(1, 5)]]]]])[0].key, '2026-12-20');
  assert.deepEqual(P.perfChart([null, [[[Date.UTC(2026, 11, 20), [2, 30, 'NaN', 'NaN']]]]]), [{ date: '2026-12-20', clicks: 2, impressions: 30, ctr: null, position: null }]);
});
test('gsc sitemaps: list and submit requests; rows', () => {
  assert.deepEqual(P.sitemapRequests.list('sc-domain:example.com'), ['vyvePb', ['sc-domain:example.com', 'sc-domain:example.com']]);
  assert.deepEqual(P.sitemapRequests.submit('sc-domain:example.com', 'https://example.com/sitemap.xml'), ['CyYwI', ['sc-domain:example.com', 'https://example.com/sitemap.xml']]);
  const rows = P.sitemapRows([[['https://example.com/sitemap.xml', 1, Date.UTC(2026, 11, 21), Date.UTC(2026, 11, 27), [[1, 9]], 0, 0, null, 1, true, null, false, false]], 'sc-domain:example.com']);
  assert.deepEqual(rows[0], { url: 'https://example.com/sitemap.xml', submitted: '2026-12-21T00:00:00.000Z', last_read: '2026-12-27T00:00:00.000Z', discovered_pages: 9, errors: 0, warnings: 0, status: 'success' });
});
