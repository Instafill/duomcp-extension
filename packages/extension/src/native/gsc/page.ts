// The functions that run inside a Search Console page (world MAIN). Each is self-contained: it is serialized and
// injected, so it may use nothing from this file's scope.

/** One call to Search Console's own internal API, the way its pages make it: a POST to the page's batchexecute
 * endpoint, same origin, with the signed-in user's cookies and the page's own session values. The XSRF value is read
 * here and sent to Search Console only: it is never returned, stored or logged. */
export async function pageRpc(rpc: string, req: unknown): Promise<{ answer?: unknown; error?: string; http?: number; signedOut?: boolean }> {
  const w = ((window as any).WIZ_global_data || {}) as Record<string, string>;
  let at = w.SNlM0e, sid = w.FdrFJe, bl = w.cfb2h;
  if (!at) { // an older page shape: the same values in the inline script
    const s = [...document.querySelectorAll("script")].map((x) => x.textContent || "").find((t) => /WIZ_global_data\s*=/.test(t)) || "";
    const get = (k: string) => { const m = new RegExp('"' + k + '":"([^"]*)"').exec(s); try { return m ? JSON.parse('"' + m[1] + '"') : ""; } catch { return ""; } };
    at = get("SNlM0e"); sid = get("FdrFJe"); bl = get("cfb2h");
  }
  if (!at) return { signedOut: true };
  const qs = new URLSearchParams({ rpcids: rpc, "source-path": "/search-console", hl: document.documentElement.lang || "en", _reqid: String(100000 + Math.floor(Math.random() * 800000)), rt: "c" });
  if (sid) qs.set("f.sid", sid);
  if (bl) qs.set("bl", bl);
  const body = new URLSearchParams({ "f.req": JSON.stringify([[[rpc, JSON.stringify(req), null, "generic"]]]), at });
  let res: Response;
  try {
    res = await fetch("/_/SearchConsoleAggReportUi/data/batchexecute?" + qs, { method: "POST", credentials: "include", headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" }, body });
  } catch (e: any) {
    return { error: "the request did not go through: " + String(e && e.message ? e.message : e).slice(0, 100) };
  }
  const text = await res.text();
  if (!res.ok) return { http: res.status, error: "HTTP " + res.status };
  // )]}' then chunks of <length>\n<json>; the answer is the "wrb.fr" entry for this call
  for (const line of text.split("\n")) {
    if (!line.startsWith("[[")) continue;
    let entries: any[];
    try { entries = JSON.parse(line); } catch { continue; }
    for (const e of entries) {
      if (e[0] !== "wrb.fr" || e[1] !== rpc) continue;
      if (e[2]) return { answer: JSON.parse(e[2]) };
      return { error: "Search Console refused it (code " + JSON.stringify(e[5] || null) + ")" };
    }
  }
  return { error: "no answer for this request" };
}

/** The signed-in Google account, as the page's own account button names it. */
export function pageAccount(): string | null {
  const label = document.querySelector('[aria-label^="Google Account:"]');
  const m = label && /\(([^)]+@[^)]+)\)/.exec(label.getAttribute("aria-label") || "");
  return m ? m[1].toLowerCase() : null;
}

/** URL Inspection, the way a person uses it (mapped on the real page 2026-12-24): type the URL into the top bar's
 * "Inspect any URL" box and press Enter, read the verdict card, and with `press` click its "Request indexing" button.
 * The click runs the page's own handler, so Google's own script does its live test and its reCAPTCHA check; nothing here
 * makes, reads or passes a token. A visible reCAPTCHA challenge stops the call for a person to clear. The URL cannot be
 * put in the address (Search Console's inspect link carries an id of its own, not the URL).
 * Outcomes are the dialogs' own words: "Testing if live URL can be indexed", "Indexing requested", "Indexing request
 * rejected", "Quota exceeded", "Something went wrong". Self-contained: it is serialized into the page. */
