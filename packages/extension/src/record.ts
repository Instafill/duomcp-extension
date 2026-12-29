// The recorder: "watch" in watch -> synthesize -> lock (docs/recorder.md). While a person shows a task once on a site,
// it notes what they do and the requests the site's own pages make, turns every value into a token (recsan.ts), and on
// sends the trace to the server while it runs (0.8: opened at start, events in batches every few seconds, closed at
// stop; the admin wall's recorder page watches it live). A server without that takes the whole trace at stop
// (POST /ext/trace). An LLM later compiles the trace into a pack's tools, offline; at run time no LLM is in the loop.
//  - The icon says REC while a recording runs, in every tab: a person always sees that this browser is recording.
//  - Only a site this extension has a pack for (its domains are the pack's: rule 4), and only while recording: the page
//    scripts are registered at start and removed at stop.
//  - The Duo MCP tab is not recorded (its tools are not the person).
//  - Passwords and card fields are never read; values never leave the browser, only their tokens.
import * as Cfg from "./config";
import * as Packs from "./packs";
import * as Tab from "./tab";
import { request } from "./conn";
import { Tokens, traceEvent } from "./recsan";
import { timesOf } from "./record-times";
import { ToolError } from "./errors";

const MAX_EVENTS = 3000;
const MAX_BYTES = 3_000_000; // the server takes 4 MB (Vercel: 4.5 MB a request)
const MAX_MINUTES = 60;
const SCRIPTS = ["duo-rec-main", "duo-rec"];

interface State { site: string; started: number; events: Record<string, unknown>[]; bytes: number; dropped: number; tabs: number[]; tokens: Tokens; note: string; trace?: string; sent: number; seq: number }
const FLUSH_MS = 3000;
let rec: State | null = null;
let loaded = false;

async function load(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const { duoRec } = (await chrome.storage.session.get("duoRec").catch(() => ({}))) as any;
  if (duoRec && duoRec.site) { rec = { sent: 0, seq: 0, ...duoRec, tokens: Tokens.load(duoRec.tokens) }; badge(true); }
}

/** REC on the icon while recording (all tabs), nothing otherwise. */
function badge(on: boolean): void {
  chrome.action.setBadgeText({ text: on ? "REC" : "" }).catch(() => undefined);
  if (on) chrome.action.setBadgeBackgroundColor({ color: "#d93025" }).catch(() => undefined);
  chrome.action.setTitle({ title: on ? "Duo MCP: recording " + (rec ? rec.site : "") : "Duo MCP" }).catch(() => undefined);
}

/** Send the events not sent yet as one numbered batch. A batch that fails is sent again at the next flush (the server
 * keeps a seq once). */
let flushing: Promise<void> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
function flushSoon(): void {
  if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = null; flush().catch(() => undefined); }, FLUSH_MS);
}
async function flush(): Promise<void> {
  if (flushing) return flushing;
  flushing = (async () => {
    const r = rec;
    if (!r || !r.trace || r.sent >= r.events.length) return;
    const acct = await Cfg.getAccount();
    if (!acct) return;
    const upto = Math.min(r.events.length, r.sent + 400);
    try {
      await request(acct, "/ext/trace/" + r.trace + "/append", { seq: r.seq, events: r.events.slice(r.sent, upto), values: r.tokens.table() }, 30000);
      if (rec === r) { r.sent = upto; r.seq++; save(); }
    } catch { /* tried again at the next flush */ }
  })().finally(() => { flushing = null; });
  return flushing;
}
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function save(now = false): Promise<void> | void {
  const go = () => chrome.storage.session.set({ duoRec: rec ? { ...rec, tokens: rec.tokens.dump() } : null }).catch(() => undefined);
  if (now) { if (saveTimer) clearTimeout(saveTimer); saveTimer = null; return go(); }
  if (!saveTimer) saveTimer = setTimeout(() => { saveTimer = null; go(); }, 1500);
}

