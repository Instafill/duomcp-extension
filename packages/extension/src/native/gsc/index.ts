// Google Search Console: the reports Google's public API does not have (Links, Page indexing with every reason's
// pages, Validate fix), read through the requests Search Console's own pages make, signed in as the user.
//  - Nothing is clicked and no report page is loaded: the Duo MCP tab stays on Search Console and each tool makes the
//    page's own data requests (page.ts), one at a time, 0.7 to 1 s apart, as a person paging through reports would.
//  - Every tool is a bounded read: a few requests for a report, at most 30 for a batch of drilldowns. A caller that wants
//    a whole site's links calls again with the next batch; no call holds the browser for minutes.
//  - A request Search Console answers with an HTTP error (a 429, or a signed-out page) stops the call at once.
//  - The exception is gsc_request_indexing: "Request indexing" is pressed on the URL Inspection page itself (requestIndexing
//    below), because its last request carries a reCAPTCHA token that only Google's own page makes.
// Ported from Builders HQ's GSC Capture extension (2026-12-16/17), which mapped the request codes (parse.ts).
import type { NativeCall } from "../index";
import * as Tab from "../../tab";
import * as Pacer from "../../pacer";
import { ToolError, signInText } from "../../errors";
import { pageRpc, pageAccount, pageInspect } from "./page";
import * as P from "./parse";

const HOME = "https://search.google.com/search-console";
const ON_SITE = /^https:\/\/search\.google\.com\/search-console/;
export const MAX_DRILLDOWNS = 30;
export const MAX_REASONS = 10;
export const MAX_SITES = 100;
/** Tests shorten the pause between two requests. testWaitMs: how long one call waits for Google's live test before it
 * answers "still testing" (the browser runs one call at a time, so no call holds it for minutes). */
export const timing = { gapMs: 700, jitterMs: 350, accessGapMs: 300, testWaitMs: 90000 };

type Out = { text: string; data: unknown };
type Input = Record<string, any>;
const inputOf = (c: NativeCall): Input => ((c.args && (c.args as any).input) || {}) as Input;
const n = (v: unknown) => (typeof v === "number" ? v.toLocaleString("en-US") : "?");

function propertyOf(i: Input): string {
  const p = String(i.property || "").trim();
  if (!P.PROPERTY.test(p)) throw new ToolError('property must be a Search Console property: "sc-domain:example.com" or a URL-prefix property such as "https://example.com/" (gsc_sites lists yours)');
  return p;
}

/** The Duo MCP tab, on Search Console (loaded only when it is not there already, or asleep). */
async function onSite(c: NativeCall): Promise<void> {
  const url = await Tab.currentUrl(c.tabId);
  if (!ON_SITE.test(url) || !(await Tab.awake(c.tabId))) {
    const { paceNav } = await import("../../interp");
    await paceNav(c.pack, c.progress);
    await Pacer.refresh(c.pack);
    c.progress("opening Search Console");
    await Tab.load(c.tabId, HOME);
    await Tab.sleep(1500);
  }
  const landed = await Tab.currentUrl(c.tabId);
  // signed out: Google sends the tab to its sign-in page, or to the public "about" page
  if (!ON_SITE.test(landed) || /\/search-console\/about/.test(landed)) throw new ToolError(signInText(c.pack));
}

/** One request after another, paced; `ask` throws on a signed-out page or an HTTP error, and returns null (with the
 * reason kept in `errors`) when Search Console refuses one request, so one bad table does not lose the rest. */
function session(c: NativeCall, gapMs = timing.gapMs) {
  const s = { calls: 0, errors: [] as string[] };
  async function ask(rpc: string, req: unknown, what: string): Promise<any> {
    if (s.calls) await Tab.sleep(gapMs + Math.random() * (gapMs === timing.gapMs ? timing.jitterMs : 0));
    s.calls++;
    const r = await Tab.inPage(c.tabId, pageRpc, [rpc, req], 30000);
    if (r.signedOut) throw new ToolError(signInText(c.pack));
    if (r.http) throw new ToolError(r.http === 429 ? "Search Console answered 429 (too many requests): stopped. Try again later." : "Search Console answered HTTP " + r.http + " (signed out, or no access to this property): stopped after " + s.calls + " request(s).");
    // Search Console's own words for a property this account cannot open: an error, not a report full of blanks
    if (r.error && /PropertyNotVerified|PermissionDenied/i.test(r.error)) throw new ToolError("This Google account has no access to that Search Console property. gsc_sites lists the properties it can open, with their exact names.");
    if (r.error) { s.errors.push(what + ": " + r.error.slice(0, 160)); return null; }
    return r.answer;
  }
  return { s, ask };
}

