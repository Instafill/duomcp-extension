// The line to the Duo MCP server (docs/protocol.md, "The live connection"; docs/push.md). The server runs on Vercel and
// cannot hold a connection, so:
//  - POST /ext/hello, then POST /ext/poll (answered at once). With calls: poll again at once.
//  - With Web Push (hello returned a pushKey): the server pushes when a call is waiting; the push starts the service
//    worker, which polls at once. While idle nothing keeps the worker awake; a 1-minute chrome.alarms alarm is the
//    backup poll (the server says retryAfterMs 60000).
//  - Without push: poll every retryAfterMs (3 s), keeping the worker awake with a cheap extension API call every 20 s.
//  - "Deliver when ready" (follow.ts): follow() works through the list; POST /ext/delivered writes its log line.
// Every request carries the device token; a 401 forgets it. /ext/result and /ext/progress answer calls; downloaded
// photos come from GET /ext/file/<id> (files.ts).
import type { PackManifest } from "@duomcp/recipe";
import * as Cfg from "./config";
import * as Packs from "./packs";
import * as Interp from "./interp";
import * as Follow from "./follow";
import * as Rec from "./record";
import { INTERPRETER } from "./template";

export type State = "unpaired" | "connecting" | "connected" | "offline";
let state: State = "offline";
let lastError = "";
let lastOk = 0;
let gen = 0; // bumped to stop a running loop
let running = false;
let packsRev = "";
let helloDone = false;
let pushOn = false; // a push subscription is registered with the server
let nextPollAt = 0; // with push: when the backup poll is due
let lastResub = 0;
/** New each time this worker starts: the server closes the calls an earlier worker took and never answered. */
const BOOT = Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
let queue: Promise<unknown> = Promise.resolve(); // one call at a time: there is one Duo MCP tab

const POLL_TIMEOUT_MS = 15000; // the server answers a poll at once
export const timing = { doneShownMs: 5000, keepaliveMs: 20000, pushHoldMs: 60000, callCapMs: 25 * 60000, localCapMs: 5 * 60000, followMinMs: 1000 }; // tests shorten these
/** Wait before the next poll after an empty answer: the server's retryAfterMs (default 3000), kept within 1-60 s. */
export const pollWait = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && v != null ? Math.min(60000, Math.max(1000, n)) : 3000; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sw = () => (globalThis as any).self?.registration as ServiceWorkerRegistration | undefined;

/** Connected = the last poll succeeded recently (60 s polling every 3 s, 150 s with push and a 60 s backup poll). */
export const status = () => ({
  state: state === "connected" && Date.now() - lastOk > (pushOn ? 150000 : 60000) ? ("offline" as State) : state,
  lastError,
  push: pushOn,
});

/** What survives a stopped service worker until the browser closes (chrome.storage.session). */
async function saveSession() { await chrome.storage.session?.set({ conn: { packsRev, helloDone, pushOn, lastOk, nextPollAt, state } }).catch(() => undefined); }
export async function restore(): Promise<void> {
  const r = await chrome.storage.session?.get("conn").catch(() => null);
  const c = r && (r as any).conn;
  if (!c) return;
  packsRev = String(c.packsRev || ""); helloDone = !!c.helloDone; pushOn = !!c.pushOn; lastOk = Number(c.lastOk) || 0; nextPollAt = Number(c.nextPollAt) || 0;
  if (c.state === "connected") state = "connected";
}

// ---- keeping the worker awake: only while the 3 s loop runs (no push) or a call is running ----
let holds = 0;
let keepTimer: ReturnType<typeof setInterval> | null = null;
function hold() {
  if (holds++ === 0) keepTimer = setInterval(() => { chrome.runtime.getPlatformInfo().catch(() => undefined); }, timing.keepaliveMs);
}
function release() {
  if (holds > 0 && --holds === 0 && keepTimer) { clearInterval(keepTimer); keepTimer = null; }
}
export const keepaliveActive = () => holds > 0;

class Unauthorized extends Error {}

