// The recorder: "watch" in watch -> synthesize -> lock (docs/recorder.md). While a person shows a task once on a site,
// it notes what they do and the requests the site's own pages make, turns every value into a token (recsan.ts), and on
// stop sends the trace to the server (POST /ext/trace). An LLM later compiles the trace into a pack's tools, offline;
// at run time no LLM is in the loop.
//  - Only a site this extension has a pack for (its domains are the pack's: rule 4), and only while recording: the page
//    scripts are registered at start and removed at stop.
//  - The Duo MCP tab is not recorded (its tools are not the person).
//  - Passwords and card fields are never read; values never leave the browser, only their tokens.
import * as Cfg from "./config";
import * as Packs from "./packs";
import * as Tab from "./tab";
import { request } from "./conn";
import { Tokens, traceEvent } from "./recsan";
import { ToolError } from "./errors";

const MAX_EVENTS = 3000;
const MAX_BYTES = 3_000_000; // the server takes 4 MB (Vercel: 4.5 MB a request)
const MAX_MINUTES = 60;
const SCRIPTS = ["duo-rec-main", "duo-rec"];

interface State { site: string; started: number; events: Record<string, unknown>[]; bytes: number; dropped: number; tabs: number[]; tokens: Tokens; note: string }
let rec: State | null = null;
let loaded = false;

async function load(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const { duoRec } = (await chrome.storage.session.get("duoRec").catch(() => ({}))) as any;
  if (duoRec && duoRec.site) rec = { ...duoRec, tokens: Tokens.load(duoRec.tokens) };
}
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function save(now = false): Promise<void> | void {
  const go = () => chrome.storage.session.set({ duoRec: rec ? { ...rec, tokens: rec.tokens.dump() } : null }).catch(() => undefined);
  if (now) { if (saveTimer) clearTimeout(saveTimer); saveTimer = null; return go(); }
  if (!saveTimer) saveTimer = setTimeout(() => { saveTimer = null; go(); }, 1500);
}

const matchesOf = (domains: string[]) => domains.map((d) => "https://" + d + "/*");

export async function status(): Promise<{ recording: boolean; site?: string; events?: number; minutes?: number }> {
  await load();
  return rec ? { recording: true, site: rec.site, events: rec.events.length, minutes: Math.round((Date.now() - rec.started) / 60000) } : { recording: false };
}

export async function start(site: string, note = ""): Promise<{ text: string; data: unknown }> {
  await load();
  const pack = Packs.get(site);
  if (!pack) throw new ToolError(`this browser has no site "${site}" to record (sites: ${Packs.all().map((p) => p.id).join(", ")})`);
  if (rec) throw new ToolError(`already recording ${rec.site} (${rec.events.length} events): stop it first`);
  rec = { site, started: Date.now(), events: [], bytes: 0, dropped: 0, tabs: [], tokens: new Tokens(), note: note.slice(0, 300) };
  await save(true);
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
  return { text: `Recording ${pack.name} in this browser (${tabs} open ${tabs === 1 ? "tab" : "tabs"} of it; new ones too). Do the task once, then stop the recording.`, data: { recording: true, site, open_tabs: tabs } };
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
  const e = { ...base, ...out };
  rec.bytes += JSON.stringify(e).length;
  rec.events.push(e);
  save();
}
/** Stop, and send the trace to the server. Returns its id; the trace itself stays on the server (30 days). */
export async function stop(acct: Cfg.Account | null, keep = true): Promise<{ text: string; data: unknown }> {
  await load();
  if (!rec) throw new ToolError("nothing is being recorded");
  const r = rec;
  rec = null;
  await save(true);
  await chrome.scripting.unregisterContentScripts({ ids: SCRIPTS }).catch(() => undefined);
  for (const id of r.tabs) await chrome.tabs.sendMessage(id, { op: "rec-stop" }).catch(() => undefined);
  const counts: Record<string, number> = {};
  const rpcs: Record<string, number> = {};
  for (const e of r.events) {
    counts[e.t as string] = (counts[e.t as string] || 0) + 1;
    for (const c of ((e.calls as any[]) || [])) rpcs[c.rpc] = (rpcs[c.rpc] || 0) + 1;
  }
  const summary = `${r.events.length} events in ${Math.max(1, Math.round((Date.now() - r.started) / 60000))} min: ` + Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ") + (Object.keys(rpcs).length ? `; requests by RPC: ` + Object.entries(rpcs).map(([k, v]) => `${k}×${v}`).join(", ") : "") + (r.dropped ? `; ${r.dropped} events over the limits were not kept` : "");
  if (!keep) return { text: "Recording discarded. " + summary, data: { discarded: true } };
  if (!acct) throw new ToolError("this browser is not linked to a Duo MCP account, so the trace cannot be sent");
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