/** The account's properties and its access to each. */
export async function sites(c: NativeCall): Promise<Out> {
  await onSite(c);
  const { s, ask } = session(c, timing.accessGapMs);
  const list = P.siteList(await ask("BWF8he", [], "the list of properties"));
  const account = await Tab.inPage(c.tabId, pageAccount, [], 10000).catch(() => null);
  const out: Record<string, unknown>[] = [];
  for (const property of list.slice(0, MAX_SITES)) {
    const a = await ask("mKtLlc", [property], property);
    out.push({ property, ...(a ? P.accessOf(a) : { access: "unknown", access_code: null, rights: [] }) });
    if (out.length % 20 === 0) c.progress(`read ${out.length} of ${list.length} properties`);
  }
  const lines = out.map((x) => `${x.property}  ${x.access}`);
  const more = list.length > MAX_SITES ? `\n${list.length - MAX_SITES} more properties were not read (at most ${MAX_SITES} a call).` : "";
  return { text: `${list.length} Search Console ${list.length === 1 ? "property" : "properties"}${account ? " for " + account : ""}.\n` + lines.join("\n") + more, data: { account, sites: out, total: list.length, errors: s.errors } };
}

/** The Links report's overview: both totals and the four tables, whole (the page itself shows the top 5 of each). */
export async function links(c: NativeCall): Promise<Out> {
  const i = inputOf(c);
  const property = propertyOf(i);
  await onSite(c);
  const { s, ask } = session(c);
  const totals = P.linkTotals(await ask("OLiH4d", P.totalsRequest(property), "totals"));
  const reports: Record<string, unknown> = {};
  for (const key of P.OVERVIEW) {
    const a = await ask("nDAfwb", P.linksRequest(property, key), key);
    const rows = a ? P.linkRows(key, a) : [];
    reports[key] = { rows, row_count: rows.length, status: a ? (rows.length ? "ok" : "empty") : "error" };
    c.progress(`${key}: ${rows.length} rows`);
  }
  const count = (k: string) => (reports[k] as any).row_count as number;
  const top = (k: string, f: (r: any) => string) => ((reports[k] as any).rows as any[]).slice(0, 5).map(f).join("\n");
  const text = `Links: ${n(totals?.external_links)} external, ${n(totals?.internal_links)} internal. ${count("external.top_linked_pages")} linked pages, ${count("external.top_linking_sites")} linking sites, ${count("external.top_linking_text")} link texts, ${count("internal.top_linked_pages")} internally linked pages.` +
    (count("external.top_linking_sites") ? "\nTop linking sites:\n" + top("external.top_linking_sites", (r) => `${r.site}  ${n(r.linking_pages)} pages`) : "") +
    (count("external.top_linked_pages") ? "\nTop linked pages:\n" + top("external.top_linked_pages", (r) => `${r.page}  ${n(r.links)} links from ${n(r.linking_sites)} ${r.linking_sites === 1 ? "site" : "sites"}`) : "") +
    (s.errors.length ? "\nNot read: " + s.errors.join("; ") : "") +
    "\nEvery row is in the data. gsc_link_details reads who links to one page, or what one site links to.";
  return { text, data: { property, totals, reports, calls: s.calls, errors: s.errors } };
}

