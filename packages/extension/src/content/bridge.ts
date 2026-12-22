// Extension side of the Etsy page code (world ISOLATED): the page code (world MAIN) asks its rate-limit questions with
// window.postMessage; they go to the service worker and the answer comes back the same way.
window.addEventListener("message", (ev) => {
  const m = ev.data;
  if (ev.source !== window || !m || m.duo !== "req" || !["ping", "gate", "tripped"].includes(m.op)) return;
  chrome.runtime.sendMessage({ op: m.op, kind: m.kind, reason: m.reason }).then(
    (r: any) => window.postMessage({ duo: "res", id: m.id, ...r }, "*"),
    (e: unknown) => window.postMessage({ duo: "res", id: m.id, ok: false, error: String(e) }, "*"),
  );
});

export {};
