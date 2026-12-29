// Recorder, page side (world MAIN; docs/recorder.md). Registered only while a recording runs, on the site's own pages.
// It wraps fetch and XMLHttpRequest to see the requests the site's own pages make (address, body, answer) and hands
// each to the recorder's isolated script in this page (rec.ts). Nothing leaves the page from here and nothing is
// changed: the site's request goes out as it was, and its answer is read from a clone.
(() => {
  const w = window as any;
  if (w.__duoRecMain) return;
  w.__duoRecMain = true;
  const MAX = 2_000_000;
  const on = () => document.documentElement.getAttribute("data-duo-rec") !== "off";
  const hooked = new Map<string, number>(); // address -> when a hook last reported it
  // a request's start and end in epoch ms: which action caused it is judged by when it STARTED (docs/recorder.md)
  const at = (t: number) => Math.round(performance.timeOrigin + t);
  const send = (d: Record<string, unknown>) => { if (d.via !== "timing") { try { hooked.set(new URL(String(d.url), location.href).href, performance.now()); } catch { /* not an address */ } } if (on()) document.dispatchEvent(new CustomEvent("duo-rec-net", { detail: JSON.stringify(d) })); };
  const skip = (u: string) => /\.(png|jpe?g|gif|webp|svg|woff2?|css|js)(\?|$)/i.test(u) || /\/(log|gen_204|csp|jserror|g\/collect)\b/.test(u);
  const bodyText = (b: unknown): string | undefined => {
    if (b == null) return undefined;
    if (typeof b === "string") return b.slice(0, MAX);
    if (b instanceof URLSearchParams) return b.toString().slice(0, MAX);
    if (typeof FormData !== "undefined" && b instanceof FormData) { const p = new URLSearchParams(); b.forEach((v, k) => p.append(k, typeof v === "string" ? v : "<file>")); return p.toString(); }
    return "<" + Object.prototype.toString.call(b).slice(8, -1) + ">";
  };

  const origFetch = w.fetch;
  w.fetch = function (this: unknown, input: any, init?: any) {
    const t0 = performance.now();
    const url = String(input && input.url ? input.url : input);
    const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
    if (skip(url)) return origFetch.apply(this, arguments as any);
    // Search Console (and many apps) call fetch(new Request(...)): the body is in the Request, read from a clone made
    // before the real fetch uses the body up
    let bodyP: Promise<string | undefined> = Promise.resolve(undefined);
    try { bodyP = init && init.body != null ? Promise.resolve(bodyText(init.body)) : input instanceof Request && !/^(GET|HEAD)$/.test(method) ? input.clone().text().then((x) => x.slice(0, MAX), () => undefined) : bodyP; } catch { /* unreadable */ }
    const p = origFetch.apply(this, arguments as any);
    let reqType = "";
    let names: string[] = [];
    // header NAMES only (a site's XSRF header is how a tool must call it; its value is never read)
    try { const h = new Headers((init && init.headers) || (input && input.headers) || {}); reqType = h.get("content-type") || ""; h.forEach((_v, k) => names.push(k)); } catch { /* none */ }
    p.then((res: Response) => {
      // clone at once: the page reads the body as soon as it has the response, and a used body cannot be cloned
      const resType = res.headers.get("content-type") || "";
      const media = /image|font|video|audio|octet/.test(resType);
      let copy: Response | null = null;
      try { copy = media ? null : res.clone(); } catch { copy = null; }
      Promise.all([bodyP, copy ? copy.text().catch(() => undefined) : Promise.resolve(undefined)]).then(([body, txt]) =>
        send({ via: "fetch", url, method, reqType, headers: names, body, status: res.status, resType, resText: txt == null ? undefined : txt.slice(0, MAX), ms: Math.round(performance.now() - t0), t0e: at(t0), t1e: at(performance.now()) }));
    }, async () => send({ via: "fetch", url, method, reqType, headers: names, body: await bodyP, status: 0, ms: Math.round(performance.now() - t0), t0e: at(t0), t1e: at(performance.now()) }));
    return p;
  };

  // The backstop: a page that kept its own reference to fetch before this script ran (an open tab the recording was
  // started in: npm's search, 2026-12-27) is not seen by the hooks. The browser's resource timing still lists its
  // requests: each one no hook reported is sent with its address and timing only ("via: timing", no body, no answer).
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as PerformanceResourceTiming[]) {
        if (!/^(fetch|xmlhttprequest|beacon)$/.test(e.initiatorType) || skip(e.name)) continue;
        setTimeout(() => {
          const h = hooked.get(e.name);
          if (h != null && h >= e.startTime) return;
          send({ via: "timing", url: e.name, method: e.initiatorType === "beacon" ? "POST" : "?", status: (e as any).responseStatus || null, ms: Math.round(e.duration), t0e: at(e.startTime), t1e: at(e.responseEnd || e.startTime + e.duration) });
        }, 2000);
      }
    }).observe({ type: "resource", buffered: false });
  } catch { /* no PerformanceObserver */ }

  const X = XMLHttpRequest.prototype;
  const open = X.open, sendX = X.send, setH = X.setRequestHeader;
  X.open = function (this: any, method: string, url: string) { this.__duo = { method: String(method).toUpperCase(), url: String(new URL(url, location.href)), reqType: "", headers: [] as string[] }; return open.apply(this, arguments as any); };
  X.setRequestHeader = function (this: any, k: string, v: string) { if (this.__duo) { if (/^content-type$/i.test(k)) this.__duo.reqType = v; this.__duo.headers.push(String(k).toLowerCase()); } return setH.apply(this, arguments as any); };
  X.send = function (this: any, b?: any) {
    const d = this.__duo;
    if (d && !skip(d.url)) {
      const t0 = performance.now();
      d.body = bodyText(b);
      this.addEventListener("loadend", () => {
        let resText: string | undefined;
        try { resText = this.responseType === "" || this.responseType === "text" ? String(this.responseText || "").slice(0, MAX) : this.responseType === "json" ? JSON.stringify(this.response).slice(0, MAX) : undefined; } catch { resText = undefined; }
        send({ via: "xhr", ...d, status: this.status, resType: this.getResponseHeader("content-type") || "", resText, ms: Math.round(performance.now() - t0), t0e: at(t0), t1e: at(performance.now()) });
      });
    }
    return sendX.apply(this, arguments as any);
  };
})();

export {};