/** Drilldowns of the Links report: up to MAX_DRILLDOWNS tables a call, each one request. */
export async function linkDetails(c: NativeCall): Promise<Out> {
  const i = inputOf(c);
  const property = propertyOf(i);
  const items: Input[] = Array.isArray(i.items) ? i.items : [];
  if (!items.length) throw new ToolError("items is empty: give at least one {report, page and/or site}");
  if (items.length > MAX_DRILLDOWNS) throw new ToolError(`at most ${MAX_DRILLDOWNS} items a call (given ${items.length}): send the rest in another call`);
  const asked = items.map((it, k) => {
    const report = String(it.report || "");
    const r = P.LINK_REPORTS[report];
    if (!r || !r.needs) throw new ToolError(`items[${k}].report must be one of ${P.DRILLDOWNS.join(", ")}`);
    const page = String(it.page || "").trim(), site = String(it.site || "").trim();
    for (const need of r.needs) if (!(need === "page" ? page : site)) throw new ToolError(`items[${k}]: ${report} needs ${r.needs.join(" and ")}`);
    return { report, page: r.needs.includes("page") ? page : "", site: r.needs.includes("site") ? site : "" };
  });
  await onSite(c);
  const { s, ask } = session(c);
  const out: Record<string, unknown>[] = [];
  for (const it of asked) {
    const a = await ask("nDAfwb", P.linksRequest(property, it.report, it), it.report);
    const rows = a ? P.linkRows(it.report, a) : [];
    out.push({ report: it.report, page: it.page || null, site: it.site || null, rows, row_count: rows.length, capped: it.report.endsWith("linking_pages") && rows.length >= P.LINKING_PAGES_CAP, status: a ? (rows.length ? "ok" : "empty") : "error" });
    if (out.length % 5 === 0) c.progress(`${out.length} of ${asked.length} tables`);
  }
  const lines = out.map((o: any) => `${o.report}${o.page ? " " + o.page : ""}${o.site ? " " + o.site : ""}: ${o.status === "error" ? "not read" : o.row_count + " rows" + (o.capped ? " (Search Console shows 200 at most)" : "")}`);
  return { text: `${out.length} link ${out.length === 1 ? "table" : "tables"} read.\n` + lines.join("\n") + (s.errors.length ? "\nNot read: " + s.errors.join("; ") : ""), data: { property, items: out, calls: s.calls, errors: s.errors } };
}

function pageSetOf(i: Input): string {
  const set = String(i.page_set || "all_known").trim();
  if (!P.PAGE_SET.test(set)) throw new ToolError('page_set is "all_known" (default), "all_submitted", "unsubmitted" or "sitemap:<the sitemap\'s URL>"');
  return set;
}
async function readReasons(ask: (rpc: string, req: unknown, what: string) => Promise<any>, property: string, F: unknown[]): Promise<P.Reason[]> {
  const a = P.indexingRequests.reasons(property, F, false), b = P.indexingRequests.reasons(property, F, true);
  return [...P.reasonRows(await ask(a[0], a[1], "why pages aren't indexed"), "not_indexed"), ...P.reasonRows(await ask(b[0], b[1], "improve page appearance"), "improve_appearance")];
}

/** The Page indexing report of one page set: totals, the 90-day chart, both reason tables, the sitemaps. */
export async function indexing(c: NativeCall): Promise<Out> {
  const i = inputOf(c);
  const property = propertyOf(i);
  const set = pageSetOf(i);
  await onSite(c);
  const { s, ask } = session(c);
  const R = P.indexingRequests;
  const F = P.pageSetFilter(set);
  const sm = R.sitemaps(property), t = R.totals(property, F), ac = R.appearanceChart(property, F);
  const sitemaps = P.sitemapsOf(await ask(sm[0], sm[1], "sitemaps"));
  const chart = P.indexingChart(await ask(t[0], t[1], "totals"));
  const appearance_chart = P.pagesChart(await ask(ac[0], ac[1], "appearance chart"));
  const reasons = await readReasons(ask, property, F);
  const last = chart[chart.length - 1];
  const age = last ? Math.round((Date.now() - Date.parse(last.date)) / 86400000) : null;
  const lines = reasons.filter((r) => r.pages).map((r) => `${r.reason || r.reason_code || r.reason_key}: ${n(r.pages)} pages (${r.source || "source unknown"}${r.validation.state && r.validation.state !== "n/a" ? ", validation " + r.validation.state : ""})`);
  const text = `Page indexing (${set}): ${n(last?.indexed)} indexed, ${n(last?.not_indexed)} not indexed. Search Console's last update: ${last ? last.date : "unknown"}${age != null && age > 2 ? ` (${age} days old: check a page with URL Inspection before acting on it)` : ""}.` +
    (lines.length ? "\n" + lines.join("\n") : "\nNo reasons listed.") +
    (sitemaps.length ? `\nSitemaps (each is a page set, "sitemap:<url>"): ${sitemaps.length}.` : "") +
    (s.errors.length ? "\nNot read: " + s.errors.join("; ") : "") +
    "\ngsc_indexing_pages lists the pages of a reason.";
  return { text, data: { property, page_set: set, last_update: last ? last.date : null, totals: { indexed: last?.indexed ?? null, not_indexed: last?.not_indexed ?? null }, chart, appearance_chart, reasons, sitemaps, calls: s.calls, errors: s.errors } };
}