/** A request to the server with this browser's token (the recorder sends its trace with it). */
export const request = (acct: Cfg.Account, path: string, body?: unknown, timeoutMs?: number) => call(acct, path, body, timeoutMs);
async function call(acct: Cfg.Account, path: string, body?: unknown, timeoutMs = 20000): Promise<any> {
  const r = await fetch(acct.base + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: "Bearer " + acct.token, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if (r.status === 401) throw new Unauthorized("this browser was disconnected from the account");
  if (!r.ok) { const j: any = await r.json().catch(() => ({})); throw new Error(j.error || path + " answered " + r.status); }
  return r.json();
}

// ---- push subscription ----
function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64url.length + 3) % 4));
  const u = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}

/** Subscribe (silent first, visible when the browser refuses silent pushes: Edge) and register it with the server. */
export async function ensurePush(acct: Cfg.Account, pushKey: string | undefined): Promise<boolean> {
  const reg = sw();
  if (!pushKey || !reg || !reg.pushManager) { pushOn = false; return false; }
  const saved = (await chrome.storage.local.get(["pushKey", "pushVisible"])) as { pushKey?: string; pushVisible?: boolean };
  let sub = await reg.pushManager.getSubscription();
  if (sub && saved.pushKey !== pushKey) { await sub.unsubscribe().catch(() => undefined); sub = null; } // the server's key changed
  let visible = !!saved.pushVisible;
  if (!sub) {
    const applicationServerKey = keyBytes(pushKey);
    try {
      sub = await reg.pushManager.subscribe({ userVisibleOnly: false, applicationServerKey });
      visible = false;
    } catch {
      try {
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
        visible = true;
      } catch (e: any) {
        pushOn = false;
        lastError = "push not available (" + String(e && e.message ? e.message : e).slice(0, 80) + "): polling every 3 s";
        return false;
      }
    }
    await chrome.storage.local.set({ pushKey, pushVisible: visible });
  }
  const r = await call(acct, "/ext/push", { sub: sub.toJSON(), visible }); // once per hello: also covers a changed endpoint
  pushOn = true;
  nextPollAt = Date.now() + pollWait(r && r.retryAfterMs != null ? r.retryAfterMs : 60000);
  return true;
}

/** pushsubscriptionchange: the browser replaced or dropped the subscription. */
export async function resubscribe(): Promise<void> {
  const acct = await Cfg.getAccount();
  if (!acct) return;
  const { pushKey } = (await chrome.storage.local.get("pushKey")) as { pushKey?: string };
  try { await ensurePush(acct, pushKey); } catch { pushOn = false; }
  await saveSession();
}

// ---- one round: hello when needed, then one poll ----
async function hello(acct: Cfg.Account): Promise<void> {
  const r = await call(acct, "/ext/hello", { version: Cfg.version(), interpreter: String(INTERPRETER), packs: Packs.bundledIds(), serves: await Cfg.getServes(), boot: BOOT });
  if (r.email) await chrome.storage.local.set({ email: String(r.email) });
  Packs.apply(Array.isArray(r.packs) ? (r.packs as PackManifest[]) : []);
  packsRev = String(r.packsRev ?? "");
  helloDone = true;
  try { await ensurePush(acct, r.pushKey ? String(r.pushKey) : undefined); } catch { pushOn = false; }
}

type Done = { ok: boolean; first: string };
/** Poll once; the calls it hands out are queued and their outcomes returned when they finish. */
async function round(acct: Cfg.Account): Promise<{ calls: number; wait: number; outcomes: Promise<Done[]> }> {
  if (!helloDone) await hello(acct);
  const r = await call(acct, "/ext/poll", { packs: Packs.bundledIds(), packsRev }, POLL_TIMEOUT_MS);
  lastOk = Date.now(); state = "connected"; lastError = pushOn || !lastError.startsWith("push") ? "" : lastError;
  if (r.packsRev != null && String(r.packsRev) !== packsRev) helloDone = false; // a site was turned on or off
  // The server answers 3 s instead of 60 s when it has no push subscription for us (it drops one the push service
  // answered 404/410). Take a fresh subscription and register it, at most once every 5 minutes.
  if (pushOn && r.retryAfterMs != null && Number(r.retryAfterMs) < 30000 && Date.now() - lastResub > 300000) {
    lastResub = Date.now();
    const old = await sw()?.pushManager?.getSubscription().catch(() => null);
    if (old) await old.unsubscribe().catch(() => undefined);
    helloDone = false;
  }
  const calls = Array.isArray(r.calls) ? r.calls : [];
  const outs = calls.map((c: any) => { const p = queue.then(() => handleCall(acct, c)); queue = p.catch(() => undefined); return p as Promise<Done>; });
  const wait = pollWait(r.retryAfterMs);
  if (pushOn) nextPollAt = Date.now() + wait;
  await saveSession();
  return { calls: calls.length, wait, outcomes: Promise.all(outs) };
}

