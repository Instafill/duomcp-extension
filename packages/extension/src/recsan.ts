// The recorder's sanitizer (the "watch" step of watch -> synthesize -> lock; docs/recorder.md). It runs in the service
// worker on what the recorder's page scripts saw, before anything is kept or sent: the trace keeps the STRUCTURE of what
// the person did (which control, which request, which field of the request a typed value went into) and never the
// values. Each distinct value becomes a typed token, the same token every time it appears ("<URL#2>" typed into a box
// and "<URL#2>" in the request's payload tell the synthesis step that the box feeds that field). No chrome.* here: the
// tests run it in Node.

export type Kind = "URL" | "DOMAIN" | "EMAIL" | "DATE" | "NUM" | "TEXT" | "SECRET";
export interface ValueInfo { token: string; kind: Kind; len: number; host?: string; path_depth?: number; has_query?: boolean }

/** Strings kept as they are: codes and words a site uses as its own vocabulary, not a person's data. In an answer (the
 * site's data: a search query, a country, a name) only ALL-CAPS codes and small numbers are kept: a one-word query or a
 * lowercase name must not pass as vocabulary. */
const KEEP_IN_ANSWER = [/^[A-Z][A-Z0-9_]{1,40}$/, /^-?\d{1,6}$/];
const KEEP = [
  /^[A-Z][A-Z0-9_]{1,40}$/, // CRAWLED, NOT_FOUND, OK
  /^[a-z][a-z0-9_]{0,24}$/, // generic, true, valid, desc
  /^-?\d{1,6}$/, // small numbers as strings
  /^[a-z]{2}(-[A-Z]{2})?$/, // en, en-US
];
const RE_COMPOSITE = /^[a-z]{1,3}\d{5,}(?:[a-z]{1,3}\d{5,})+$/i;
const RE_URL = /^https?:\/\/[^\s]{1,2000}$/i;
const RE_EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[a-z]{2,}$/i;
const RE_DOMAIN = /^(?=.{3,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,24}\.?$/i;
const RE_DATE = /^\d{4}-\d{2}-\d{2}([T ][\d:.]+Z?)?$/;
const RE_NUM = /^-?\d[\d.,]{6,40}$/;
/** "sc-domain:example.com", "mailto:x": the scheme is vocabulary, the rest is a value. */
const RE_SCHEMED = /^([a-z][a-z-]{1,15}):(?!\/\/)(.+)$/;
// inside longer UI text: values to cut out (a link, an email address, a long number)
const IN_TEXT = /https?:\/\/[^\s"'<>]+|[^\s@"'<>]{1,64}@[^\s@"'<>]{1,255}\.[a-z]{2,}|\b(?:[a-z0-9-]{1,63}\.)+(?:com|net|org|io|ai|co|uk|de|app|dev|gov|edu)\b|\d[\d,.]{6,}/gi;

export class Tokens {
  private byValue = new Map<string, ValueInfo>();
  private n: Record<string, number> = {};

  /** The token for a value of a known kind (a typed value, a request field). */
  token(value: string, kind: Kind): string {
    const key = kind + "\u0000" + value;
    const had = this.byValue.get(key);
    if (had) return had.token;
    this.n[kind] = (this.n[kind] || 0) + 1;
    const info: ValueInfo = { token: `<${kind}#${this.n[kind]}>`, kind, len: value.length };
    if (kind === "URL") {
      try {
        const u = new URL(value);
        info.host = this.token(u.hostname.replace(/^www\./, ""), "DOMAIN");
        info.path_depth = u.pathname.split("/").filter(Boolean).length;
        info.has_query = !!u.search;
      } catch { /* kept as a plain URL token */ }
    }
    this.byValue.set(key, info);
    return info.token;
  }

  /** What kind of value a string is (TEXT when nothing more precise fits). */
  static kindOf(s: string): Kind {
    if (RE_URL.test(s)) return "URL";
    if (RE_EMAIL.test(s)) return "EMAIL";
    if (RE_DATE.test(s)) return "DATE";
    if (RE_DOMAIN.test(s)) return "DOMAIN";
    if (RE_NUM.test(s)) return "NUM";
    return "TEXT";
  }

  /** A string from a request, an answer or an address: vocabulary is kept, a value becomes its token. */
  str(s: string, answer = false): string {
    // an id made of letters and long numbers (Google Analytics' "a309440439p530563125"): each number becomes its own
    // token, so the number met alone elsewhere (a propertyId) is seen as the same value
    if (RE_COMPOSITE.test(s)) return s.replace(/\d{5,}/g, (d) => this.token(d, "NUM"));
    if (s === "" || ((answer ? KEEP_IN_ANSWER : KEEP).some((r) => r.test(s)) && !/\d{4,}/.test(s))) return s;
    const m = RE_SCHEMED.exec(s);
    if (m && !RE_URL.test(s)) return m[1] + ":" + this.str(m[2], answer);
    return this.token(s, Tokens.kindOf(s));
  }

  /** A value the person typed: always a token, whatever it looks like. */
  typed(s: string, secret = false): string {
    if (secret) return "<SECRET>";
    if (s === "") return "";
    return this.token(s, Tokens.kindOf(s.trim()));
  }

  /** Site UI text (a button's label, a heading, a dialog's title): kept, with links, addresses and long numbers cut out. */
  ui(s: string | null | undefined, max = 80): string {
    if (!s) return "";
    const t = String(s).replace(/\s+/g, " ").trim().replace(IN_TEXT, (v) => this.str(v));
    return t.length > max ? t.slice(0, max) + "…" : t;
  }

  /** Every value seen, for the trace's value table (token, kind, length, host token: never the value). */
  table(): ValueInfo[] { return [...this.byValue.values()]; }

  /** For chrome.storage.session (memory only, gone when the browser closes): a restarted worker keeps the same tokens. */
  dump(): { v: [string, ValueInfo][]; n: Record<string, number> } { return { v: [...this.byValue.entries()], n: { ...this.n } }; }
  static load(d: { v?: [string, ValueInfo][]; n?: Record<string, number> } | null | undefined): Tokens {
    const t = new Tokens();
    if (d && Array.isArray(d.v)) t.byValue = new Map(d.v);
    if (d && d.n) t.n = { ...d.n };
    return t;
  }
}

/** JSON (a request payload or an answer) with every string through `str`, arrays cut to their first `keep` items plus
 * a count of the rest, and a depth limit: the shape the synthesis step needs to name the fields, not the data. */
export function skeleton(v: unknown, t: Tokens, keep = 4, depth = 0, answer = false): unknown {
  if (depth > 14) return "<deep>";
  if (v === null || typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "string") {
    // Google's RPCs nest JSON inside strings
    if (/^[[{]/.test(v) && v.length < 2_000_000) { try { return { $json: skeleton(JSON.parse(v), t, keep, depth + 1, answer) }; } catch { /* a plain string */ } }
    return t.str(v, answer);
  }
  if (Array.isArray(v)) {
    // a list of rows (every item an array or object) is cut to `keep` rows; a tuple (Google's positional records mix
    // strings, numbers and nulls) keeps its positions, which is what the synthesis step needs to name the fields
    const rows = v.length > keep && v.every((x) => x !== null && typeof x === "object");
    const n = rows ? keep : 40;
    const out = v.slice(0, n).map((x) => skeleton(x, t, keep, depth + 1, answer));
    if (v.length > n) out.push(`<+${v.length - n} more>`);
    return out;
  }
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 60)) out[RE_URL.test(k) || RE_EMAIL.test(k) ? t.str(k) : k] = skeleton(x, t, keep, depth + 1, answer);
    return out;
  }
  return String(typeof v);
}