/** The pages of up to MAX_REASONS reasons (or "indexed"): every URL with its last crawl, the reason's chart, and for a
 * reason under validation its per-page lists (pending, failed, passed). */
export async function indexingPages(c: NativeCall): Promise<Out> {
  const i = inputOf(c);
  const property = propertyOf(i);
  const set = pageSetOf(i);
  const want: string[] = (Array.isArray(i.reasons) ? i.reasons : []).map((x: unknown) => String(x || "").trim()).filter(Boolean);
  if (!want.length) throw new ToolError('reasons is empty: give reason codes or names from gsc_indexing (e.g. "CRAWLED", "Not found (404)"), or "indexed"');
  if (want.length > MAX_REASONS) throw new ToolError(`at most ${MAX_REASONS} reasons a call (given ${want.length})`);
  await onSite(c);
  const { s, ask } = session(c);
  const R = P.indexingRequests;
  const F = P.pageSetFilter(set);
  const known = want.some((w) => w.toLowerCase() !== "indexed") ? await readReasons(ask, property, F) : [];
  const out: Record<string, unknown>[] = [];
  for (const w of want) {
    const isIndexed = w.toLowerCase() === "indexed";
    const r = isIndexed ? null : P.findReason(known, w);
    if (!isIndexed && !r) { out.push({ asked: w, error: "no such reason in this report: " + (known.map((k) => k.reason_code || k.reason_key).join(", ") || "it lists none") }); continue; }
    const key = r ? r.reason_key : "";
    const u = R.urls(property, F, key), ch = R.reasonChart(property, F, key, r ? r.severity : "OK");
    const urls = P.urlsOf(await ask(u[0], u[1], "pages of " + w));
    const chart = P.pagesChart(await ask(ch[0], ch[1], "chart of " + w));
    const o: Record<string, unknown> = isIndexed
      ? { asked: w, table: "indexed", reason_key: "", reason_code: "INDEXED", reason: "Indexed", severity: "OK", urls, url_count: urls.length, capped: urls.length >= 1000, chart }
      : { asked: w, ...r, urls, url_count: urls.length, capped: urls.length >= 1000, chart };
    // a validation always covers All known pages, so only that page set has the per-page lists
    if (r && set === "all_known" && [2, 4, 5].includes(r.validation.state_code as number)) {
      const v = R.validation(property, key);
      const groups = P.validationGroups(await ask(v[0], v[1], "validation of " + w));
      o.validation = { ...r.validation, groups, counts: Object.fromEntries(groups.map((g) => [g.state, g.count])) };
    }
    out.push(o);
    c.progress(`${out.length} of ${want.length} reasons`);
  }
  const lines = out.map((o: any) => o.error ? `${o.asked}: ${o.error}` : `${o.reason || o.reason_code}: ${o.url_count} pages listed${o.capped ? " (Search Console lists 1,000 at most)" : ""}` + (o.url_count ? "\n" + (o.urls as any[]).slice(0, 5).map((x) => "  " + x.url).join("\n") + (o.url_count > 5 ? `\n  ... ${o.url_count - 5} more in the data` : "") : ""));
  return { text: `Page indexing (${set}), ${out.length} ${out.length === 1 ? "reason" : "reasons"}.\n` + lines.join("\n") + (s.errors.length ? "\nNot read: " + s.errors.join("; ") : ""), data: { property, page_set: set, reasons: out, calls: s.calls, errors: s.errors } };
}

