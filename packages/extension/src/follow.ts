// "Deliver when ready" (docs/protocol.md, "Delivery"). A slow tool answers as soon as the site has the job. When the
// caller gave `deliver_to` and the tool's recipe has `follow`, this browser finishes the work by itself: it runs the
// recipe's poll tool until its data says `ready` (or `error`), runs the `then` tools (which hand files to
// <deliver_to>/<n>), and POSTs the outcome as JSON to deliver_to. Nothing goes through the Duo MCP server but one line for
// the activity log (never the link: it holds the receiver's key). The list lives in chrome.storage.local, so a stopped
// worker or a restarted browser carries on; the 1-minute alarm is the clock, with a faster loop for the first minutes.
import type { PackManifest, Recipe } from "@duomcp/recipe";
import { template } from "./template";
import { ToolError } from "./errors";

type StepOut = { tool: string; ok: boolean; text: string; data?: unknown };
interface Outcome { ok: boolean; text?: string; error?: string; data?: unknown; steps: StepOut[] }
export interface Item {
  id: string; // the id of the call that started it
  pack: string;
  tool: string;
  url: string;
  poll: { tool: string; args: unknown };
  then: { tool: string; args: unknown }[];
  started: number;
  next: number; // not before this time
  phase: "poll" | "then" | "report";
  step: number; // the next `then` tool
  fails: number; // in a row, in this phase
  last?: string; // why the last try did not count
  out?: Outcome;
}
export interface Deps {
  /** Run one of the pack's tools in this browser (not a call from the server: not counted against the daily runs). */
  run: (pack: string, tool: string, args: unknown) => Promise<{ text: string; data?: unknown }>;
  /** One line for the account's activity log. */
  report: (line: { id: string; pack: string; tool: string; ok: boolean; delivered: boolean; host: string; note: string }) => Promise<void>;
}

/** Tests shorten these. Poll every fastMs for the first fastForMs, then once a minute; give up waiting after maxAgeMs. */
export const timing = { fastMs: 10000, fastForMs: 180000, slowMs: 60000, maxAgeMs: 3600000, reportForMs: 6 * 3600000, thenTries: 10, postMs: 20000 };

/** https anywhere, or http on this computer (a program of the user's own beside the browser). */
export function checkUrl(raw: unknown): URL {
  let u: URL;
  try { u = new URL(String(raw || "")); } catch { throw new ToolError("deliver_to is not a link"); }
  const local = u.protocol === "http:" && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname);
  if (u.protocol !== "https:" && !local) throw new ToolError("deliver_to must be https (or http on this browser's own computer)");
  if (u.username || u.password || u.hash || String(raw).length > 2000 || /[{}]/.test(String(raw))) throw new ToolError("deliver_to must be a plain link (no user, #part or braces), 2000 characters at most");
  return u;
}
/** Where file number {n} goes: the link with /{n} added to its path, the query kept. */
export function filesUrl(raw: string): string {
  const u = checkUrl(raw);
  return u.origin + u.pathname.replace(/\/$/, "") + "/{n}" + u.search;
}

/** Before the tool runs: a bad link must not cost the site's work. Says whether this call asks for delivery. */
export function wanted(tool: Recipe, input: unknown): boolean {
  const to = input && typeof input === "object" ? (input as Record<string, unknown>).deliver_to : undefined;
  if (to == null || to === "") return false;
  if (!tool.follow) throw new ToolError(tool.id + " does not take deliver_to");
  checkUrl(to);
  return true;
}

/** The follow-up for a call that answered, from its recipe; args may use {{input.x}}, {{result.x}} (the answer's data)
 * and {{deliver.url}} / {{deliver.files}}. */
export function plan(pack: PackManifest, tool: Recipe, input: unknown, id: string, data: unknown, now: number): Item {
  const f = tool.follow!;
  const url = String((input as Record<string, unknown>).deliver_to);
  const ctx = { input: input ?? {}, steps: {}, roots: { result: data ?? {}, deliver: { url, files: filesUrl(url) } } };
  const one = (s: { tool: string; args?: unknown }) => {
    if (!pack.tools.some((t) => t.id === s.tool)) throw new Error("follow names a tool the pack does not have: " + s.tool);
    const args = template(s.args ?? {}, ctx) as Record<string, unknown>;
    // "{{result.job}}" alone becomes the value itself, so a missing one is not caught by the template: nothing is polled blind
    for (const [k, v] of Object.entries(args)) if (v == null) throw new Error("missing value for " + s.tool + "'s " + k + ": the answer cannot be followed");
    return { tool: s.tool, args };
  };
  return { id, pack: pack.id, tool: tool.id, url, poll: one(f.poll), then: (f.then || []).map(one), started: now, next: now, phase: "poll", step: 0, fails: 0 };
}