export async function pageInspect(url: string, press: boolean, waitMs: number): Promise<{ ok: boolean; why?: string; verdict?: string; coverage?: string; last_crawl?: string; button?: string; pressed?: boolean; outcome?: string; dialog?: string; challenge?: boolean }> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const shown = (e: Element) => (e as HTMLElement).getClientRects().length > 0 && getComputedStyle(e as HTMLElement).visibility !== "hidden";
  const text = (e: Element) => ((e as HTMLElement).innerText || "").trim();
  const norm = (u: string) => u.replace(/\/+$/, "");
  // Search Console keeps several hidden dialogs (and the side menu is one): only a shown one that is not the menu counts
  const dialog = () => [...document.querySelectorAll("[role=dialog],[role=alertdialog]")].filter((d) => shown(d) && !/URL inspection/.test(text(d))).map(text).join("\n").trim();
  // reCAPTCHA's challenge is a "bframe" iframe that is laid out and visible; its invisible badge ("anchor") is not one
  const challenge = () => [...document.querySelectorAll("iframe")].some((f) => /recaptcha\/.*bframe/.test(f.src) && f.getBoundingClientRect().width > 50 && shown(f) && getComputedStyle(f.parentElement || f).visibility !== "hidden" && getComputedStyle((f.parentElement && f.parentElement.parentElement) || f).visibility !== "hidden");
  // the inspected URL above the card (a span); Search Console keeps earlier inspections in the page, hidden
  // (mapped 2026-12-24: the new URL appears beside the old one for a moment, then the old one and its card go)
  // Its class (PuCZwf) is Google's and may change: then any URL-only line in the bar under the top bar counts (the card's
  // own details list URLs too, lower down).
  const headings = () => {
    const isUrl = (d: Element) => d.children.length === 0 && shown(d) && /^https?:\/\/\S+$/.test((d.textContent || "").trim());
    let h = [...document.querySelectorAll("span.PuCZwf")].filter(isUrl);
    if (!h.length) h = [...document.querySelectorAll("span,div")].filter((d) => isUrl(d) && !d.closest("[role=dialog],[role=alertdialog],a") && d.getBoundingClientRect().top < 140);
    return h.map((d) => norm((d.textContent || "").trim()));
  };
  const heading = () => { const h = headings(); return h.includes(norm(url)) && h.every((x) => x === norm(url)); };
  const verdictEl = () => [...document.querySelectorAll("div")].find((d) => d.children.length <= 1 && shown(d) && /^URL (is |has |not |can|cannot)/i.test(text(d)) && text(d).length < 80);
  const button = () => [...document.querySelectorAll("[role=button],button")].find((b) => shown(b) && /^request (indexing|again)$/i.test(text(b))) as HTMLElement | undefined;
  const outcome = (d: string) => /indexing requested/i.test(d) ? "requested" : /request rejected/i.test(d) ? "rejected" : /quota/i.test(d) ? "quota" : /went wrong|try again later/i.test(d) ? "error" : /testing if live url/i.test(d) ? "testing" : "";
  const dismiss = () => {
    const b = [...document.querySelectorAll("[role=dialog] [role=button],[role=alertdialog] [role=button],[role=dialog] button,[role=alertdialog] button")].find((x) => shown(x) && /^(dismiss|got it|ok|close)$/i.test(text(x))) as HTMLElement | undefined;
    if (b) b.click();
  };
  if (/accounts\.google\.com/.test(location.host) || /\/search-console\/about/.test(location.pathname)) return { ok: false, why: "signin" };

  // a call that answered "still testing" before: the same URL's test is still open, so wait for it, press nothing
  const open = outcome(dialog());
  let pressed = false;
  if (open === "testing" && heading()) pressed = true;
  else if (open) { dismiss(); await sleep(800); } // an earlier call's result, still open
  // the URL is on screen already (a call before inspected it): read that card, do not inspect again
  if (!pressed && !(heading() && verdictEl())) {
    const before = verdictEl();
    let box: HTMLInputElement | undefined;
    for (let i = 0; i < 40 && !(box = document.querySelector('input[aria-label^="Inspect any URL"]') as HTMLInputElement | undefined); i++) await sleep(300);
    if (!box) return { ok: false, why: "Search Console's \"Inspect any URL\" box did not appear" };
    box.focus();
    box.value = url;
    box.dispatchEvent(new Event("input", { bubbles: true }));
    for (const t of ["keydown", "keypress", "keyup"]) box.dispatchEvent(new KeyboardEvent(t, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    // ready when only this URL is named and its verdict is a new card (each inspection draws a card of its own)
    let ready = false;
    for (let i = 0; i < 100 && !ready; i++) { await sleep(300); const v = verdictEl(); ready = heading() && !!v && v !== before; }
    if (ready) await sleep(600);
    if (!ready) {
      const d = dialog();
      return { ok: false, why: /not in property|isn't in this property|not part of/i.test(document.body.innerText) ? "that URL is not in this property" : "the inspection result did not appear in 30 s" + (d ? " (Search Console says: " + d.split("\n").slice(0, 3).join(" ").slice(0, 200) + ")" : "") };
    }
  }
  const v = verdictEl();
  let card: Element | null = v || null;
  for (let i = 0; i < 10 && card && card.parentElement && !/Page indexing/.test(text(card)); i++) card = card.parentElement;
  const lines = card ? text(card).split("\n").map((s) => s.trim()).filter(Boolean) : [];
  const after = (label: string) => { const k = lines.indexOf(label); return k >= 0 ? lines[k + 1] || "" : ""; };
  const b = button();
  const base = { ok: true, verdict: v ? text(v) : "", coverage: after("Page indexing"), last_crawl: after("Last crawl"), button: b ? text(b) : "" };
  if (!press) return { ...base, pressed: false };

  if (!pressed) {
    if (!b) return { ...base, ok: false, why: "Search Console shows no \"Request indexing\" button for this URL" };
    const r = b.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    for (const t of ["pointerover", "mouseover", "pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      const C: any = t.startsWith("pointer") ? PointerEvent : MouseEvent;
      b.dispatchEvent(new C(t, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0, buttons: t.endsWith("down") ? 1 : 0 }));
    }
    pressed = true;
  }
  const until = Date.now() + waitMs;
  let d = "", o = "testing";
  while (Date.now() < until) {
    await sleep(1500);
    if (challenge()) return { ...base, pressed, outcome: "challenge", challenge: true };
    d = dialog();
    const now = outcome(d);
    if (now && now !== "testing") { o = now; break; }
  }
  if (o !== "testing") { await sleep(500); dismiss(); }
  return { ...base, pressed, outcome: o, dialog: d.split("\n").filter((s) => !/^(check_circle|error_outline|error|warning|info|Dismiss|View live test|Learn more\.?)$/i.test(s.trim())).join(" ").slice(0, 400) };
}
