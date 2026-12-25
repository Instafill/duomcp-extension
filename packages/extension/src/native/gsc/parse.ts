// Google Search Console's internal API (the requests its own pages make), as data: how each report is asked for and
// how an answer becomes rows. No browser code here, so the tests run it in Node. Ported from Builders HQ's GSC Capture
// extension (2026-12-16/17), which mapped every code below by pressing the real page once and reading the request.
//
// Every table is the RPC `nDAfwb` [property, report code, filters]; chart and total cards are `OLiH4d`.
// Links filters: 13 = internal ("true"/"false"), 14 = target page, 15 = linking site.
// Page indexing filters: F = [[12, null x10, N], [9, S]] is the page set (All known 3 "", All submitted 2 "",
// Unsubmitted 4 "", one sitemap 1 <its URL>).

export const PROPERTY = /^(sc-domain:[a-z0-9.-]{3,253}|https?:\/\/[^\s]{3,2000})$/i;

type Cells = string[];
export const LINK_REPORTS: Record<string, { code: number; internal: boolean | null; needs?: ("page" | "site")[]; cells: Cells }> = {
  "external.top_linked_pages": { code: 40, internal: false, cells: ["page", "links", "linking_sites"] },
  "external.top_linking_sites": { code: 42, internal: false, cells: ["site", "linking_pages", "target_pages"] },
  "external.top_linking_text": { code: 39, internal: null, cells: ["rank", "text"] },
  "internal.top_linked_pages": { code: 40, internal: true, cells: ["page", "links", "v3"] },
  // drilldowns: one table per linked page, per linking site, or per (site, page) pair
  "external.target_linking_sites": { code: 43, internal: false, needs: ["page"], cells: ["site", "links"] },
  "external.site_target_pages": { code: 41, internal: false, needs: ["site"], cells: ["page", "links"] },
  "external.linking_pages": { code: 38, internal: false, needs: ["page", "site"], cells: ["linking_page", "target_url", "v3"] },
  "internal.linking_pages": { code: 37, internal: true, needs: ["page"], cells: ["linking_page", "v2"] },
};
export const OVERVIEW = ["external.top_linked_pages", "external.top_linking_sites", "external.top_linking_text", "internal.top_linked_pages"];
export const DRILLDOWNS = Object.keys(LINK_REPORTS).filter((k) => LINK_REPORTS[k].needs);
/** Search Console shows at most this many linking pages for one target (its own page says "1-25 of 200"). */
export const LINKING_PAGES_CAP = 200;

export function linksRequest(property: string, key: string, p: { page?: string; site?: string } = {}): unknown[] {
  const r = LINK_REPORTS[key];
  if (!r) throw new Error("unknown report " + key);
  if (r.internal === null) return [property, r.code];
  const f: unknown[] = [[13, r.internal ? "true" : "false"]];
  if (r.needs) { f.push([14, p.page || ""]); f.push([15, p.site || ""]); }
  return [property, r.code, f];
}
export const totalsRequest = (property: string) => [property, 31];

/** A cell is ["text"] or [null, number]. */
const cellValue = (c: any): unknown => (!Array.isArray(c) ? c : c.length === 1 ? c[0] : c.length === 2 && c[0] === null ? c[1] : JSON.stringify(c));
const hostOf = (u: unknown) => { try { return new URL(String(u)).hostname.replace(/^www\./, ""); } catch { return null; } };

