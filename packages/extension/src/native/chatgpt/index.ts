// ChatGPT's plugin directory (chatgpt.com/plugins), read in Duo MCP's own tab of the user's browser. OpenAI publishes
// no API for the directory; its page reads it from chatgpt.com's backend with the browser's own session, and its search
// endpoint needs the web app's own auth headers. So (owner, 2026-12-30: "if real browser only, extend duo mcp to support
// the actions needed for the import"):
//  - category lists and listings are fetched the way the directory page fetches them (same origin, the browser's
//    cookies, no header of ours: page.ts pageGet), one request at a time, GAP_MS + up to JITTER_MS apart;
//  - search is typed into the page's own "Search plugins" box and the result links are read once they stop changing;
//    no auth header or token is ever read, copied or replayed;
//  - a Cloudflare check on the page stops ChatGPT in Duo MCP until a person clears it (never solved by script); a 429
//    pauses it for COOL_MS; each day has caps (CAPS).
// Ported from Builders HQ's hand crawl of the directory (run in a signed-in tab, 2026-12-09..30).
import type { NativeCall } from "../index";
import * as Tab from "../../tab";
import * as Pacer from "../../pacer";
import { ToolError } from "../../errors";
import { pageState, pageGet, pageSearchSet, pageSearchRead } from "./page";
import * as P from "./parse";

const HOME = "https://chatgpt.com/plugins";
const ON_SITE = /^https:\/\/chatgpt\.com\/plugins(\/|\?|$)/;
/** Between two directory requests: 0.5 s + up to 0.3 s. With ~0.2-0.4 s per answer that is about one listing a second,
 * 30 a call (~30 s, inside the 50 s a call answers in), ~4,000 an hour: an eighth of the 8-at-once pace the hand crawl
 * kept for 25 minutes on 2026-12-09 without a refusal. */
export const timing = { gapMs: 500, jitterMs: 300, settleMs: 1200, searchWaitMs: 15000, pollMs: 300 };
export const COOL_MS = 15 * 60000;
export const CAPS = { requests: 8000, searches: 600 }; // a day (local time)
/** The answer must pass Vercel's 4.5 MB body limit twice (browser -> server, server -> caller): details stop before it. */
export const MAX_ANSWER = 3_500_000;
const sleep = Tab.sleep;
type Input = Record<string, any>;
type Out = { text: string; data: unknown };
const inputOf = (c: NativeCall): Input => ((c.args && (c.args as any).input) || {}) as Input;
const clock = (t: number) => { const d = new Date(t); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };

// ---- daily counts and the 429 pause ----
type Day = { day: string; requests: number; searches: number };
async function today(): Promise<Day> {
  const day = new Date().toDateString();
  const { chatgptDay } = (await chrome.storage.local.get("chatgptDay")) as { chatgptDay?: Day };
  return chatgptDay && chatgptDay.day === day ? chatgptDay : { day, requests: 0, searches: 0 };
}
async function count(kind: "requests" | "searches"): Promise<void> {
  const d = await today();
  if (d[kind] >= CAPS[kind]) throw new ToolError(`rate limit: ${CAPS[kind]} ChatGPT directory ${kind} today, Duo MCP's daily cap; it opens again at midnight`);
  d[kind]++;
  await chrome.storage.local.set({ chatgptDay: d });
}
async function coolCheck(): Promise<void> {
  const { chatgptCool } = (await chrome.storage.local.get("chatgptCool")) as { chatgptCool?: number };
  if (chatgptCool && chatgptCool > Date.now()) throw new ToolError(`rate limit: ChatGPT answered "too many requests" earlier; ChatGPT is paused in Duo MCP until ${clock(chatgptCool)}`);
}
async function cool(): Promise<never> {
  const until = Date.now() + COOL_MS;
  await chrome.storage.local.set({ chatgptCool: until });
  throw new ToolError(`rate limit: ChatGPT answered "too many requests" (429). ChatGPT is paused in Duo MCP until ${clock(until)}; try again then`);
}
async function challenged(c: NativeCall): Promise<never> {
  await Pacer.trip(c.pack, "ChatGPT shows a Cloudflare check");
  throw new ToolError("ChatGPT shows a Cloudflare \"Verify you are human\" check in this browser: ChatGPT is stopped in Duo MCP. A person must open chatgpt.com in this browser and clear it; then lift the stop on Duo MCP's options page (or wait for midnight). Duo MCP never answers a check itself.");
}