const matchesOf = (domains: string[]) => domains.map((d) => "https://" + d + "/*");

export async function status(): Promise<{ recording: boolean; site?: string; events?: number; sent?: number; minutes?: number; trace?: string | null }> {
  await load();
  return rec ? { recording: true, site: rec.site, events: rec.events.length, sent: rec.sent, minutes: Math.round((Date.now() - rec.started) / 60000), trace: rec.trace || null } : { recording: false };
}

export async function start(site: string, note = ""): Promise<{ text: string; data: unknown }> {
  await load();
  const pack = Packs.get(site);
  if (!pack) throw new ToolError(`this browser has no site "${site}" to record (sites: ${Packs.all().map((p) => p.id).join(", ")})`);
  if (rec) throw new ToolError(`already recording ${rec.site} (${rec.events.length} events): stop it first`);
  rec = { site, started: Date.now(), events: [], bytes: 0, dropped: 0, tabs: [], tokens: new Tokens(), note: note.slice(0, 300), sent: 0, seq: 0 };
  // open the trace on the server, so it can be watched while it runs; an older server takes it whole at stop
  const acct = await Cfg.getAccount();
  if (acct) { try { const o = await request(acct, "/ext/trace/open", { site, note: rec.note, version: Cfg.version() }, 20000); if (o && o.id) rec.trace = String(o.id); } catch { /* whole at stop */ } }
  await save(true);
  badge(true);
  const matches = matchesOf(pack.domains);
  await chrome.scripting.unregisterContentScripts({ ids: SCRIPTS }).catch(() => undefined);
  await chrome.scripting.registerContentScripts([
    { id: "duo-rec-main", matches, js: ["rec-main.js"], world: "MAIN" as any, runAt: "document_start", persistAcrossSessions: false },
    { id: "duo-rec", matches, js: ["rec.js"], runAt: "document_start", persistAcrossSessions: false },
  ]);
  // the site's tabs that are open already (not the Duo MCP tab)
  const duo = await Tab.duoTabId();
  let tabs = 0;
  for (const t of await chrome.tabs.query({ url: matches })) {
    if (t.id == null || t.id === duo) continue;
    await chrome.scripting.executeScript({ target: { tabId: t.id }, world: "MAIN" as any, files: ["rec-main.js"] }).catch(() => undefined);
    await chrome.scripting.executeScript({ target: { tabId: t.id }, files: ["rec.js"] }).catch(() => undefined);
    tabs++;
  }
  return { text: `Recording ${pack.name} in this browser (${tabs} open ${tabs === 1 ? "tab" : "tabs"} of it; new ones too)${rec.trace ? ", trace " + rec.trace + " (watched live on the admin wall)" : ""}. Do the task once, then stop the recording.` + (tabs ? " Reload an open tab to record its requests in full." : ""), data: { recording: true, site, open_tabs: tabs, trace: rec.trace || null } };
}