/** nDAfwb answer -> rows: [request echo, [[row, ...]]], each row [[cell, ...]]. */
export function linkRows(key: string, answer: any): Record<string, unknown>[] {
  const r = LINK_REPORTS[key];
  const raw: any[] = (answer && answer[1] && answer[1][0]) || [];
  return raw.map((row, i) => {
    const cells: any[] = (row && row[0]) || [];
    const o: Record<string, unknown> = { position: i + 1 };
    r.cells.forEach((name, j) => {
      const v = cellValue(cells[j]);
      if (/^v\d$/.test(name)) { if (v != null && v !== 0 && v !== "") o[name] = v; return; } // unnamed extras
      if (name === "target_url") { if (v) o.target_url = v; return; } // "" = the target itself
      if (v != null) o[name] = v;
    });
    if (o.page && !o.site && key.startsWith("external")) o.page_host = hostOf(o.page);
    if (o.linking_page) o.linking_site = hostOf(o.linking_page);
    return o;
  });
}
export function linkTotals(answer: any): { internal_links: number | null; external_links: number | null } | null {
  const v = answer && answer[1] && answer[1][0] && answer[1][0][0] && answer[1][0][0][1];
  return Array.isArray(v) ? { internal_links: v[0] ?? null, external_links: v[1] ?? null } : null;
}

// ---- the account's properties ----
/** mKtLlc's access code, mapped against real grants on two accounts (2026-12-17). */
export const ACCESS: Record<number, string> = { 5: "owner", 1: "full", 6: "restricted" };
export const siteList = (answer: any): string[] => ((answer && answer[0]) || []).filter((x: any) => Array.isArray(x) && typeof x[0] === "string").map((x: any) => x[0]);
export function accessOf(answer: any): { access: string; access_code: number | null; rights: number[] } {
  const code = Array.isArray(answer) ? answer[0] ?? null : null;
  return { access: code == null ? "unknown" : ACCESS[code] || "code " + code, access_code: code, rights: Array.isArray(answer) && Array.isArray(answer[2]) ? answer[2].map((r: any) => r[0]) : [] };
}

// ---- Page indexing ----
const table = (n: number) => [26, null, null, null, null, null, null, null, null, null, n];
/** Search Console's reason codes -> its own words and who causes it ("Source"). A code not listed keeps the code. */
export const REASONS: Record<string, [string, string]> = {
  CRAWLED: ["Crawled - currently not indexed", "Google systems"],
  DISCOVERED: ["Discovered - currently not indexed", "Google systems"],
  NOT_FOUND: ["Not found (404)", "Website"],
  NO_INDEX_TAG: ["Excluded by 'noindex' tag", "Website"],
  ALT_REDIRECT: ["Page with redirect", "Website"],
  BLOCKED: ["Blocked by robots.txt", "Website"],
  DUP_NO_CANONICAL: ["Duplicate without user-selected canonical", "Website"],
  INDEXED_BLOCKED: ["Indexed, though blocked by robots.txt", "Website"],
  SERVER_ISSUES: ["Server error (5xx)", "Website"],
  ALTERNATE_WITH_CANONICAL: ["Alternate page with proper canonical tag", "Website"],
};
/** Validation detail groups (R9twCc answer [4]): 4 Pending and 3 Failed matched to the page; 2 and 5 assumed. */
const VGROUP: Record<number, string> = { 4: "pending", 3: "failed", 2: "passed", 5: "other" };
/** The reason row's validation state: 1 N/A, 2 Started, 3 Not started, 4 Failed (5 assumed passed). */
const VALIDATION: Record<number, string> = { 1: "n/a", 2: "started", 3: "not started", 4: "failed", 5: "passed" };
const EVENT: Record<number, string> = { 3: "validation started", 6: "validation failed" };
export const MAX_GROUP_URLS = 1000;

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** A chart point's first value, or null: Search Console sends the string "NaN" for days before it has data. */
const num = (v: any) => (Array.isArray(v) && typeof v[0] === "number" ? v[0] : null);
const ts = (v: any) => (Array.isArray(v) && typeof v[0] === "number" ? new Date(v[0] * 1000).toISOString() : null);
const walk = (v: any, f: (a: any[]) => boolean): any[] | null => {
  if (!Array.isArray(v)) return null;
  if (f(v)) return v;
  for (const x of v) { const r = walk(x, f); if (r) return r; }
  return null;
};