/** Start the poll loop if it is not running (the alarm, startup, after pairing, after a push). */
export function connect(): void {
  if (running) return;
  running = true;
  const my = ++gen;
  loop(my).finally(() => { if (gen === my) running = false; });
}

/** The 1-minute alarm: with push only poll when the backup poll is due; without push restart the loop. */
export function onAlarm(): void {
  if (pushOn && helloDone && Date.now() < nextPollAt - 15000) return;
  connect();
}

async function loop(my: number): Promise<void> {
  let backoff = 2000;
  let held = false;
  try {
    while (gen === my) {
      const acct = await Cfg.getAccount();
      if (!acct) { state = "unpaired"; return; }
      if (state !== "connected") state = "connecting";
      try {
        const r = await round(acct);
        if (gen !== my) return;
        backoff = 2000;
        if (r.calls || !helloDone) continue; // with calls (or a site change): again at once
        if (pushOn) return; // idle with push: the next push or the 1-minute alarm wakes us
        if (!held) { hold(); held = true; } // 3 s polling: keep the worker awake between polls
        await sleep(r.wait);
      } catch (e: any) {
        if (gen !== my) return; // stopped (re-paired or disconnected) while this request was out
        if (e instanceof Unauthorized) { await Cfg.forget(); state = "unpaired"; lastError = e.message; helloDone = false; pushOn = false; await saveSession(); return; }
        state = "offline";
        lastError = e && e.name === "TimeoutError" ? "the server did not answer" : "could not reach " + acct.base;
        helloDone = false;
        await sleep(backoff + Math.floor(Math.random() * 500));
        backoff = Math.min(backoff * 2, 60000);
      }
    }
  } finally {
    if (held) release();
  }
}

export function disconnect(unpaired = false): void {
  lastResub = 0;
  gen++; running = false; helloDone = false; packsRev = ""; pushOn = false;
  state = unpaired ? "unpaired" : "offline";
  saveSession();
}

// ---- a push: poll now, run what it hands out, show/close the notification when the subscription is visible ----
export async function onPush(payload: { kind?: string; tool?: string } | null): Promise<void> {
  const acct = await Cfg.getAccount();
  if (!acct) return;
  const { pushVisible } = (await chrome.storage.local.get("pushVisible")) as { pushVisible?: boolean };
  const reg = sw();
  const visible = !!pushVisible && !!reg;
  const tag = "duo-job";
  if (visible) await reg!.showNotification("Duo MCP", { body: "Working on " + (payload && payload.tool ? payload.tool : "a task"), tag, icon: "icons/icon128.png", silent: true }).catch(() => undefined);
  let outcomes: Done[] = [];
  let calls = 0;
  try {
    const r = await round(acct);
    calls = r.calls;
    // The push event is not held open for the whole call: Edge stopped the worker about 3 minutes into a Midjourney
    // call that waited for its pictures (2026-12-22). After PUSH_HOLD_MS the call carries on under hold() (the keepalive),
    // and its end closes the notification (handleCall).
    const capped = await Promise.race([r.outcomes, sleep(timing.pushHoldMs).then(() => null)]);
    if (capped) outcomes = capped;
  } catch (e: any) {
    if (e instanceof Unauthorized) { await Cfg.forget(); state = "unpaired"; pushOn = false; }
  }
  if (visible) {
    const close = async () => { for (const n of await reg!.getNotifications({ tag }).catch(() => [] as Notification[])) n.close(); };
    if (outcomes.length) {
      const last = outcomes[outcomes.length - 1];
      await reg!.showNotification("Duo MCP", { body: (last.ok ? "Done: " : "Failed: ") + last.first, tag, icon: "icons/icon128.png", silent: true }).catch(() => undefined);
      await sleep(timing.doneShownMs);
    }
    await close();
  }
  if (calls || !helloDone) connect(); // more calls may be waiting, or a hello (site change, new subscription) is due
}

