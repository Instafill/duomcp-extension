// Per-pack rate limit: pure functions over a small state object, so the service worker and the offline tests use the
// same code. Generalised from legacy/etsy-ext/limits.js (Etsy restricted a seller's browser on 2026-12-18 after about
// 100 page requests in 15 minutes). For each pack: at most one top-level page load per gap (pack.pacing.minGapMs plus up
// to jitterMs), daily caps on page loads and tool runs, and a restricted / captcha page stops the pack until local
// midnight. Every page load on the pack's domains in Duo MCP's own tab counts; the user's own tabs are never paced (pacer.ts).
import type { Pacing } from "@duomcp/recipe";

export interface PaceCfg { minGapMs: number; jitterMs: number; navCap: number; runCap: number }
export interface PaceState { day: string; navs: number; runs: number; last: number; gap: number; stopUntil: number; stopReason: string; stopAt: number }
export interface Gate { ok: boolean; waitMs: number; stopped: boolean; why: string }

export const DEFAULT_NAV_CAP = 200;
export const DEFAULT_RUN_CAP = 40;

export function cfgOf(p?: Partial<Pacing>): PaceCfg {
  const caps = (p && p.dailyCaps) || {};
  return {
    minGapMs: Math.max(0, Number(p?.minGapMs ?? 30000)),
    jitterMs: Math.max(0, Number(p?.jitterMs ?? 0)),
    navCap: Number(caps.pageLoads ?? DEFAULT_NAV_CAP),
    runCap: Number(caps.runs ?? DEFAULT_RUN_CAP),
  };
}

export const dayKey = (t: number) => { const d = new Date(t); return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate(); };
export const nextMidnight = (t: number) => { const d = new Date(t); d.setHours(24, 0, 0, 0); return d.getTime(); };
export const fresh = (): PaceState => ({ day: "", navs: 0, runs: 0, last: 0, gap: 0, stopUntil: 0, stopReason: "", stopAt: 0 });
const roll = (st: PaceState, now: number): PaceState => (st.day === dayKey(now) ? st : { ...st, day: dayKey(now), navs: 0, runs: 0 });
const gapOf = (c: PaceCfg, st: PaceState) => st.gap || c.minGapMs;
const newGap = (c: PaceCfg, rand: number) => c.minGapMs + Math.floor(Math.max(0, Math.min(1, rand)) * c.jitterMs);

/** kind 'nav' = a page load on the pack's domains, 'run' = the start of a tool run. Does not record anything. */
export function gate(c: PaceCfg, st0: PaceState, now: number, kind: "nav" | "run", siteName = "site"): Gate {
  const st = roll({ ...fresh(), ...st0 }, now);
  if (st.stopUntil > now) return { ok: false, waitMs: st.stopUntil - now, stopped: true, why: "stopped for the day: " + (st.stopReason || siteName + " showed a restricted page") };
  if (kind === "run") return st.runs >= c.runCap ? { ok: false, waitMs: nextMidnight(now) - now, stopped: true, why: "daily cap of " + c.runCap + " runs reached" } : { ok: true, waitMs: 0, stopped: false, why: "" };
  if (st.navs >= c.navCap) return { ok: false, waitMs: nextMidnight(now) - now, stopped: true, why: "daily cap of " + c.navCap + " page loads reached" };
  const wait = st.last + gapOf(c, st) - now;
  return wait > 0 ? { ok: false, waitMs: wait, stopped: false, why: "one " + siteName + " page load per " + Math.round(c.minGapMs / 1000) + " s" } : { ok: true, waitMs: 0, stopped: false, why: "" };
}
export const recordNav = (c: PaceCfg, st: PaceState, now: number, rand = Math.random()): PaceState => { const s = roll({ ...fresh(), ...st }, now); return { ...s, navs: s.navs + 1, last: now, gap: newGap(c, rand) }; };
export const recordRun = (st: PaceState, now: number): PaceState => { const s = roll({ ...fresh(), ...st }, now); return { ...s, runs: s.runs + 1 }; };
/** A page finished loading: the gap counts from here. */
export const touch = (st: PaceState, now: number): PaceState => ({ ...roll({ ...fresh(), ...st }, now), last: now });
export const trip = (st: PaceState, now: number, reason: string): PaceState => ({ ...roll({ ...fresh(), ...st }, now), stopUntil: nextMidnight(now), stopReason: String(reason || "").slice(0, 80), stopAt: now });
export const lift = (st: PaceState): PaceState => ({ ...fresh(), ...st, stopUntil: 0, stopReason: "" });

/** Until when page loads on the pack's domains must be refused (0 = open): what the blocking rule has to cover. */
export function closedFor(c: PaceCfg, st0: PaceState, now: number): number {
  const st = roll({ ...fresh(), ...st0 }, now);
  let until = 0;
  if (st.stopUntil > now) until = Math.max(until, st.stopUntil);
  if (st.navs >= c.navCap) until = Math.max(until, nextMidnight(now));
  if (st.last && st.last + gapOf(c, st) > now) until = Math.max(until, st.last + gapOf(c, st));
  return until > now ? until : 0;
}

/** "HH:MM" in the browser's local time. */
export const clock = (t: number) => { const d = new Date(t); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