export const PAGE_SET = /^(all_known|all_submitted|unsubmitted|sitemap:https?:\/\/\S+)$/;
export function pageSetFilter(set: string): unknown[] {
  const f12 = (n: number) => [12, null, null, null, null, null, null, null, null, null, null, n];
  if (set === "all_submitted") return [f12(2), [9, ""]];
  if (set === "unsubmitted") return [f12(4), [9, ""]];
  if (set.startsWith("sitemap:")) return [f12(1), [9, set.slice(8)]];
  return [f12(3), [9, ""]];
}
export const indexingRequests = {
  sitemaps: (p: string) => ["xDwXKd", [p, 7]] as const,
  totals: (p: string, F: unknown[]) => ["OLiH4d", [p, 30, F]] as const,
  appearanceChart: (p: string, F: unknown[]) => ["OLiH4d", [p, 53, F]] as const,
  reasons: (p: string, F: unknown[], improve: boolean) => ["nDAfwb", [p, 35, [...F, table(improve ? 2 : 4)]]] as const,
  /** key "" and severity "OK" = the indexed pages ("View data about indexed pages", scope "valid") */
  urls: (p: string, F: unknown[], key: string) => ["nDAfwb", [p, 33, [key ? [4, key] : [4], ...F], null, null, null, "", [null, null, [13, key || "valid"]]]] as const,
  reasonChart: (p: string, F: unknown[], key: string, severity: unknown) => ["OLiH4d", [p, 28, [key ? [4, key] : [4], [10, key ? severity : "OK"], ...F], null, null, null, "", [null, null, [13, key || "valid"]]]] as const,
  validation: (p: string, key: string) => ["R9twCc", [p, null, null, "", [null, null, [13, key]]]] as const,
  /** "Validate fix": 3 = All known pages (a validation always covers those); version = R9twCc's [2] */
  validate: (p: string, key: string, version: unknown) => ["RYZlBc", [p, 13, key, 3, null, version]] as const,
};

