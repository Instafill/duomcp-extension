// Duo MCP, Etsy pack, page side (world MAIN). Everything is DOM: no screenshots, no coordinates.
// Part 1 of content/page.js (build.mjs joins the parts). window.duoEtsy is the only thing it adds to the page.
(() => {
  if (window.duoEtsy && window.duoEtsy.version === '@VERSION@') return;
  const E = { version: '@VERSION@', log: [], job: null };
  window.duoEtsy = E;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const vis = (e) => !!e && (e.offsetParent !== null || e.getClientRects().length > 0);
  const txt = (e) => (e ? (e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim() : '');
  const q = (s, root = document) => root.querySelector(s);
  const qa = (s, root = document) => [...root.querySelectorAll(s)];
  async function waitFor(fn, ms = 8000, step = 150) {
    const t0 = Date.now();
    for (;;) {
      let v; try { v = fn(); } catch { v = null; }
      if (v) return v;
      if (Date.now() - t0 > ms) return null;
      await sleep(step);
    }
  }

  // ---- stop conditions: sign-in, captcha, "verify it's you" (never filled in, never clicked through) ----
  E.blocked = () => {
    if (/\/(signin|sign-in|login|verify|challenge)/i.test(location.pathname)) return 'sign-in page: ' + location.pathname;
    if (q('iframe[src*="captcha" i], iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], iframe[src*="datadome" i], [id*="captcha" i], [class*="captcha" i]')) return 'captcha on the page';
    const head = txt(q('h1, h2')) + ' ' + txt(q('main')).slice(0, 400);
    if (/temporarily restricted|access is temporarily|unusual activity|automated (access|requests?|traffic)|too many requests/i.test(head)) { E.trip && E.trip(head.slice(0, 60)); return 'RESTRICTED by Etsy, stopped for the day: ' + head.slice(0, 80); }
    if (/verify (it'?s|that it'?s) you|confirm it'?s you|enter the code|security check|are you a robot/i.test(head)) return 'verification screen: ' + head.slice(0, 80);
    if (!q('main') && /sign in/i.test(document.title)) return 'sign-in page';
    return '';
  };
  const guard = () => { const b = E.blocked(); if (b) { const e = new Error('STOP ' + b); e.stop = true; throw e; } };

  // ---- the controls a plan may never touch ----
  // Not clicked by any helper, whatever the plan says: buying, messaging, paying, deleting or ending a listing.
  const NEVER = /\b(buy|purchase|checkout|check out|add to cart|place order|pay|send message|message|reply|contact|delete listing|deactivate|end listing|close shop|renew|refund|cancel order)\b/i;
  const NEVER_LABELS_OK = /^(delete tag|delete all|delete photo|delete option|delete variation)/i; // form edits inside the editor, named per call
  function safeClick(el, why) {
    if (!el) throw new Error('no element to click: ' + why);
    const label = (txt(el) || el.getAttribute('aria-label') || el.getAttribute('data-testid') || '').slice(0, 60);
    if (NEVER.test(label) && !NEVER_LABELS_OK.test(label)) throw new Error('REFUSED to click "' + label + '" (' + why + ')');
    press(el);
    return label;
  }
  function press(el) {
    el.scrollIntoView({ block: 'center' });
    for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      const C = t.startsWith('pointer') ? PointerEvent : MouseEvent;
      el.dispatchEvent(new C(t, { bubbles: true, cancelable: true, view: window, button: 0, buttons: t.endsWith('down') ? 1 : 0 }));
    }
    el.click();
  }
  const btnByText = (t, root = document, exact = true) => qa('button, clg-button, [role=button], a[role=button]', root).filter((b) => vis(b) && (exact ? txt(b) === t : txt(b).toLowerCase().includes(t.toLowerCase())));
  async function clickText(t, root = document, why = '') {
    const b = await waitFor(() => btnByText(t, root)[0] || btnByText(t, root, false)[0], 5000);
    if (!b) throw new Error('no button "' + t + '"' + (why ? ' (' + why + ')' : ''));
    return safeClick(b, why || t);
  }
  const dialog = () => qa('[role=dialog], [aria-modal=true], .wt-overlay').filter(vis).pop() || null;

  // ---- text into React inputs ----
  // execCommand('insertText') produces the same trusted input events as typing, so React's state follows; the native
  // setter + events is the fallback. The title field also gets End space Backspace (Etsy otherwise says it is empty).
  async function setText(el, v) {
    v = String(v);
    el.scrollIntoView({ block: 'center' });
    el.focus();
    if (el.value === v) { blur(el); return true; }
    try { el.select(); document.execCommand('delete'); document.execCommand('insertText', false, v); } catch {}
    if (el.value !== v) {
      const p = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(p, 'value').set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await sleep(60);
    const key = (type, k, code) => el.dispatchEvent(new KeyboardEvent(type, { key: k, code, bubbles: true, cancelable: true }));
    for (const [k, c] of [['End', 'End'], [' ', 'Space']]) { key('keydown', k, c); key('keyup', k, c); }
    if (el.value === v + ' ') { document.execCommand('delete'); }
    if (el.value !== v) {
      const p = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(p, 'value').set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    blur(el);
    await sleep(60);
    return el.value === v;
  }
  function blur(el) { el.dispatchEvent(new Event('blur', { bubbles: true })); el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); el.blur && el.blur(); }
  function setSelect(sel, valueOrLabel) {
    const o = [...sel.options].find((x) => x.value === String(valueOrLabel)) || [...sel.options].find((x) => txt(x) === String(valueOrLabel));
    if (!o) throw new Error('no option "' + valueOrLabel + '" in ' + (sel.id || sel.name));
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, o.value);
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return txt(o);
  }
  function setCheck(el, on) { if (el.checked !== !!on) press(el); return el.checked; }

  // ---- reading the page ----
  // A compact outline of what is visible and operable, for diagnosing without a screenshot: E.probe() or E.probe('dialog').
  E.probe = (scope) => {
    const root = scope === 'dialog' ? dialog() || document : typeof scope === 'string' && scope !== 'page' ? q(scope) || document : document;
    const out = [];
    for (const e of qa('input, textarea, select, button, clg-button, [role=button], [role=radio], [role=tab], [role=option], a[href]', root)) {
      if (!vis(e)) continue;
      const tag = e.tagName.toLowerCase();
      const lab = e.id && q('label[for="' + CSS.escape(e.id) + '"]');
      const name = (txt(lab) || e.getAttribute('aria-label') || (tag === 'input' || tag === 'textarea' ? '' : txt(e)) || e.placeholder || '').slice(0, 50);
      if (tag === 'a' && !name) continue;
      const val = tag === 'select' ? txt(e.selectedOptions[0]) : e.type === 'checkbox' || e.type === 'radio' ? (e.checked ? 'ON' : 'off') : e.value !== undefined && tag !== 'button' ? String(e.value).slice(0, 40) : '';
      out.push([tag === 'input' ? e.type : tag, e.id || e.getAttribute('data-testid') || '', name, val, e.disabled ? 'DISABLED' : ''].filter((x, i) => i < 3 || x).join('|'));
    }
    return out;
  };
  E.text = (sel = 'main') => txt(q(sel) || document.body);
  const section = (title) => { const h = qa('h2, h3').find((x) => txt(x) === title); return h ? h.closest('section, fieldset, [class*=card], div[id]') || h.parentElement : null; };
  E._ = { sleep, vis, txt, q, qa, waitFor, safeClick, press, btnByText, clickText, dialog, setText, setSelect, setCheck, section, guard, NEVER };
})();