/** One event from a recorded page: kept as its sanitized form only. */
export async function onEvent(ev: any, sender: chrome.runtime.MessageSender): Promise<void> {
  await load();
  if (!rec || !ev || typeof ev !== "object" || sender.tab?.id == null) return;
  const pack = Packs.get(rec.site);
  if (!pack || Packs.packOfUrl(sender.url)?.id !== pack.id) return;
  if (sender.tab.id === (await Tab.duoTabId())) return;
  if (Date.now() - rec.started > MAX_MINUTES * 60000 || rec.events.length >= MAX_EVENTS || rec.bytes >= MAX_BYTES) { rec.dropped++; save(); return; }
  let tab = rec.tabs.indexOf(sender.tab.id);
  if (tab < 0) { rec.tabs.push(sender.tab.id); tab = rec.tabs.length - 1; }
  const T = rec.tokens;
  const base = { i: rec.events.length, ms: Date.now() - rec.started, tab };
  const out = traceEvent(ev, T, pack.domains);
  if (!out) return;
  timesOf(ev, out, base, rec.started);
  const e = { ...base, ...out };
  rec.bytes += JSON.stringify(e).length;
  rec.events.push(e);
  save();
  if (rec.trace) { if (rec.events.length - rec.sent >= 100) flush().catch(() => undefined); else flushSoon(); }
}
/** Stop, and send the trace to the server. Returns its id; the trace itself stays on the server (30 days). */
export async function stop(acct: Cfg.Account | null, keep = true): Promise<{ text: string; data: unknown }> {
  await load();
  if (!rec) throw new ToolError("nothing is being recorded");
  const r = rec;
  if (r.trace) { if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; } await flush().catch(() => undefined); if (r.sent < r.events.length) await flush().catch(() => undefined); }
  rec = null;
  await save(true);
  badge(false);
  await chrome.scripting.unregisterContentScripts({ ids: SCRIPTS }).catch(() => undefined);
  for (const id of r.tabs) await chrome.tabs.sendMessage(id, { op: "rec-stop" }).catch(() => undefined);
  const counts: Record<string, number> = {};
  const rpcs: Record<string, number> = {};
  for (const e of r.events) {
    counts[e.t as string] = (counts[e.t as string] || 0) + 1;
    for (const c of ((e.calls as any[]) || [])) rpcs[c.rpc] = (rpcs[c.rpc] || 0) + 1;
  }
  const summary = `${r.events.length} events in ${Math.max(1, Math.round((Date.now() - r.started) / 60000))} min: ` + Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ") + (Object.keys(rpcs).length ? `; requests by RPC: ` + Object.entries(rpcs).map(([k, v]) => `${k}×${v}`).join(", ") : "") + (r.dropped ? `; ${r.dropped} events over the limits were not kept` : "");
  if (!keep) {
    if (r.trace && acct) await request(acct, "/ext/trace/" + r.trace + "/close", { status: "discarded" }, 20000).catch(() => undefined);
    return { text: "Recording discarded. " + summary, data: { discarded: true } };
  }
  if (!acct) throw new ToolError("this browser is not linked to a Duo MCP account, so the trace cannot be sent");
  // a live trace: all batches sent, close it; one that could not be sent in full goes whole, as before
  if (r.trace && r.sent >= r.events.length) {
    try {
      await request(acct, "/ext/trace/" + r.trace + "/close", { status: "done" }, 20000);
      return { text: `Recorded ${r.site}: ${summary}. Trace ${r.trace} (kept 30 days): duo_trace reads it.`, data: { trace: r.trace, site: r.site, counts, rpcs, events: r.events.length } };
    } catch { /* whole, below */ }
  }
  if (r.trace) await request(acct, "/ext/trace/" + r.trace + "/close", { status: "discarded" }, 20000).catch(() => undefined); // the half-sent live copy
  const trace = { site: r.site, version: Cfg.version(), started: new Date(r.started).toISOString(), ended: new Date().toISOString(), note: r.note, counts, rpcs, dropped: r.dropped, values: r.tokens.table(), events: r.events };
  const res = await request(acct, "/ext/trace", trace, 60000);
  return { text: `Recorded ${r.site}: ${summary}. Trace ${res.id} (kept 30 days): duo_trace reads it.`, data: { trace: res.id, site: r.site, counts, rpcs, events: r.events.length } };
}

/** duo_record's actions, from the agent through the server. */
export async function command(acct: Cfg.Account, args: Record<string, unknown>): Promise<{ text: string; data: unknown }> {
  const action = String(args.action || "status");
  if (action === "start") return start(String(args.site || ""), String(args.note || ""));
  if (action === "stop") return stop(acct, true);
  if (action === "discard") return stop(acct, false);
  const s = await status();
  return { text: s.recording ? `Recording ${s.site}: ${s.events} events in ${s.minutes} min.` : "Not recording.", data: s };
}

