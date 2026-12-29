// Recorder, extension side in the page (world ISOLATED; docs/recorder.md). Registered only while a recording runs, on
// the site's own pages. It describes what the person does (clicks, typing, Enter, page changes, dialogs that open) and
// passes on the requests rec-main.ts saw. Everything goes to the service worker, which turns every value into a token
// (recsan.ts) before anything is kept; here values are only read, never sent anywhere else. Password and card fields
// are never read.
(() => {
  const w = window as any;
  if (w.__duoRec) return;
  w.__duoRec = true;
  document.documentElement.setAttribute("data-duo-rec", "on");
  let stopped = false;
  const post = (ev: Record<string, unknown>) => { if (!stopped) chrome.runtime.sendMessage({ op: "rec", ev: { ts: Date.now(), ...ev } }).catch(() => undefined); };

  const shown = (e: Element) => (e as HTMLElement).getClientRects().length > 0 && getComputedStyle(e as HTMLElement).visibility !== "hidden";
  const txt = (e: Element | null) => (e ? ((e as HTMLElement).innerText || e.textContent || "").replace(/\s+/g, " ").trim() : "");
  const firstLine = (e: Element | null) => (e ? ((e as HTMLElement).innerText || e.textContent || "").split("\n").map((s) => s.trim()).find(Boolean) || "" : "");
  // a real control first (links, buttons, ARIA roles); a click container (jsaction, tabindex) only when there is none:
  // on 2026-12-27 Search Console's menu links were recorded as an unlabelled container div around them
  const CONTROL = 'a,button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemradio],[role=option],[role=checkbox],[role=radio],[role=switch],[role=row],[role=gridcell],[role=treeitem],[role=combobox]';
  const CONTAINER = '[jsaction*="click"],[tabindex]:not([tabindex="-1"])';
  // a password, card or one-time-code field, or any field inside an element marked so (as Claude in Chrome's recorder does)
  const secretField = (e: Element) => (e instanceof HTMLInputElement && (e.type === "password" || e.type === "hidden")) || !!e.closest('[autocomplete*="cc-"],[autocomplete~="one-time-code"],[autocomplete~="current-password"],[autocomplete~="new-password"],[type=password]');

  /** A control's words without its icon: Material icons are ligature words ("trending_up") inside the control, which
   * named Search Console's menu links "trending_up" instead of "Performance" (2026-12-28). */
  const ICON_WORD = /^[a-z]+(_[a-z]+)+$|^(search|close|menu|check|add|edit|delete|done|info|help|home|settings|link)$/;
  function nameLine(e: Element): string {
    const icons = new Set([...e.querySelectorAll('[class*="icon" i],i,mat-icon,[aria-hidden="true"]')].map((x) => (x.textContent || "").trim()).filter(Boolean));
    const lines = ((e as HTMLElement).innerText || e.textContent || "").split("\n").map((t) => t.trim()).filter(Boolean);
    return lines.find((l) => !icons.has(l) && !ICON_WORD.test(l)) || lines[0] || "";
  }
  /** A selector the synthesis step can start from: an attribute that names the control, else a short tag path. */
  function selectorOf(e: Element): string {
    const esc = (s: string) => s.replace(/["\\]/g, "\\$&");
    const lab = e.getAttribute("aria-label");
    if (lab && lab.length <= 80) return `${e.tagName.toLowerCase()}[aria-label="${esc(lab)}"]`;
    for (const a of ["data-testid", "name", "jsname", "placeholder"]) { const v = e.getAttribute(a); if (v && v.length <= 60) return `${e.tagName.toLowerCase()}[${a}="${esc(v)}"]`; }
    if (e.id && !/\d{4,}/.test(e.id)) return "#" + CSS.escape(e.id);
    const parts: string[] = [];
    for (let x: Element | null = e, i = 0; x && x !== document.body && i < 4; x = x.parentElement, i++) {
      const tag = x.tagName.toLowerCase();
      const sib = x.parentElement ? [...x.parentElement.children].filter((c) => c.tagName === x!.tagName) : [];
      parts.unshift(sib.length > 1 ? `${tag}:nth-of-type(${sib.indexOf(x) + 1})` : tag);
    }
    return parts.join(" > ");
  }
  function describe(e: Element): Record<string, unknown> {
    const h = e as HTMLElement & { type?: string; name?: string; placeholder?: string; checked?: boolean };
    const secret = secretField(e);
    return {
      tag: e.tagName.toLowerCase(), role: e.getAttribute("role") || undefined, type: h.type || undefined,
      label: e.getAttribute("aria-label") || (e.getAttribute("aria-labelledby") ? txt(document.getElementById(e.getAttribute("aria-labelledby")!.split(" ")[0])) : "") || (e.id ? txt(document.querySelector(`label[for="${CSS.escape(e.id)}"]`)) : "") || undefined,
      text: secret || e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement ? undefined : nameLine(e).slice(0, 120) || undefined,
      name: h.name || undefined, placeholder: h.placeholder || undefined,
      href: e instanceof HTMLAnchorElement ? e.href : undefined,
      id: e.id || undefined, testid: e.getAttribute("data-testid") || undefined, jsname: e.getAttribute("jsname") || undefined,
      jsaction: e.getAttribute("jsaction") || undefined, selector: selectorOf(e),
      checked: e.getAttribute("aria-checked") != null ? e.getAttribute("aria-checked") === "true" : e.getAttribute("aria-selected") != null ? e.getAttribute("aria-selected") === "true" : undefined,
      secret,
    };
  }
  /** Where the control is: the dialog it is in, the heading above it, its row in a table or list. */
  function context(e: Element): Record<string, unknown> {
    const c: Record<string, unknown> = {};
    const dlg = e.closest("[role=dialog],[role=alertdialog]");
    const dt = dlg ? firstLine(dlg.querySelector("h1,h2,h3,[role=heading]") || dlg).slice(0, 100) : "";
    if (dt) c.dialog = dt;
    const row = e.closest("tr,[role=row]");
    if (row && row.parentElement) {
      const rows = [...row.parentElement.children].filter((r) => r.matches("tr,[role=row]"));
      c.row = { index: rows.indexOf(row), of: rows.length, cells: [...row.querySelectorAll("td,[role=gridcell],[role=cell]")].slice(0, 6).map((x) => firstLine(x).slice(0, 80)) };
      const table = row.closest("table,[role=grid],[role=table]");
      if (table) c.columns = [...table.querySelectorAll("th,[role=columnheader]")].slice(0, 8).map((x) => firstLine(x).slice(0, 40));
    }
    const heads = [...document.querySelectorAll("h1,h2,h3,[role=heading]")].filter((h) => shown(h) && (h.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING));
    if (heads.length) c.under = firstLine(heads[heads.length - 1]).slice(0, 80);
    return c;
  }
  /** Where the page has its parts now: headings, controls, fields, tabs, rows and open dialogs, as boxes in the visible
   * part of the page (CSS pixels) with their labels (a field's label, never its value). The admin wall draws the page
   * from these. At most 90 boxes, dialogs and headings first. */
  function layout(): Record<string, unknown> {
    const vw = innerWidth, vh = innerHeight;
    const kinds: [string, string][] = [["dialog", "[role=dialog],[role=alertdialog]"], ["h", "h1,h2,h3,[role=heading]"], ["input", "input:not([type=hidden]),select,textarea,[role=combobox],[role=searchbox]"], ["btn", "button,[role=button]"], ["tab", "[role=tab]"], ["link", "a[href]"], ["row", "tr,[role=row]"]];
    const boxes: Record<string, unknown>[] = [];
    const seen = new Set<Element>();
    for (const [k, sel] of kinds) {
      for (const e of document.querySelectorAll(sel)) {
        if (boxes.length >= 90 || seen.has(e) || !shown(e)) continue;
        const r = e.getBoundingClientRect();
        if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) continue;
        seen.add(e);
        const secret = secretField(e);
        const l = k === "input" ? (secret ? "" : e.getAttribute("aria-label") || (e as HTMLInputElement).placeholder || (e as HTMLInputElement).name || "") : k === "dialog" ? firstLine(e.querySelector("h1,h2,h3,[role=heading]") || e) : e.getAttribute("aria-label") || firstLine(e);
        boxes.push({ k, x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), l: String(l).slice(0, 80) });
      }
    }
    return { vw, vh, boxes };
  }
  let layoutTimer: ReturnType<typeof setTimeout> | null = null;
  /** A layout after the page settles (a click opened a dialog, a table filled in). */
  const layoutSoon = (why: string) => { if (layoutTimer) clearTimeout(layoutTimer); layoutTimer = setTimeout(() => { layoutTimer = null; post({ t: "layout", why, url: location.href, layout: layout() }); }, 900); };

  /** The page as a state: its address, title, headings, tabs and the dialogs that are open (labels only). */
  function page(why: string) {
    const lab = (sel: string, n: number) => [...document.querySelectorAll(sel)].filter(shown).slice(0, n).map((h) => firstLine(h).slice(0, 80)).filter(Boolean);
    post({ t: "page", why, url: location.href, title: document.title, headings: lab("h1,h2,[role=heading][aria-level='1'],[role=heading][aria-level='2']", 10), tabs: lab("[role=tab]", 12), dialogs: lab("[role=dialog],[role=alertdialog]", 3), inputs: [...document.querySelectorAll("input,select,textarea")].filter(shown).slice(0, 12).map((x) => describe(x)), layout: layout() });
  }

  const onClick = (ev: MouseEvent) => {
    const target = ev.target as Element;
    const e = target?.closest?.(CONTROL) || target?.closest?.(CONTAINER) || target;
    if (!e || !(e instanceof Element)) return;
    const el = describe(e);
    if (!el.label && !el.text && target instanceof Element) el.text = firstLine(target).slice(0, 120) || undefined; // the words that were clicked
    const r = e.getBoundingClientRect();
    layoutSoon("after a click");
    post({ t: "click", el, rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }, vw: innerWidth, vh: innerHeight, ctx: context(e), at: { x: Math.round(ev.clientX), y: Math.round(ev.clientY) }, synthetic: ev.isTrusted ? undefined : true }); // synthetic: a script's click, not a person's input
  };
  const val = (e: Element) => (e instanceof HTMLSelectElement ? (e.selectedOptions[0] ? e.selectedOptions[0].text : e.value) : (e as HTMLInputElement).value);
  const onChange = (ev: Event) => {
    const e = ev.target as Element;
    if (!(e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement || e instanceof HTMLSelectElement)) return;
    if (e instanceof HTMLInputElement && /checkbox|radio/.test(e.type)) return post({ t: "toggle", el: describe(e), ctx: context(e), checked: e.checked });
    post({ t: "input", el: describe(e), ctx: context(e), value: secretField(e) ? null : String(val(e)).slice(0, 4000) });
  };
  const onKey = (ev: KeyboardEvent) => {
    if (!ev.isTrusted || !["Enter", "Escape", "Tab"].includes(ev.key)) return;
    const e = ev.target as Element;
    const field = e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement;
    post({ t: "key", key: ev.key, el: e instanceof Element ? describe(e) : null, ctx: e instanceof Element ? context(e) : {}, value: field && !secretField(e) ? String((e as HTMLInputElement).value).slice(0, 4000) : undefined });
  };
  const onNet = (ev: Event) => { try { post({ t: "net", raw: JSON.parse((ev as CustomEvent).detail) }); } catch { /* not ours */ } };

  document.addEventListener("click", onClick, true);
  document.addEventListener("change", onChange, true);
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("duo-rec-net", onNet);

  // single-page sites change the address without loading a page: watch it
  let href = location.href;
  const hrefTimer = setInterval(() => { if (location.href !== href) { href = location.href; setTimeout(() => page("address changed"), 1200); } }, 400);
  // dialogs as they open (Search Console's results: "Indexing requested", "Quota exceeded")
  const seen = new Set<string>();
  let pending = false;
  const mo = new MutationObserver(() => {
    if (pending) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      for (const d of document.querySelectorAll("[role=dialog],[role=alertdialog]")) {
        if (!shown(d)) continue;
        const key = txt(d).slice(0, 200);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        post({ t: "dialog", title: firstLine(d.querySelector("h1,h2,h3,[role=heading]") || d).slice(0, 120), text: txt(d).slice(0, 300), buttons: [...d.querySelectorAll("button,[role=button]")].filter(shown).slice(0, 6).map((b) => firstLine(b).slice(0, 40)) });
      }
    }, 300);
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => setTimeout(() => page("loaded"), 800)); else page("open when the recording started");

  chrome.runtime.onMessage.addListener((m) => {
    if (!m || m.op !== "rec-stop" || stopped) return;
    stopped = true;
    document.documentElement.setAttribute("data-duo-rec", "off");
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("change", onChange, true);
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("duo-rec-net", onNet);
    clearInterval(hrefTimer);
    mo.disconnect();
    w.__duoRec = false;
  });
})();

export {};