/** Query keys that are session noise or secrets (an XSRF value, a session id, a build label): dropped. */
const DROP_QUERY = new Set(["at", "f.sid", "bl", "_reqid", "key", "token", "access_token", "authuser", "pageId", "xsrf", "csrf"]);

/** An address: origin and path kept (path segments that look like values become tokens), query values through `str`. */
export function address(raw: string, t: Tokens): string {
  let u: URL;
  try { u = new URL(raw); } catch { return t.str(raw); }
  const path = u.pathname.split("/").map((seg) => {
    let d = seg;
    try { d = decodeURIComponent(seg); } catch { /* as it is */ }
    return d === "" || /^[a-z_][a-z0-9_.-]{0,40}$/i.test(d) && !/\d{4,}/.test(d) ? seg : t.str(d);
  }).join("/");
  const q: string[] = [];
  u.searchParams.forEach((v, k) => {
    if (DROP_QUERY.has(k)) return;
    // the site's own vocabulary in an address: RPC ids, and a path given as a value (Google's source-path)
    if (k === "rpcids" && /^[A-Za-z0-9,]{1,200}$/.test(v)) q.push(k + "=" + v);
    else if (/^\/[a-z0-9/_.-]{0,80}$/i.test(v) && !/\d{4,}/.test(v)) q.push(k + "=" + v);
    else q.push(k + "=" + t.str(v));
  });
  // a single-page app keeps its route in the hash (Google Analytics: #/a309440439p530563125/reports/...)
  const hash = u.hash.length > 1 ? "#" + u.hash.slice(1).split("?")[0].split("/").map((seg) => (seg === "" || /^[a-z_][a-z0-9_.-]{0,40}$/i.test(seg) && !/\d{4,}/.test(seg) ? seg : t.str(seg))).join("/") : "";
  return u.origin + path + (q.length ? "?" + q.join("&") : "") + hash;
}

