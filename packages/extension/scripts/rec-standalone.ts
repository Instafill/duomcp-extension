// A stand-in for the extension's recorder, for a browser where the Duo MCP extension cannot run yet (2026-12-27: the
// owner's Edge had it switched off by Edge's Developer mode setting). The same page scripts (content/rec-main.ts,
// content/rec.ts) and the same sanitizer (recsan.ts) run in the page: events are tokenized here, so only the trace can be
// read out (window.__duoTrace()). Injected by hand (DevTools, or an agent's page tool); built by build.mjs as
// dist-dev/rec-standalone.js, which is not part of the extension.
import { Tokens, traceEvent } from "../src/recsan";
import { timesOf } from "../src/record-times";

const w = window as any;
if (!w.__duoTraceState) {
  const st = (w.__duoTraceState = { started: Date.now(), events: [] as Record<string, unknown>[], tokens: new Tokens(), domains: [location.hostname], tabs: 0 });
  w.__duoRecSink = (ev: any) => {
    const out = traceEvent(ev, st.tokens, st.domains);
    if (!out) return;
    const base = { i: st.events.length, ms: Date.now() - st.started, tab: 0 };
    timesOf(ev, out, base, st.started);
    st.events.push({ ...base, ...out });
  };
  w.__duoTrace = (from = 0, count = 1e9) => JSON.stringify({ site: location.hostname, version: "standalone", started: new Date(st.started).toISOString(), ended: new Date().toISOString(), values: st.tokens.table(), events_total: st.events.length, events: st.events.slice(from, from + count) });
}
// the page scripts' channel to the service worker, pointed at the sink above
(globalThis as any).chrome_shim = { runtime: { sendMessage: async (m: any) => { if (m && m.op === "rec") w.__duoRecSink(m.ev); return { ok: true }; }, onMessage: { addListener() {} } } };