async function handleCall(acct: Cfg.Account, m: { id: string; pack: string; tool: string; args: unknown }): Promise<Done> {
  const id = String(m.id || "");
  const answer = async (body: { ok: boolean; text?: string; error?: string; data?: unknown; images?: string[] }): Promise<Done> => {
    await call(acct, "/ext/result", { id, ...body }).catch(() => undefined);
    return { ok: body.ok, first: String((body.ok ? body.text : body.error) || "").split("\n")[0].slice(0, 120) };
  };
  // the recorder's commands (duo_record): not a site tool, nothing runs in the Duo MCP tab
  if (m.pack === "duo" && m.tool === "duo_record") {
    try { const r = await Rec.command(acct, (m.args || {}) as Record<string, unknown>); return answer({ ok: true, text: r.text, data: r.data }); }
    catch (e: any) { return answer({ ok: false, error: String(e && e.message ? e.message : e).slice(0, 2000) }); }
  }
  const found = Packs.findTool(String(m.pack), String(m.tool));
  if (!found) return answer({ ok: false, error: "this browser has no tool " + m.tool + " (update the Duo MCP extension)" });
  if (!Packs.isEnabled(found.pack.id)) return answer({ ok: false, error: found.pack.name + " is turned off for this account" });
  let lastProgress = 0;
  const progress = (text: string) => {
    const now = Date.now();
    if (now - lastProgress < 2000) return;
    lastProgress = now;
    call(acct, "/ext/progress", { id, text: String(text).slice(0, 200) }).catch(() => undefined);
  };
  hold(); // a call can take minutes (the site's page-load gap): the worker must not sleep meanwhile
  // remembered until it ends: if the worker is stopped mid-call, the next start reports it instead of losing it silently
  await chrome.storage.session?.set({ duoRunning: { id, tool: String(m.tool), started: Date.now() } }).catch(() => undefined);
  try {
    // no call holds the browser for ever: the extension runs one call at a time, so a stuck one would block every later
    // call (2026-12-22: a script sent to a sleeping tab never came back). The longest real calls (a listing with ten
    // photos at Etsy's pace, a Midjourney job waited for) stay well under this.
    let capTimer: ReturnType<typeof setTimeout> | undefined;
    const cap = new Promise<never>((_, reject) => { capTimer = setTimeout(() => reject(new Error("TIMEOUT: the call did not finish in " + Math.round(timing.callCapMs / 60000) + " minutes and was given up; check the site before trying again")), timing.callCapMs); });
    const deliver = Follow.wanted(found.tool, m.args); // a bad link is refused before the site does any work
    const r = await Promise.race([Interp.run(found.pack, found.tool, m.args, progress), cap]).finally(() => clearTimeout(capTimer));
    if (!deliver) return await answer({ ok: true, text: r.text, data: r.data, images: r.images });
    const data = r.data && typeof r.data === "object" ? (r.data as Record<string, unknown>) : {};
    try {
      await Follow.add(Follow.plan(found.pack, found.tool, m.args, id, r.data, Date.now()));
    } catch (e: any) {
      return await answer({ ok: true, text: r.text + "\nNot taken on for delivery (" + String(e?.message || e).slice(0, 120) + "): poll for the result instead.", data: { ...data, delivery: "not scheduled" } });
    }
    setTimeout(() => { follow(); }, 0);
    return await answer({ ok: true, text: r.text + "\nDuo MCP delivers the result to " + Follow.checkUrl((m.args as any).deliver_to).host + " when it is ready: no need to poll.", data: { ...data, delivery: "scheduled" } });
  } catch (e: any) {
    return await answer({ ok: false, error: String(e && e.message ? e.message : e).slice(0, 4000) });
  } finally {
    release();
    await chrome.storage.session?.remove("duoRunning").catch(() => undefined);
    // a long call outlives its push event: close the "Working on" notification here too
    for (const n of await sw()?.getNotifications({ tag: "duo-job" }).catch(() => [] as Notification[]) || []) n.close();
  }
}

// ---- "deliver when ready": the list in follow.ts, worked through here because a poll uses the one Duo MCP tab ----
async function runLocal(packId: string, toolId: string, args: unknown): Promise<Interp.Result> {
  const found = Packs.findTool(packId, toolId);
  if (!found) throw new Error("this browser has no tool " + toolId);
  if (!Packs.isEnabled(packId)) throw new Error(found.pack.name + " is turned off for this account");
  let t: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<never>((_, reject) => { t = setTimeout(() => reject(new Error("TIMEOUT: no answer in 5 minutes")), timing.localCapMs); });
  return Promise.race([Interp.run(found.pack, found.tool, args, () => undefined, { internal: true }), cap]).finally(() => clearTimeout(t));
}
let following = false;
/** The 1-minute alarm, each worker start and each call that asked for delivery. While something is due within 30 s the
 * worker stays awake and loops; later items wait for the alarm. */