export function sitemapsOf(answer: any): string[] {
  const out: string[] = [];
  (function collect(v: any) { if (Array.isArray(v)) v.forEach(collect); else if (typeof v === "string" && /^https?:\/\//.test(v) && !out.includes(v)) out.push(v); })(answer);
  return out;
}
export function indexingChart(answer: any): { date: string; not_indexed: number | null; indexed: number | null; impressions: number | null }[] {
  const n = (v: any) => (typeof v === "number" ? v : null);
  return ((answer && answer[1] && answer[1][0]) || []).map((p: any) => ({ date: day(p[0]), not_indexed: n(p[1] && p[1][0]), indexed: n(p[1] && p[1][1]), impressions: n(p[1] && p[1][2]) }));
}
export const pagesChart = (answer: any): { date: string; pages: number | null }[] => ((answer && answer[1] && answer[1][0]) || []).map((p: any) => ({ date: day(p[0]), pages: num(p[1]) }));

export interface Reason {
  table: string; reason_key: string; reason_code: string | null; reason: string | null; source: string | null; severity: unknown; pages: number | null; trend: number[];
  validation: { state: string | null; state_code: number | null; started_at: string | null; ended_at: string | null; pages_at_start: number | null; history: { at: string | null; kind_code: number; state_code: number | null; event: string | null; pages: number | null }[] };
}
export function reasonOf(row: any, tableName: string): Reason {
  const x = row[0];
  const severity = x[0] && x[0][0];
  const key = x[1] && x[1][0];
  const codeArr = walk(x, (a) => a[0] === null && a[1] === severity && typeof a[2] === "string");
  const code: string | null = codeArr ? codeArr[2] : null;
  const d = x[4] || [];
  const v = (d[9] && d[9][0]) || [];
  const history = ((v[9] && v[9][0]) || []).map((e: any) => ({
    at: ts(e[0]), kind_code: e[1], state_code: e[3] ?? null,
    event: e[1] === 3 ? EVENT[e[3]] || null : e[1] === 1 ? "first detected" : null,
    pages: typeof e[5] === "number" ? e[5] : null,
  }));
  const started = history.find((h: any) => h.event === "validation started");
  const ended = history.find((h: any) => h.event === "validation failed" || h.event === "validation passed");
  const [label, source] = (code && REASONS[code]) || [code, null];
  return {
    table: tableName, reason_key: key, reason_code: code, reason: label, source, severity,
    pages: (x[6] && x[6][1]) ?? null,
    trend: ((x[5] && x[5][7] && x[5][7][1]) || []).map((p: any) => (Array.isArray(p) ? p[1] : p)).filter((n: any) => typeof n === "number"),
    validation: {
      state: VALIDATION[d[6]] || (d[6] == null ? null : "code " + d[6]), state_code: d[6] ?? null,
      started_at: started ? started.at : null, ended_at: ended && started && ended.at > started.at ? ended.at : null,
      pages_at_start: started ? started.pages : null, history,
    },
  };
}
export const reasonRows = (answer: any, tableName: string): Reason[] => ((answer && answer[1] && answer[1][0]) || []).map((r: any) => reasonOf(r, tableName));
/** One reason's URLs; a last crawl of 0 means never crawled (Discovered - currently not indexed): null, not 1970. */
export const urlsOf = (answer: any): { url: string; last_crawled: string | null }[] => ((answer && answer[1] && answer[1][0]) || []).map((row: any) => ({
  url: row[0] && row[0][0] && row[0][0][0],
  last_crawled: row[0] && row[0][1] && typeof row[0][1][1] === "number" && row[0][1][1] > 0 ? new Date(row[0][1][1] * 1000).toISOString() : null,
})).filter((x: any) => x.url);
export function validationGroups(answer: any): { state: string; state_code: number; count: number; urls: { url: string; last_crawled: string | null }[]; url_count: number; capped: boolean }[] {
  return ((answer && answer[4]) || []).map((g: any) => {
    const urls = (g[3] || []).slice(0, MAX_GROUP_URLS).map((u: any) => ({ url: u[0], last_crawled: typeof u[1] === "number" && u[1] > 0 ? new Date(u[1] * 1000).toISOString() : null }));
    return { state: VGROUP[g[0]] || "code " + g[0], state_code: g[0], count: typeof g[2] === "number" ? g[2] : urls.length, urls, url_count: urls.length, capped: (g[2] || 0) > urls.length };
  });
}
/** R9twCc as "Validate fix" reads it: its own state codes, 3 = started (running), 6 = failed. */
export function validationState(answer: any): { version: unknown; state_code: number | null; pages: number | null; groups: [string, number][] } {
  const x = (answer && answer[3] && answer[3][0]) || [];
  return { version: answer && answer[2], state_code: x[2] ?? null, pages: typeof x[8] === "number" ? x[8] : null, groups: ((answer && answer[4]) || []).map((g: any) => [VGROUP[g[0]] || "code " + g[0], g[2]]) };
}
/** Find a reason by its key, its code (CRAWLED) or words from its name, as an agent or a person would name it. */
export function findReason(reasons: Reason[], want: string): Reason | undefined {
  const w = want.trim().toLowerCase();
  return reasons.find((r) => r.reason_key === want) || reasons.find((r) => (r.reason_code || "").toLowerCase() === w) || reasons.find((r) => (r.reason || "").toLowerCase() === w) || reasons.find((r) => w.length > 3 && (r.reason || "").toLowerCase().includes(w));
}

// ---- Request indexing (URL Inspection) ----
/** Is `url` a page of `property`? A domain property covers the domain and its subdomains, on http and https; a
 * URL-prefix property covers the URLs that start with it. Search Console refuses any other URL. */
export function urlInProperty(property: string, url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (!/^https?:$/.test(u.protocol)) return false;
  const m = /^sc-domain:(.+)$/i.exec(property);
  if (m) { const d = m[1].toLowerCase(); const h = u.hostname.toLowerCase(); return h === d || h.endsWith("." + d); }
  return url.startsWith(property) || url + "/" === property;
}