// ---- the tab, on chatgpt.com/plugins ----
type State = Awaited<ReturnType<typeof pageState>>;
async function check(c: NativeCall): Promise<State> {
  let s = await Tab.inPage(c.tabId, pageState, [], 20000);
  // the app draws its header after the first paint: give it a few seconds to show who is signed in
  for (let i = 0; i < 8 && !s.challenge && (s.signedIn === null || !s.searchBox); i++) { await sleep(700); s = await Tab.inPage(c.tabId, pageState, [], 20000); }
  if (s.challenge) await challenged(c);
  if (s.loginPage) throw new ToolError("ChatGPT sent this browser to its sign-in page: sign in to ChatGPT in this browser (or open chatgpt.com/plugins once), then try again");
  return s;
}

async function onSite(c: NativeCall): Promise<State> {
  await coolCheck();
  const url = await Tab.currentUrl(c.tabId);
  if (!ON_SITE.test(url) || !(await Tab.awake(c.tabId))) {
    const { paceNav } = await import("../../interp");
    await paceNav(c.pack, c.progress);
    await Pacer.refresh(c.pack);
    c.progress("opening chatgpt.com/plugins");
    await Tab.load(c.tabId, HOME);
    await sleep(1500);
  }
  return check(c);
}

const signedText = (s: State) => (s.signedIn === true ? "signed in" : s.signedIn === false ? "signed out" : "sign-in not seen");

/** One directory request. Throws on what must stop the call (a check, a 429, a refusal for the whole session);
 * answers { status, json } otherwise (a 404 is an answer, not an error). */
let last = 0;
async function get(c: NativeCall, path: string): Promise<{ status: number; json?: any; size: number }> {
  const wait = last + timing.gapMs + Math.random() * timing.jitterMs - Date.now();
  if (wait > 0) await sleep(wait);
  await count("requests");
  const r = await Tab.inPage(c.tabId, pageGet, [path], 30000);
  last = Date.now();
  if (r.challenge) await challenged(c);
  if (r.status === 429) await cool();
  if (r.status === 401 || r.status === 403) {
    const s = await Tab.inPage(c.tabId, pageState, [], 10000).catch(() => null);
    if (s && s.challenge) await challenged(c);
    throw new ToolError(`ChatGPT answered HTTP ${r.status} for its plugin directory (${s ? signedText(s) : "state unknown"}): sign in to ChatGPT in this browser, then try again`);
  }
  if (r.error) throw new ToolError("ChatGPT's directory: " + r.error);
  if (r.status >= 500) return { status: r.status, size: r.size || 0 };
  if (r.json === undefined && r.status === 200) throw new ToolError("ChatGPT answered a page that is not the directory's data (signed out, or a check?); open chatgpt.com/plugins in this browser to see");
  return { status: r.status, json: r.json, size: r.size || 0 };
}

// ---- the tools ----

export async function status(c: NativeCall): Promise<Out> {
  const s = await onSite(c);
  const d = await today();
  const { chatgptCool } = (await chrome.storage.local.get("chatgptCool")) as { chatgptCool?: number };
  const paused = chatgptCool && chatgptCool > Date.now() ? clock(chatgptCool) : null;
  return {
    text: `chatgpt.com/plugins is open, ${signedText(s)}${s.searchBox ? ", search box found" : ", no search box seen"}.${paused ? " Paused after a 429 until " + paused + "." : ""} Today: ${d.requests}/${CAPS.requests} directory requests, ${d.searches}/${CAPS.searches} searches.`,
    data: { on_plugins: true, signed_in: s.signedIn, search_box: s.searchBox, requests_today: d.requests, requests_cap: CAPS.requests, searches_today: d.searches, searches_cap: CAPS.searches, paused_until: paused },
  };
}