/** batchexecute (Google's internal RPC transport): the form body's f.req -> [{rpc, payload}]; the XSRF value is dropped. */
export function batchRequest(body: string, t: Tokens): { rpc: string; payload: unknown }[] | null {
  let freq: string | null = null;
  try { freq = new URLSearchParams(body).get("f.req"); } catch { return null; }
  if (!freq) return null;
  try {
    const outer = JSON.parse(freq);
    const calls: any[] = Array.isArray(outer) && Array.isArray(outer[0]) ? outer[0] : [];
    return calls.filter((c) => Array.isArray(c) && typeof c[0] === "string").map((c) => {
      let p: unknown = c[1];
      try { p = typeof c[1] === "string" ? JSON.parse(c[1]) : c[1]; } catch { /* as it is */ }
      return { rpc: c[0], payload: skeleton(p, t, 8) };
    });
  } catch { return null; }
}

/** batchexecute's answer: )]}' then chunks; each "wrb.fr" entry is one RPC's answer (or its error code). */
export function batchAnswer(text: string, t: Tokens): { rpc: string; answer?: unknown; error?: unknown }[] {
  const out: { rpc: string; answer?: unknown; error?: unknown }[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("[[")) continue;
    let entries: any[];
    try { entries = JSON.parse(line); } catch { continue; }
    for (const e of entries) {
      if (!Array.isArray(e) || e[0] !== "wrb.fr" || typeof e[1] !== "string") continue;
      if (e[2]) { try { out.push({ rpc: e[1], answer: skeleton(JSON.parse(e[2]), t, 3, 0, true) }); } catch { out.push({ rpc: e[1], error: "unparsed" }); } }
      else out.push({ rpc: e[1], error: e[5] ?? null });
    }
  }
  return out;
}