export async function follow(): Promise<void> {
  if (following) return;
  following = true;
  let held = false;
  try {
    const acct = await Cfg.getAccount();
    if (!acct || (await Follow.nextIn()) == null) return;
    hold(); held = true;
    const deps: Follow.Deps = {
      run: (pack, tool, args) => { const p = queue.then(() => runLocal(pack, tool, args)); queue = p.catch(() => undefined); return p; },
      report: (line) => call(acct, "/ext/delivered", line).then(() => undefined),
    };
    for (;;) {
      await Follow.tick(deps);
      const wait = await Follow.nextIn();
      if (wait == null || wait > 30000) return;
      await sleep(Math.max(timing.followMinMs, wait));
    }
  } catch {
    // the alarm tries again
  } finally {
    following = false;
    if (held) release();
  }
}

/** At worker start: a call that was running when the worker stopped is answered as interrupted, never left hanging. */
export async function reportInterrupted(): Promise<void> {
  const acct = await Cfg.getAccount();
  const got: any = await chrome.storage.session?.get("duoRunning").catch(() => ({}));
  const r = got && got.duoRunning;
  if (!acct || !r || !r.id) return;
  await chrome.storage.session?.remove("duoRunning").catch(() => undefined);
  const mins = Math.max(1, Math.round((Date.now() - Number(r.started || Date.now())) / 60000));
  await call(acct, "/ext/result", { id: r.id, ok: false, error: "INTERRUPTED: the browser stopped Duo MCP's background worker while it was working on " + r.tool + " (started about " + mins + " min ago). It may or may not have finished: check the site before trying again." }).catch(() => undefined);
}

/** POST /api/pair with the one-time code from the /connect page; stores the device token and starts polling. */
export async function pair(base: string, code: string): Promise<{ email: string }> {
  if (!Cfg.ALLOWED_BASES.includes(base)) throw new Error("pairing is only accepted from " + Cfg.ALLOWED_BASES.join(" or "));
  if (!/^[A-Za-z0-9-]{4,32}$/.test(code)) throw new Error("bad pairing code");
  const r = await fetch(base + "/api/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, name: Cfg.deviceName(), version: Cfg.version() }) });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.token) throw new Error(j.error || "pairing failed (" + r.status + ")");
  disconnect();
  await chrome.storage.local.set({ base });
  // A link made for one browser can name the sites it serves; it becomes this browser's own choice (settings page).
  if (Array.isArray(j.serves) && j.serves.length) await Cfg.setServes(j.serves.map(String));
  await Cfg.setAccount(String(j.token), String(j.email || ""));
  connect();
  return { email: String(j.email || "") };
}

/** Link a browser nobody can click in (a shop browser on a server, where driving the page over CDP makes Etsy's bot check
 * fire: docs/kc-local.md). The operator puts a one-time connect link (https://duomcp.com/link/<code>, or the bare code) in
 * `pair.txt` in the extension's folder; while the browser is unpaired, each start and the 1-minute alarm try it once. */
export async function pairFromFile(): Promise<void> {
  if (await Cfg.getAccount()) return;
  let text = "";
  try { const r = await fetch(chrome.runtime.getURL("pair.txt")); if (!r.ok) return; text = (await r.text()).trim(); } catch { return; }
  if (!text) return;
  let base: string = Cfg.PROD_BASE;
  let code = text;
  const m = /^(https?:\/\/[^/\s]+)\/link\/([A-Za-z0-9-]{4,32})\/?$/.exec(text);
  if (m) { base = m[1]; code = m[2]; }
  const { pairFileTried } = await chrome.storage.local.get("pairFileTried");
  if (pairFileTried === code) return; // that code was used or refused: wait for a new one
  await chrome.storage.local.set({ pairFileTried: code });
  try { await pair(base, code); } catch (e: any) { lastError = "pair.txt: " + String(e?.message || e); }
}