/** The last list page read, so the next part of the same page needs no second request (the worker may have been
 * stopped in between: then the page is fetched again, and splits the same way). */
let lastPage: { key: string; page: NonNullable<ReturnType<typeof P.listPage>>; bytes: number } | null = null;

export async function list(c: NativeCall): Promise<Out> {
  const i = inputOf(c);
  const category = P.categoryOf(i.category);
  if (!category) throw new ToolError(`category must be a directory category slug, e.g. ${P.CATEGORIES.slice(0, 5).join(", ")} (all: ${P.CATEGORIES.join(", ")})`);
  const token = i.page_token == null || i.page_token === "" ? null : String(i.page_token);
  if (token && token.length > 2000) throw new ToolError("page_token is too long");
  const part = i.part == null ? 0 : Number(i.part);
  if (!Number.isInteger(part) || part < 0 || part > 50) throw new ToolError("part must be a whole number from 0");
  const s = await onSite(c);
  const t0 = Date.now();
  const key = category + "|" + (token || "");
  let requests = 0;
  if (!lastPage || lastPage.key !== key || part === 0) {
    const r = await get(c, P.listPath(category, token));
    requests++;
    if (r.status === 404) throw new ToolError(`ChatGPT has no category "${category}" (404)`);
    if (r.status !== 200) throw new ToolError(`ChatGPT answered HTTP ${r.status} for category ${category}; try again later`);
    const page = P.listPage(r.json);
    if (!page) throw new ToolError(`ChatGPT's answer for category ${category} has no plugin list (its format changed?)`);
    lastPage = { key, page, bytes: r.size };
  }
  const { page, bytes } = lastPage;
  const parts = P.splitParts(page.plugins, P.MAX_PART);
  if (part >= parts.length) throw new ToolError(`this page has ${parts.length} part(s): part ${part} does not exist`);
  const [from, to] = parts[part];
  const more = part + 1 < parts.length;
  const data = {
    category, page_token: token, part, parts: parts.length, offset: from,
    ids: page.ids.slice(from, to), count: to - from, page_ids: page.ids, page_count: page.ids.length,
    next_page_token: page.next_page_token, plugins: page.plugins.slice(from, to), category_info: page.category,
    signed_in: s.signedIn, bytes, requests, ms: Date.now() - t0,
  };
  return {
    text: `${category}: ${page.ids.length} plugins on this page` + (parts.length > 1 ? `, entries ${from + 1}-${to} in this answer (part ${part + 1} of ${parts.length}${more ? `; the rest: call again with part: ${part + 1}` : ""})` : "") +
      (page.next_page_token ? "; next page: call again with page_token from the data." : "; last page."),
    data,
  };
}