/** What the page scripts send (raw, inside this browser only) -> the event kept in the trace. */
export interface RawNet { url: string; method: string; reqType?: string; headers?: string[]; t0e?: number; t1e?: number; body?: string; status?: number; resType?: string; resText?: string; ms?: number; via: "fetch" | "xhr" | "timing" }
export function netEvent(r: RawNet, t: Tokens): Record<string, unknown> {
  const ev: Record<string, unknown> = { method: r.method, url: address(r.url, t), status: r.status ?? null, ms: r.ms ?? null, via: r.via };
  // the names of the headers the page set (an XSRF header tells the synthesis step how the site must be called)
  const hn = (r.headers || []).map((h) => String(h).toLowerCase()).filter((h) => /^[a-z0-9-]{1,60}$/.test(h) && h !== "cookie" && h !== "authorization" && h !== "content-type");
  if (hn.length) ev.headers = [...new Set(hn)].slice(0, 20);
  let rpcs: string[] = [];
  try { rpcs = (new URL(r.url).searchParams.get("rpcids") || "").split(",").filter(Boolean); } catch { /* none */ }
  if (r.body) {
    const b = /batchexecute/.test(r.url) ? batchRequest(r.body, t) : null;
    if (b) ev.calls = b;
    else if (/json/i.test(r.reqType || "") || /^[[{]/.test(r.body.trim())) { try { ev.body = skeleton(JSON.parse(r.body), t, 6); } catch { ev.body_len = r.body.length; } }
    else if (/x-www-form-urlencoded/i.test(r.reqType || "")) { const f: Record<string, string> = {}; new URLSearchParams(r.body).forEach((v, k) => { if (!DROP_QUERY.has(k)) f[k] = t.str(v); }); ev.form = f; }
    else ev.body_len = r.body.length;
  }
  if (r.resText != null) {
    if (/batchexecute/.test(r.url)) ev.answers = batchAnswer(r.resText, t);
    // JSON, whatever the content type says; Google's own APIs put )]}' (or )]}',) before it
    else if (/json/i.test(r.resType || "") || /^\s*(\)\]\}'|[[{])/.test(r.resText)) { try { ev.answer = skeleton(JSON.parse(r.resText.replace(/^\s*\)\]\}',?\s*/, "")), t, 3, 0, true); } catch { ev.answer_len = r.resText.length; } }
    else ev.answer_len = r.resText.length;
  }
  if (rpcs.length) ev.rpcs = rpcs;
  return ev;
}

/** A control as the page script described it -> its trace form (labels kept, values cut out). */
export interface RawEl { tag: string; role?: string; type?: string; label?: string; text?: string; name?: string; placeholder?: string; href?: string; id?: string; testid?: string; jsname?: string; jsaction?: string; selector?: string; checked?: boolean; secret?: boolean }
export function element(e: RawEl | undefined, t: Tokens): Record<string, unknown> | null {
  if (!e) return null;
  const o: Record<string, unknown> = { tag: e.tag };
  if (e.role) o.role = e.role;
  if (e.type) o.type = e.type;
  for (const k of ["label", "text", "name", "placeholder"] as const) if (e[k]) o[k] = t.ui(e[k]);
  if (e.href) o.href = address(e.href, t);
  for (const k of ["id", "testid", "jsname"] as const) if (e[k] && !/\d{5,}/.test(e[k]!)) o[k] = e[k];
  if (e.jsaction) o.jsaction = e.jsaction.slice(0, 120);
  if (e.selector) o.selector = t.ui(e.selector, 200);
  if (typeof e.checked === "boolean") o.checked = e.checked;
  return o;
}

/** Ids, tokens and keys look like long random strings: never kept even as UI text. */
export const looksSecret = (s: string) => /[A-Za-z0-9_-]{32,}/.test(s);

function ctx(c: any, T: Tokens): Record<string, unknown> | undefined {
  if (!c || typeof c !== "object") return undefined;
  const o: Record<string, unknown> = {};
  if (c.dialog) o.dialog = T.ui(c.dialog, 100);
  if (c.under) o.under = T.ui(c.under);
  // a table row holds data (a buyer's name, an order): its cells are tokens unless ALL-CAPS codes; column heads are UI
  if (c.row) o.row = { index: c.row.index, of: c.row.of, cells: (c.row.cells || []).map((x: string) => dataText(x, T)) };
  if (Array.isArray(c.columns)) o.columns = c.columns.map((x: string) => T.ui(x, 40));
  return Object.keys(o).length ? o : undefined;
}

