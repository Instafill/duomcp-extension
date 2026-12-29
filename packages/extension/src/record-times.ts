// No chrome.* here: the recorder (record.ts) and its stand-in (scripts/rec-standalone.ts) both use it.
/** Times from the page's own clock (ts on every event; t0e/t1e, a request's start and end, epoch ms) made relative to the
 * recording's start: ms is when the event happened, start_ms/end_ms when a request started and ended. Which action
 * caused a request is judged by when it started (docs/recorder.md, "Which action caused a request"). */
export function timesOf(ev: any, out: any, base: { ms: number }, started: number): void {
  const rel = (v: unknown) => (typeof v === "number" && v > 1e12 ? Math.round(v - started) : undefined);
  const ts = rel(ev && ev.ts);
  if (ts != null && ts >= -5000) base.ms = ts;
  if (out.t0e != null || out.t1e != null) { out.start_ms = rel(out.t0e); out.end_ms = rel(out.t1e); delete out.t0e; delete out.t1e; }
}