/** "Validate fix" for one Page indexing reason. Without start: true it only reads where the validation stands. */
export async function validate(c: NativeCall): Promise<Out> {
  const i = inputOf(c);
  const property = propertyOf(i);
  // the input is `issue`, not `reason`: every Duo MCP call's `reason` is the caller's note for the activity log, and
  // the server takes it off before the call reaches the browser
  const want = String(i.issue || "").trim();
  if (!want) throw new ToolError('issue is empty: a reason code or name from gsc_indexing (e.g. "CRAWLED", "Not found (404)")');
  const start = i.start === true;
  await onSite(c);
  const { s, ask } = session(c);
  const R = P.indexingRequests;
  const r = P.findReason(await readReasons(ask, property, P.pageSetFilter("all_known")), want);
  if (!r) throw new ToolError(`"${want}" is not a reason in this property's Page indexing report (gsc_indexing lists them)`);
  const name = r.reason || r.reason_code || r.reason_key;
  const v = R.validation(property, r.reason_key);
  const read = async () => P.validationState(await ask(v[0], v[1], "validation state"));
  const before = await read();
  const base = { property, reason_key: r.reason_key, reason_code: r.reason_code, reason: r.reason, pages: r.pages, before };
  // 3 = a validation is running: pressing again would restart it
  if (before.state_code === 3) return { text: `${name}: a validation is already running (${n(before.pages)} pages). Nothing was pressed.`, data: { ...base, started: false, refused: "a validation of this reason is already running" } };
  if (!start) return { text: `${name}: ${n(r.pages)} pages, validation ${r.validation.state || "not started"}. Check only: nothing was pressed. Call again with start: true to press "Validate fix".`, data: { ...base, started: false, check_only: true } };
  if (!before.version) throw new ToolError(`${name}: Search Console gave no data version for this reason, so "Validate fix" cannot be pressed (is the reason still in the report?)`);
  const press = R.validate(property, r.reason_key, before.version);
  const pressed = await Tab.inPage(c.tabId, pageRpc, [press[0], press[1]], 30000);
  if (pressed.http || pressed.error || pressed.signedOut) throw new ToolError(`${name}: Search Console did not take "Validate fix" (${pressed.http ? "HTTP " + pressed.http + ": it needs Owner or Full access to the property" : pressed.error || "signed out"}). Nothing was started.`);
  await Tab.sleep(1500);
  const after = await read();
  const started = after.state_code === 3;
  return { text: started ? `${name}: validation started on ${n(after.pages)} pages. Google checks them over the next days; gsc_indexing shows the state.` : `${name}: "Validate fix" was pressed, but Search Console does not show a running validation yet (state ${after.state_code}). Read it again with gsc_indexing in a minute before pressing again.`, data: { ...base, started, after, calls: s.calls + 1 } };
}

/** "Request indexing" on the URL Inspection page, pressed the way a person presses it (owner, 2026-12-24: the extension
 * clicks the real button; Google's own page then runs its live test and its reCAPTCHA check). Without start: true it
 * only inspects the URL and presses nothing. A reCAPTCHA challenge, Google's daily quota or a rejected live test stops
 * it and says so; it never retries by itself. One URL a call: Google allows about 10 requests a property a day. */
