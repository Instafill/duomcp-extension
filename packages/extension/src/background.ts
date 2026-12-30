// Duo MCP service worker: the connection to the server, the recipe interpreter and each pack's rate limit.
import * as Cfg from "./config";
import * as Conn from "./conn";
import * as Packs from "./packs";
import * as Pacer from "./pacer";
import { activeRunIn } from "./interp";
import * as Rec from "./record";
import * as X from "./native/x/index";

Pacer.install();
X.install(); // the X recorder, in the Duo MCP tab only
const ready = Packs.loadSaved().then(() => Conn.restore()).then(() => Pacer.refreshAll()).then(() => Conn.pairFromFile()).then(() => Conn.reportInterrupted()).then(() => Conn.onAlarm()).then(() => { Conn.follow(); });

// Web Push (docs/push.md): the server pushes when a call is waiting; the push starts this worker, which polls at once.
// Registered synchronously at the top level, as the service worker spec requires.
const swSelf = self as any;
swSelf.addEventListener("push", (e: any) => {
  let payload: any = null;
  try { payload = e.data ? e.data.json() : null; } catch { payload = null; }
  e.waitUntil(ready.then(() => Conn.onPush(payload)));
});
swSelf.addEventListener("pushsubscriptionchange", (e: any) => { e.waitUntil(ready.then(() => Conn.resubscribe())); });

chrome.runtime.onStartup.addListener(() => { ready.then(() => Conn.connect()); }); // a new browser session: hello again
chrome.runtime.onInstalled.addListener(() => { ready.then(() => Pacer.refreshAll()); });
// The backup poll (with push) and the restart of the 3 s loop (without push) when the worker was stopped.
chrome.alarms.create("duo-poll", { periodInMinutes: 1 });
chrome.alarms.clear("duo-keepalive");
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "duo-poll") ready.then(() => Conn.pairFromFile()).then(() => Conn.onAlarm()).then(() => Conn.follow()); });

const isExtensionPage = (s: chrome.runtime.MessageSender) => s.id === chrome.runtime.id && !!s.url && s.url.startsWith(chrome.runtime.getURL(""));
const originOf = (u?: string) => { try { return new URL(u || "").origin; } catch { return ""; } };

async function handle(m: any, sender: chrome.runtime.MessageSender): Promise<unknown> {
  await ready;
  const ext = isExtensionPage(sender);
  switch (m && m.op) {
    // ---- from the /connect and /link/<code> pages' content script ----
    case "pair": {
      const base = originOf(sender.url);
      if (!Cfg.ALLOWED_BASES.includes(base) || !/^\/(connect|link\/)/.test(new URL(sender.url!).pathname)) return { ok: false, error: "not allowed" };
      try { return { ok: true, ...(await Conn.pair(base, String(m.code || ""))) }; } catch (e: any) { return { ok: false, error: String(e.message || e) }; }
    }
    // ---- from a pack's pages (content scripts): the page code's rate-limit questions and restricted-page reports ----
    case "gate": {
      const p = Packs.packOfUrl(sender.url);
      if (!p) return { ok: false, error: "not a pack page" };
      // a run started by the interpreter in its own tab is already counted
      const g = m.kind === "run" && activeRunIn(p.id, sender.tab?.id) ? await Pacer.gate(p, "nav").then((x) => (x.stopped ? x : { ok: true, waitMs: 0, stopped: false, why: "" })) : m.kind === "run" ? await Pacer.startRun(p) : await Pacer.gate(p, "nav");
      return { ok: true, open: !!g.ok, waitMs: g.waitMs, stopped: !!g.stopped, why: g.why };
    }
    case "tripped": {
      const p = Packs.packOfUrl(sender.url);
      if (p) await Pacer.trip(p, String(m.reason || "restricted page"));
      return { ok: true };
    }
    case "watch": {
      const p = Packs.packOfUrl(sender.url);
      return p ? { ok: true, restricted: p.restricted?.textIncludes || "", name: p.name } : { ok: false };
    }
    case "ping":
      return { ok: true, text: Conn.status().state };
    // ---- from a page the recorder watches (content/rec.ts): one event, sanitized before it is kept ----
    case "rec":
      await Rec.onEvent(m.ev, sender);
      return { ok: true };
    // ---- the popup's Record button (a person teaching a site) ----
    case "recStatus":
      if (!ext) return { ok: false, error: "not allowed" };
      return { ok: true, ...(await Rec.status()) };
    case "recStart":
    case "recStop": {
      if (!ext) return { ok: false, error: "not allowed" };
      try { return { ok: true, ...(m.op === "recStart" ? await Rec.start(String(m.site || ""), String(m.note || "")) : await Rec.stop(await Cfg.getAccount(), m.keep !== false)) }; } catch (e: any) { return { ok: false, error: String(e.message || e) }; }
    }
    // ---- from the popup and options page only ----
    case "status": {
      if (!ext) return { ok: false, error: "not allowed" };
      const acct = await Cfg.getAccount();
      const packs = await Promise.all(Packs.all().map(async (p) => ({ ...(await Pacer.status(p)), on: Packs.isEnabled(p.id) })));
      return { ok: true, base: await Cfg.getBase(), paired: !!acct, email: acct?.email || "", conn: Conn.status(), packs, version: Cfg.version(), serves: await Cfg.getServes() };
    }
    case "lift": {
      if (!ext) return { ok: false, error: "not allowed" };
      const p = Packs.get(String(m.pack));
      if (p) await Pacer.lift(p);
      return { ok: true };
    }
    case "setBase": {
      if (!ext) return { ok: false, error: "not allowed" };
      try { await Cfg.setBase(String(m.base)); } catch (e: any) { return { ok: false, error: String(e.message || e) }; }
      Conn.disconnect(); await Conn.connect();
      return { ok: true };
    }
    case "setServes": {
      if (!ext) return { ok: false, error: "not allowed" };
      await Cfg.setServes(Array.isArray(m.serves) ? m.serves.map(String) : null);
      Conn.disconnect(); await Conn.connect(); // the next hello tells the server
      return { ok: true };
    }
    case "forget": {
      if (!ext) return { ok: false, error: "not allowed" };
      await Cfg.forget(); Conn.disconnect(true);
      return { ok: true };
    }
    case "reconnect": {
      if (!ext) return { ok: false, error: "not allowed" };
      Conn.disconnect(); await Conn.connect();
      return { ok: true };
    }
    default:
      return { ok: false, error: "unknown op" };
  }
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  handle(m, sender).then(reply, (e) => reply({ ok: false, error: String(e && e.message ? e.message : e) }));
  return true;
});