// ---- the list, one writer at a time ----
let chain: Promise<unknown> = Promise.resolve();
function withList<T>(fn: (list: Item[]) => { list?: Item[]; result?: T }): Promise<T> {
  const run = chain.then(async () => {
    const { follows } = await chrome.storage.local.get("follows");
    const out = fn(Array.isArray(follows) ? (follows as Item[]) : []);
    if (out.list) await chrome.storage.local.set({ follows: out.list });
    return out.result as T;
  });
  chain = run.catch(() => undefined);
  return run;
}
export const add = (item: Item) => withList((l) => ({ list: [...l.filter((x) => x.id !== item.id), item] }));
export const pending = () => withList<Item[]>((l) => ({ result: l }));
/** Milliseconds until the next item is due; null when there is none. */
export const nextIn = (now = Date.now()) => withList<number | null>((l) => ({ result: l.length ? Math.max(0, Math.min(...l.map((x) => x.next)) - now) : null }));

const msg = (e: unknown) => String(e && (e as Error).message ? (e as Error).message : e).slice(0, 300);
const later = (it: Item, now: number): Item => ({ ...it, next: now + (now - it.started < timing.fastForMs ? timing.fastMs : timing.slowMs) });

async function post(url: string, body: unknown): Promise<"ok" | "refused" | "retry"> {
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timing.postMs), cache: "no-store" });
    if (r.ok) return "ok";
    return r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429 ? "refused" : "retry";
  } catch {
    return "retry"; // offline, or the receiver does not allow a cross-origin POST
  }
}

/** One step for one item: the item to keep, or null when it is finished (delivered or given up). */
export async function advance(it: Item, deps: Deps, now = Date.now()): Promise<Item | null> {
  it = { ...it };
  if (it.phase === "poll") {
    if (now - it.started > timing.maxAgeMs) {
      it.out = { ok: false, error: "not ready after " + Math.round(timing.maxAgeMs / 60000) + " minutes" + (it.last ? " (last: " + it.last + ")" : ""), steps: [] };
      it.phase = "report"; it.fails = 0;
    } else {
      let r: { text: string; data?: unknown };
      try { r = await deps.run(it.pack, it.poll.tool, it.poll.args); } catch (e) { return later({ ...it, last: msg(e) }, now); }
      const d = (r.data || {}) as Record<string, unknown>;
      if (d.error) { it.out = { ok: false, error: String(d.error).slice(0, 500), text: r.text, data: r.data, steps: [] }; it.phase = "report"; it.fails = 0; }
      else if (d.ready === true) { it.out = { ok: true, text: r.text, data: r.data, steps: [] }; it.phase = "then"; it.step = 0; it.fails = 0; }
      else return later({ ...it, last: "" }, now);
    }
  }
  if (it.phase === "then") {
    const out: Outcome = { ...it.out!, steps: [...it.out!.steps] };
    it.out = out;
    while (it.step < it.then.length) {
      const s = it.then[it.step];
      try {
        const r = await deps.run(it.pack, s.tool, s.args);
        out.steps.push({ tool: s.tool, ok: true, text: r.text, data: r.data });
        it.step++; it.fails = 0;
      } catch (e) {
        it.fails++;
        // this step again in a minute: a receiver that restarts must not lose the files (the first live test gave up in 50 s)
        if (it.fails < timing.thenTries) return { ...it, last: msg(e), next: now + timing.slowMs };
        out.ok = false; out.error = s.tool + ": " + msg(e);
        out.steps.push({ tool: s.tool, ok: false, text: msg(e) });
        break;
      }
    }
    it.phase = "report"; it.fails = 0;
  }
  const out = it.out!;
  const host = (() => { try { return new URL(it.url).host; } catch { return ""; } })();
  const sent = await post(it.url, { delivery: it.id, pack: it.pack, tool: it.tool, ok: out.ok, text: out.text, error: out.error, data: out.data, steps: out.steps });
  const note = out.ok ? (out.steps.length ? out.steps[out.steps.length - 1].text : out.text || "ready") : out.error || "failed";
  if (sent === "ok") { await deps.report({ id: it.id, pack: it.pack, tool: it.tool, ok: out.ok, delivered: true, host, note }).catch(() => undefined); return null; }
  if (sent === "refused" || now - it.started > timing.reportForMs) {
    await deps.report({ id: it.id, pack: it.pack, tool: it.tool, ok: out.ok, delivered: false, host, note: sent === "refused" ? "the link refused the result" : "the link did not answer for " + Math.round(timing.reportForMs / 3600000) + " hours" }).catch(() => undefined);
    return null;
  }
  return later({ ...it, fails: it.fails + 1, last: "the link did not take the result" }, now);
}

let ticking: Promise<void> | null = null;
/** Every due item, one after another. Calls made while one runs share it. */
export function tick(deps: Deps): Promise<void> {
  if (!ticking) ticking = (async () => {
    for (const it of await pending()) {
      if (it.next > Date.now()) continue;
      const kept = await advance(it, deps).catch((e) => later({ ...it, last: msg(e) }, Date.now()));
      await withList((l) => ({ list: kept ? l.map((x) => (x.id === it.id ? kept : x)) : l.filter((x) => x.id !== it.id) }));
    }
  })().finally(() => { ticking = null; });
  return ticking;
}