export async function requestIndexing(c: NativeCall): Promise<Out> {
  const i = inputOf(c);
  const property = propertyOf(i);
  const url = String(i.url || "").trim();
  if (!/^https?:\/\/\S{3,2000}$/.test(url)) throw new ToolError("url must be the page's full address, e.g. https://example.com/page");
  if (!P.urlInProperty(property, url)) throw new ToolError(`${url} is not in the property ${property}: Search Console inspects only that property's pages (gsc_sites lists your properties)`);
  const start = i.start === true;
  // on the property already (Overview or URL Inspection): no page load; else one, paced like every other
  const cur = await Tab.currentUrl(c.tabId);
  let onProperty = false;
  try { onProperty = ON_SITE.test(cur) && new URL(cur).searchParams.get("resource_id") === property; } catch { /* not a URL */ }
  if (!onProperty || !(await Tab.awake(c.tabId))) {
    const { paceNav } = await import("../../interp");
    await paceNav(c.pack, c.progress);
    await Pacer.refresh(c.pack);
    c.progress("opening Search Console");
    await Tab.load(c.tabId, HOME + "?resource_id=" + encodeURIComponent(property));
    await Tab.sleep(1500);
  }
  const landed = await Tab.currentUrl(c.tabId);
  if (!ON_SITE.test(landed) || /\/search-console\/about/.test(landed)) throw new ToolError(signInText(c.pack));
  c.progress(start ? "inspecting the URL, then pressing Request indexing" : "inspecting the URL");
  const r = await Tab.inPage(c.tabId, pageInspect, [url, start, timing.testWaitMs], timing.testWaitMs + 45000);
  if (!r.ok) throw new ToolError(r.why === "signin" ? signInText(c.pack) : `${url}: ${r.why}. Nothing was requested.`);
  const state = `Google: ${r.verdict || "verdict not read"}${r.coverage ? " (" + r.coverage + ")" : ""}${r.last_crawl && r.last_crawl !== "N/A" ? ", last crawl " + r.last_crawl : ""}.`;
  const data = { property, url, verdict: r.verdict, coverage: r.coverage, last_crawl: r.last_crawl, button: r.button, pressed: !!r.pressed, outcome: r.outcome || null, message: r.dialog || null };
  if (!start) return { text: `Check only: nothing was pressed. ${state}\n${url}\n${r.button ? 'Call again with start: true to press "' + (/again/i.test(r.button) ? "Request again" : "Request indexing") + '".' : "Search Console shows no Request indexing button for it."}`, data: { ...data, check_only: true } };
  switch (r.outcome) {
    case "requested": return { text: `Indexing requested: Google added the page to its priority crawl queue (asking again does not move it up).\n${url}\n${state}`, data: { ...data, requested: true } };
    case "rejected": return { text: `Indexing request rejected: Google's live test found indexing issues with the page (a 404, noindex, a redirect, a robots.txt block...). Nothing was queued.\n${url}\n${state} Search Console's live test (Test live URL) shows the issue.`, data: { ...data, requested: false } };
    case "quota": return { text: `Quota exceeded: Google allows only so many indexing requests a day for this property. Nothing was queued; try tomorrow.\n${url}`, data: { ...data, requested: false } };
    case "challenge": return { text: `Stopped: Google showed a reCAPTCHA check in the browser. A person has to clear it there; Duo MCP never answers it. Then call again with the same url to read the result.\n${url}`, data: { ...data, requested: false, needs_person: true } };
    case "error": return { text: `Search Console could not take the request ("${(r.dialog || "Something went wrong").slice(0, 160)}"). Nothing was queued; try again later.\n${url}`, data: { ...data, requested: false } };
    default: return { text: `Still testing: Google's live test of the page has not finished in ${Math.round(timing.testWaitMs / 1000)} s. Call gsc_request_indexing again with the same url and start: true to wait for the result; it does not press again.\n${url}`, data: { ...data, requested: null } };
  }
}

/** The Performance report (Search results): one table by a dimension, and the daily chart. Two requests. Mapped from the
 * recorder's trace of 2026-12-27 (docs/recorder.md), not from Google's public API, so it shows what the page shows. */