export async function details(c: NativeCall): Promise<Out> {
  const i = inputOf(c);
  const { ids, bad } = P.idsOf(i.ids);
  if (bad.length) throw new ToolError(`not plugin ids: ${bad.slice(0, 3).join(", ")} (an id looks like plugin_asdk_app_6a78..., or give its chatgpt.com/plugins/<id> link)`);
  if (!ids.length) throw new ToolError("ids is empty: give up to " + P.MAX_DETAILS + " plugin ids");
  if (ids.length > P.MAX_DETAILS) throw new ToolError(`at most ${P.MAX_DETAILS} ids a call (given ${ids.length}): send the rest in another call`);
  const s = await onSite(c);
  const t0 = Date.now();
  const out: Record<string, unknown>[] = [];
  let size = 0, found = 0, missing = 0, failed = 0;
  for (const id of ids) {
    const r = await get(c, P.detailPath(id));
    if (r.status === 200 && r.json && typeof r.json === "object") {
      if (size + r.size > MAX_ANSWER) break;
      size += r.size; found++;
      out.push({ id, found: true, detail: r.json });
    } else if (r.status === 404) {
      missing++;
      out.push({ id, found: false, status: 404 });
    } else {
      failed++;
      out.push({ id, found: false, status: r.status, error: "ChatGPT answered HTTP " + r.status });
    }
    if (out.length % 10 === 0) c.progress(`${out.length} of ${ids.length} listings`);
  }
  const notRead = ids.slice(out.length);
  const names = out.filter((o) => o.found).slice(0, 5).map((o) => "- " + P.nameOf(o.detail) + " (" + o.id + ")");
  return {
    text: `${found} listings read, ${missing} not found (404)${failed ? ", " + failed + " failed" : ""}${notRead.length ? `; ${notRead.length} not read (answer size limit): ask again for not_read` : ""}.` + (names.length ? "\n" + names.join("\n") + (found > 5 ? "\n..." : "") : ""),
    data: { plugins: out, found, not_found: missing, failed, not_read: notRead, signed_in: s.signedIn, ms: Date.now() - t0 },
  };
}

export async function search(c: NativeCall): Promise<Out> {
  const i = inputOf(c);
  const q = String(i.query ?? "").replace(/\s+/g, " ").trim();
  if (!q) throw new ToolError("query is empty");
  if (q.length > 200) throw new ToolError("query is longer than 200 characters");
  const s = await onSite(c);
  if (!s.searchBox) throw new ToolError('no "Search plugins" box on chatgpt.com/plugins (the page changed, or is still loading); try again in a minute');
  await count("searches");
  const t0 = Date.now();
  const read = () => Tab.inPage(c.tabId, pageSearchRead, [], 15000);
  const before = await read();
  if (before.value === q) { // the same words again: clear the box first, so the new list can be told from the old one
    await Tab.inPage(c.tabId, pageSearchSet, [""], 15000);
    await sleep(900);
  }
  const startSig = P.idsFromHrefs(before.hrefs).join(",");
  const set = await Tab.inPage(c.tabId, pageSearchSet, [q], 15000);
  if (!set.ok) throw new ToolError('could not type into the "Search plugins" box: ' + (set.why || "unknown"));
  // the result links carry ?search=<words>; take those when the page uses them, else every plugin link once the list moved
  const mine = (hrefs: string[]) => {
    const tagged = hrefs.filter((h) => /[?&]search=/.test(h));
    const forQ = tagged.filter((h) => { try { return new URL(h, HOME).searchParams.get("search")?.replace(/\s+/g, " ").trim() === q; } catch { return false; } });
    return tagged.length ? forQ : hrefs;
  };
  let sig = "", since = Date.now(), ids: string[] = [], none = false, moved = false, settled = false;
  while (Date.now() - t0 < timing.searchWaitMs) {
    await sleep(timing.pollMs);
    const r = await read();
    const now = P.idsFromHrefs(mine(r.hrefs));
    const nowSig = now.join(",");
    if (nowSig !== startSig || r.none) moved = true;
    if (nowSig !== sig || r.none !== none) { sig = nowSig; ids = now; none = r.none; since = Date.now(); continue; }
    if (moved && (ids.length || none) && Date.now() - since >= timing.settleMs) { settled = true; break; }
  }
  const results = ids.slice(0, P.MAX_RESULTS);
  const note = settled ? undefined : moved ? "the list was still changing when the wait ended" : ids.length ? "the list did not change after typing (the same results as before, or the search did not run)" : "no results appeared";
  return {
    text: `${results.length} plugins for this search, in ChatGPT's order${note ? " (" + note + ")" : ""}.`,
    data: { query: q, ids: results, count: results.length, settled, note: note || null, signed_in: s.signedIn, ms: Date.now() - t0 },
  };
}
