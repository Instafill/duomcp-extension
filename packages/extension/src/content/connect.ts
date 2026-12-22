// On the Duo MCP /connect page: hand the one-time pairing code to the service worker, which exchanges it for this
// browser's token. Marks #duo-pair so the page can say "Connected" (docs/protocol.md, Pairing).
(() => {
  const tryPair = (): boolean => {
    const el = document.getElementById("duo-pair");
    if (!el) return false;
    el.setAttribute("data-ext", "present");
    const code = el.getAttribute("data-code");
    if (!code || el.getAttribute("data-state") === "pairing" || el.getAttribute("data-state") === "paired") return true;
    el.setAttribute("data-state", "pairing");
    chrome.runtime.sendMessage({ op: "pair", code }).then(
      (r: any) => {
        el.setAttribute("data-state", r && r.ok ? "paired" : "error");
        if (r && !r.ok) el.setAttribute("data-error", String(r.error || "failed"));
        el.dispatchEvent(new CustomEvent("duo-pair", { bubbles: true, detail: { ok: !!(r && r.ok) } }));
      },
      (e: unknown) => { el.setAttribute("data-state", "error"); el.setAttribute("data-error", String(e)); },
    );
    return true;
  };
  if (tryPair()) return;
  const obs = new MutationObserver(() => { if (tryPair()) obs.disconnect(); });
  obs.observe(document.documentElement, { childList: true, subtree: true });
  setTimeout(() => obs.disconnect(), 15000);
})();

export {};