export async function performance(c: NativeCall): Promise<Out> {
  const i = inputOf(c);
  const property = propertyOf(i);
  const dimension = String(i.dimension || "query");
  if (!P.PERF_DIMENSIONS[dimension]) throw new ToolError("dimension is one of " + Object.keys(P.PERF_DIMENSIONS).join(", "));
  const days = i.days == null ? 28 : Number(i.days);
  if (!Number.isInteger(days) || days < 1 || days > 480) throw new ToolError("days is a whole number from 1 to 480 (Search Console keeps about 16 months)");
  const type = String(i.search_type || "web").toLowerCase();
  if (!P.SEARCH_TYPES.includes(type)) throw new ToolError("search_type is one of " + P.SEARCH_TYPES.join(", "));
  const limit = i.limit == null ? 1000 : Math.max(1, Math.min(5000, Number(i.limit) || 1000));
  await onSite(c);
  const { s, ask } = session(c);
  const t = P.perfRequests.table(property, dimension, days, type), ch = P.perfRequests.chart(property, days, type);
  const rows = P.perfRows(dimension, await ask(t[0], t[1], dimension + " table")).slice(0, limit);
  const chart = P.perfChart(await ask(ch[0], ch[1], "chart"));
  const sum = (k: string) => chart.reduce((a, p: any) => a + (typeof p[k] === "number" ? p[k] : 0), 0);
  const totals = { clicks: sum("clicks"), impressions: sum("impressions") };
  const pct = (x: unknown) => (typeof x === "number" ? (x * 100).toFixed(1) + "%" : "?");
  const pos = (x: unknown) => (typeof x === "number" ? x.toFixed(1) : "?");
  const text = `Performance (${type}, last ${days} days, by ${dimension}): ${n(totals.clicks)} clicks, ${n(totals.impressions)} impressions. ${rows.length} rows.` +
    (rows.length ? "\n" + rows.slice(0, 10).map((r: any) => `${r.key ?? "?"}  ${n(r.clicks)} clicks  ${n(r.impressions)} impr  CTR ${pct(r.ctr)}  pos ${pos(r.position)}`).join("\n") + (rows.length > 10 ? `\n... ${rows.length - 10} more in the data` : "") : "") +
    (s.errors.length ? "\nNot read: " + s.errors.join("; ") : "");
  return { text, data: { property, dimension, days, search_type: type, totals, rows, chart, calls: s.calls, errors: s.errors } };
}

/** Sitemaps: the property's submitted sitemaps, and with submit (+ start: true) submitting one, as the page's SUBMIT
 * button does (a plain request: unlike Request indexing it carries no bot-check token, trace of 2026-12-27). */
export async function sitemaps(c: NativeCall): Promise<Out> {
  const i = inputOf(c);
  const property = propertyOf(i);
  const submit = i.submit ? String(i.submit).trim() : "";
  if (submit && (!/^https?:\/\/\S{3,2000}$/.test(submit) || !P.urlInProperty(property, submit))) throw new ToolError(`submit must be the sitemap's full address in the property ${property}, e.g. https://example.com/sitemap.xml`);
  await onSite(c);
  const { s, ask } = session(c);
  const l = P.sitemapRequests.list(property);
  const before = P.sitemapRows(await ask(l[0], l[1], "sitemaps"));
  const lines = (rows: ReturnType<typeof P.sitemapRows>) => rows.map((r) => `${r.url}  ${r.status}, ${r.discovered_pages ?? "?"} pages, last read ${r.last_read ? r.last_read.slice(0, 10) : "never"}`).join("\n");
  if (!submit) return { text: `${before.length} ${before.length === 1 ? "sitemap" : "sitemaps"}.` + (before.length ? "\n" + lines(before) : ""), data: { property, sitemaps: before, calls: s.calls, errors: s.errors } };
  if (i.start !== true) return { text: `Check only: nothing was submitted. Call again with start: true to submit ${submit}.` + (before.some((r) => r.url === submit) ? " It is already in the list; submitting again asks Google to read it again." : ""), data: { property, sitemaps: before, submit, check_only: true } };
  const sub = P.sitemapRequests.submit(property, submit);
  const ok = await ask(sub[0], sub[1], "submit");
  if (!Array.isArray(ok) || ok[0] !== 1) throw new ToolError(`Search Console did not take the sitemap${s.errors.length ? " (" + s.errors.join("; ") + ")" : ""}. Nothing was submitted.`);
  await Tab.sleep(1200);
  const after = P.sitemapRows(await ask(l[0], l[1], "sitemaps after"));
  return { text: `Sitemap submitted: ${submit}. Google reads it over the next hours.\n` + lines(after), data: { property, submitted: submit, sitemaps: after, calls: s.calls, errors: s.errors } };
}
