// The rate limit, wired into Chrome. Every top-level page load on a pack's domains IN THE DUO MCP TAB is counted; while
// the gap, a daily cap or a stop is in force, a declarativeNetRequest session rule BLOCKS that pack's page loads in that
// tab, so nothing driving it (an agent, a retry, a page script) can get round it. The user's own tabs are never counted
// or blocked: until 0.2.4 they were (a rule carried over from the PostersHQ editor), and on 2026-12-21 that left a
// user unable to open Etsy in their own browser. Pure rules: limits.ts.
import type { PackManifest } from "@duomcp/recipe";
import * as L from "./limits";
import * as Packs from "./packs";
import * as Tab from "./tab";

type States = Record<string, L.PaceState>;
let chain: Promise<unknown> = Promise.resolve();

/** One writer at a time over chrome.storage.local "pace". */
export function withState<T>(packId: string, fn: (st: L.PaceState) => Promise<{ state?: L.PaceState; result?: T }> | { state?: L.PaceState; result?: T }): Promise<T> {
  const run = chain.then(async () => {
    const { pace } = await chrome.storage.local.get("pace");
    const all: States = (pace as States) || {};
    const st = { ...L.fresh(), ...(all[packId] || {}) };
    const out = await fn(st);
    if (out && out.state) await chrome.storage.local.set({ pace: { ...all, [packId]: out.state } });
    return out && out.result;
  });
  chain = run.catch(() => undefined);
  return run as Promise<T>;
}

const cfg = (p: PackManifest) => L.cfgOf(p.pacing);
const ruleId = (p: PackManifest) => 1000 + Math.max(0, Packs.all().findIndex((x) => x.id === p.id));

async function applyRule(p: PackManifest, until: number): Promise<void> {
  const id = ruleId(p);
  const tab = until ? await Tab.duoTabId() : null;
  if (!until || tab == null) {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id] });
    if (!until) await chrome.alarms.clear("duo-open:" + p.id);
    else await chrome.alarms.create("duo-open:" + p.id, { when: until + 500 });
    return;
  }
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [id],
    addRules: [{ id, priority: 1, action: { type: chrome.declarativeNetRequest.RuleActionType.BLOCK }, condition: { tabIds: [tab], requestDomains: p.domains, resourceTypes: [chrome.declarativeNetRequest.ResourceType.MAIN_FRAME] } }],
  });
  await chrome.alarms.create("duo-open:" + p.id, { when: until + 500 });
}

/** Before 0.2.4 the blocking rules were dynamic and covered every tab: drop any that are left. */
async function dropOldRules(): Promise<void> {
  const old = await chrome.declarativeNetRequest.getDynamicRules();
  const ids = old.map((r) => r.id).filter((x) => x >= 1000 && x < 1100);
  if (ids.length) await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: ids });
}

export const refresh = (p: PackManifest) => withState(p.id, async (st) => { await applyRule(p, L.closedFor(cfg(p), st, Date.now())); return {}; });
export const refreshAll = () => dropOldRules().catch(() => undefined).then(() => Promise.all(Packs.all().map(refresh)));

export const gate = (p: PackManifest, kind: "nav" | "run") => withState<L.Gate>(p.id, (st) => ({ result: L.gate(cfg(p), st, Date.now(), kind, p.name) }));

/** Gate and count a run in one step. */
export const startRun = (p: PackManifest) => withState<L.Gate>(p.id, (st) => {
  const now = Date.now();
  const g = L.gate(cfg(p), st, now, "run", p.name);
  return g.ok ? { state: L.recordRun(st, now), result: g } : { result: g };
});

export const trip = (p: PackManifest, reason: string) => withState(p.id, async (st) => {
  const now = Date.now(); const s = L.trip(st, now, reason); await applyRule(p, L.closedFor(cfg(p), s, now)); return { state: s };
});
export const lift = (p: PackManifest) => withState(p.id, async (st) => { const s = L.lift(st); await applyRule(p, L.closedFor(cfg(p), s, Date.now())); return { state: s }; });
export const status = (p: PackManifest) => withState(p.id, (st) => {
  const c = cfg(p); const now = Date.now();
  const s = L.dayKey(now) === st.day ? st : { ...st, navs: 0, runs: 0 };
  return { result: { id: p.id, name: p.name, navs: s.navs, runs: s.runs, navCap: c.navCap, runCap: c.runCap, next: L.gate(c, st, now, "nav", p.name), stopUntil: s.stopUntil > now ? s.stopUntil : 0, stopReason: s.stopReason } };
});

async function onNav(d: { frameId: number; url: string; tabId: number }, kind: "before" | "done" | "spa") {
  if (d.frameId !== 0) return;
  const p = Packs.packOfUrl(d.url);
  if (!p) return;
  if (d.tabId !== (await Tab.duoTabId())) return; // the user's own tab: not ours to pace
  const c = cfg(p);
  withState(p.id, async (st) => {
    const now = Date.now();
    if (kind === "before") return L.gate(c, st, now, "nav").ok ? { state: L.recordNav(c, st, now) } : {};
    const s = kind === "spa" ? L.recordNav(c, st, now) : L.touch(st, now);
    await applyRule(p, L.closedFor(c, s, now));
    return { state: s };
  });
}

export function install(): void {
  Tab.onNewTab(() => refreshAll());
  chrome.webNavigation.onBeforeNavigate.addListener((d) => onNav(d, "before"));
  chrome.webNavigation.onCompleted.addListener((d) => onNav(d, "done"));
  chrome.webNavigation.onErrorOccurred.addListener((d) => onNav(d, "done"));
  // a page change inside a single-page app (Etsy's Save lands on the listings page) cannot be blocked, but it counts
  chrome.webNavigation.onHistoryStateUpdated.addListener((d) => onNav(d, "spa"));
  chrome.alarms.onAlarm.addListener((a) => {
    if (!a.name.startsWith("duo-open:")) return;
    const p = Packs.get(a.name.slice(9));
    if (p) refresh(p);
  });
}