/** Text that is a page's data, not its UI (a table row, a cell): a token, except numbers and ALL-CAPS codes. */
const dataText = (x: unknown, T: Tokens) => { const s = String(x ?? "").replace(/\s+/g, " ").trim(); return s === "" ? "" : T.str(s.slice(0, 200), true); };
const ROWISH = (el: any) => el && (/^(tr|td|th)$/.test(el.tag) || /^(row|gridcell|cell)$/.test(el.role || ""));
const px = (v: unknown) => (typeof v === "number" && isFinite(v) ? Math.round(v) : 0);
const rect = (r: any) => (r && typeof r === "object" ? { x: px(r.x), y: px(r.y), w: px(r.w), h: px(r.h) } : undefined);
/** A layout (content/rec.ts layout()): boxes keep their place and kind; a row's label is data, the others UI text. */
function layoutOf(l: any, T: Tokens): Record<string, unknown> | undefined {
  if (!l || typeof l !== "object" || !Array.isArray(l.boxes)) return undefined;
  const KINDS = new Set(["dialog", "h", "input", "btn", "tab", "link", "row"]);
  return { vw: px(l.vw), vh: px(l.vh), boxes: l.boxes.slice(0, 90).filter((b: any) => b && KINDS.has(b.k)).map((b: any) => ({ k: b.k, ...rect(b), l: b.k === "row" ? dataText(b.l, T) : T.ui(b.l, 60) })) };
}

/** One event from a recorded page (content/rec.ts) -> its trace form, or null when it is not kept (a request to
 * another site, an unknown type). The only way an event enters a trace. */
export function traceEvent(ev: any, T: Tokens, domains: string[]): Record<string, unknown> | null {
  if (!ev || typeof ev !== "object") return null;
  switch (ev.t) {
    case "net": {
      const raw = ev.raw as RawNet;
      let host = "";
      try { host = new URL(raw.url).hostname; } catch { return null; }
      if (!domains.includes(host)) return null; // the site's own requests only (not analytics, not other sites)
      return { t: "net", ...netEvent(raw, T), t0e: typeof raw.t0e === "number" ? raw.t0e : undefined, t1e: typeof raw.t1e === "number" ? raw.t1e : undefined };
    }
    case "click": {
      const el = element(ev.el, T);
      if (el && ROWISH(ev.el) && ev.el.text) el.text = dataText(ev.el.text, T); // a clicked row's words are data
      return { t: "click", el, ctx: ctx(ev.ctx, T), at: ev.at ? { x: px(ev.at.x), y: px(ev.at.y) } : undefined, rect: rect(ev.rect), vw: ev.vw ? px(ev.vw) : undefined, vh: ev.vh ? px(ev.vh) : undefined, synthetic: ev.synthetic || undefined };
    }
    case "layout": return { t: "layout", why: String(ev.why || "").slice(0, 40), url: address(String(ev.url || ""), T), layout: layoutOf(ev.layout, T) };
    case "toggle": return { t: "toggle", el: element(ev.el, T), ctx: ctx(ev.ctx, T), checked: !!ev.checked };
    case "input": return { t: "input", el: element(ev.el, T), ctx: ctx(ev.ctx, T), value: T.typed(String(ev.value ?? ""), ev.value == null || !!(ev.el && ev.el.secret)) };
    case "key": return { t: "key", key: String(ev.key).slice(0, 10), el: element(ev.el, T), ctx: ctx(ev.ctx, T), value: ev.value == null ? undefined : T.typed(String(ev.value), !!(ev.el && ev.el.secret)) };
    case "dialog": return { t: "dialog", title: T.ui(ev.title, 120), text: T.ui(ev.text, 300), buttons: (ev.buttons || []).map((b: string) => T.ui(b, 40)) };
    case "page": return { t: "page", why: String(ev.why || "").slice(0, 40), url: address(String(ev.url || ""), T), title: T.ui(ev.title, 120), headings: (ev.headings || []).map((h: string) => T.ui(h)), tabs: (ev.tabs || []).map((h: string) => T.ui(h, 40)), dialogs: (ev.dialogs || []).map((h: string) => T.ui(h)), inputs: (ev.inputs || []).map((x: any) => element(x, T)), layout: layoutOf(ev.layout, T) };
    default: return null;
  }
}
