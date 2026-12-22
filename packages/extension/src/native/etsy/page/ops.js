// Part 2 of content/page.js: the operations on Etsy's listing editor. Each one finds its controls by id, label or visible
// text (never by position on screen), does one thing, and returns what it did. Verified on the create page 2026-12-18;
// when Etsy changes a control the failing op names it, and E.probe() / E.probe('dialog') shows what is there instead.
(() => {
  const E = window.duoEtsy;
  if (!E || E.ops) return;
  const { sleep, vis, txt, q, qa, waitFor, safeClick, press, btnByText, setText, setSelect, setCheck, guard } = E._;
  const main = () => q('main') || document.body;
  const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const lc = (s) => norm(s).toLowerCase();
  const byId = (id) => document.getElementById(id);
  const clickables = (root) => qa('button, clg-button, [role=button]', root).filter(vis);
  const leaf = (re, root = main()) => qa('*', root).find((e) => vis(e) && e.childElementCount <= 1 && re.test(norm(e.textContent)) && norm(e.textContent).length < 90);
  // first visible control with this exact text that comes after `anchor` in the page
  const after = (anchor, text, root = main()) => clickables(root).filter((b) => txt(b) === text && anchor.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)[0];
  const openDialogs = () => qa('[role=dialog]').filter(vis);
  const topDialog = () => openDialogs().pop();
  const menuItems = () => qa('[role=menu]').filter(vis).flatMap((m) => qa('[role=menuitem]', m).map((i) => ({ i, m })));
  async function closeOverlay(d, name = 'Cancel') { const b = btnByText(name, d)[0]; if (b) { press(b); await sleep(500); } }
  async function pickMenu(match) {
    const it = await waitFor(() => menuItems().find((x) => match(norm(txt(x.i)), x.m)), 4000);
    if (!it) throw new Error('menu item not found; visible: ' + menuItems().map((x) => norm(txt(x.i)).slice(0, 25)).join(' / '));
    press(it.i);
    await sleep(900);
  }
  // A "Choose a profile" dialog: rows with an Apply / Applied button. Picks the row whose text contains `wanted`.
  async function applyProfile(openBtn, wanted, what, nth = 0, title) {
    press(openBtn);
    const d = await waitFor(() => openDialogs().find((x) => title.test(txt(x))), 5000);
    if (!d) throw new Error(what + ': dialog did not open');
    await sleep(500);
    // a row is a panel with no panel inside it; the applied one has the word "Applied" instead of an Apply button
    const rows = qa('.wt-panel', d).filter((p) => vis(p) && !p.querySelector('.wt-panel') && /\b(Apply|Applied)$/.test(norm(txt(p)))).map((row) => ({ row, b: clickables(row).find((x) => /^Apply$/.test(txt(x))), applied: /\bApplied$/.test(norm(txt(row))) }));
    const names = rows.map((r) => norm(txt(r.row)).replace(/ (Applied|Apply)$/, ''));
    const hit = rows.filter((r) => lc(txt(r.row)).includes(lc(wanted)));
    if (!hit.length) { await closeOverlay(d); throw new Error(what + ' "' + wanted + '" not among: ' + names.join(' | ')); }
    const applied = hit.find((r) => r.applied);
    const pick = applied || hit[Math.min(nth, hit.length - 1)];
    let note = hit.length > 1 ? ' (' + hit.length + ' profiles match' + (applied ? ', kept the applied one' : ', used #' + Math.min(nth, hit.length - 1)) + ')' : '';
    if (!pick.applied && pick.b) press(pick.b);
    await sleep(900);
    if (openDialogs().includes(d)) await closeOverlay(d, 'Cancel').catch(() => {});
    return norm(txt(pick.row)).replace(/ (Applied|Apply)$/, '').slice(0, 60) + note;
  }

  // ---------------------------------------------------------------- simple fields
  const O = {};
  O.title = (v) => setText(byId('listing-title-input'), v);
  O.description = (v) => setText(byId('listing-description-textarea'), v);
  O.price = (v) => setText(byId('listing-price-input'), v);
  O.quantity = (v) => setText(byId('listing-quantity-input'), v);
  O.sku = (v) => setText(byId('listing-sku-input'), v);

  O.tags = async (want) => {
    const cur = () => qa('button[aria-label^="Delete tag "]').map((b) => b.getAttribute('aria-label').slice(11));
    for (const t of cur()) if (!want.includes(t)) { safeClick(qa('button[aria-label="Delete tag ' + CSS.escape(t) + '"]')[0] || qa('button[aria-label^="Delete tag "]').find((b) => b.getAttribute('aria-label') === 'Delete tag ' + t), 'remove a tag not in the plan'); await sleep(250); }
    for (const t of want) {
      if (cur().includes(t)) continue;
      const inp = byId('listing-tags-input');
      await setText(inp, t);
      press(byId('listing-tags-button'));
      await waitFor(() => cur().includes(t), 3000);
    }
    return cur();
  };

  O.currentCategory = () => { const m = norm(txt(main())).match(/Selected category\s+(.*?)\s+(Physical or digital|Physical|Digital)\b/); return m ? m[1] : (byId('listing-editor_category-search-typeahead') || {}).value || ''; };
  O.category = async (name) => {
    if (lc(O.currentCategory()) === lc(name)) return O.currentCategory();
    let inp = byId('listing-editor_category-search-typeahead');
    if (!inp) { // an existing listing shows its category with a Change button
      const h = leaf(/^Selected category$/);
      const ch = h && after(h, 'Change');
      if (!ch) throw new Error('the category cannot be changed here (is "' + O.currentCategory() + '")');
      press(ch); await sleep(800);
      inp = await waitFor(() => byId('listing-editor_category-search-typeahead'), 4000);
    }
    await setText(inp, name);
    const opt = await waitFor(() => qa('li[id^=category-search-option-]').filter(vis).find((l) => lc(txt(l)).startsWith(lc(name))), 5000);
    if (!opt) throw new Error('category "' + name + '" not offered: ' + qa('li[id^=category-search-option-]').map((l) => txt(l).slice(0, 25)).join(' | '));
    press(opt);
    await sleep(1500);
    const warn = openDialogs().find((d) => /changing category/i.test(txt(d)));
    if (warn) { await closeOverlay(warn); throw new Error('category change would reset attributes; not confirmed (do it by hand or set the category first)'); }
    return O.currentCategory();
  };

  // ---------------------------------------------------------------- how it is made, listing type
  const radioFor = (name, label) => qa('input[type=radio][name="' + name + '"]').find((r) => lc(txt(q('label[for="' + r.id + '"]') || r.closest('label') || r.parentElement)).includes(lc(label)));
  O.radio = async (name, label) => {
    const r = radioFor(name, label);
    if (!r) throw new Error('no option "' + label + '" for ' + name);
    if (!r.checked) { press(q('label[for="' + r.id + '"]') || r); await sleep(700); }
    return r.checked;
  };
  O.whenMade = (v) => setSelect(byId('when-made-select'), v);
  O.partners = async (names) => {
    const h = leaf(/^Production partners for this listing$/);
    const btn = h && after(h, 'Change');
    if (!btn) throw new Error('no production partners section (set "who made it" to Another company first)');
    press(btn);
    const d = await waitFor(() => openDialogs().find((x) => /Select production partners/i.test(txt(x))), 4000);
    if (!d) throw new Error('production partners dialog did not open');
    await sleep(400);
    const boxes = qa('input[type=checkbox]', d).filter(vis);
    const rowOf = (b) => b.closest('.wt-panel') || b.parentElement.parentElement;
    const seen = boxes.map((b) => norm(txt(rowOf(b))).slice(0, 40));
    for (const b of boxes) { const on = names.some((n) => lc(txt(rowOf(b))).includes(lc(n))); if (b.checked !== on) { press(b.closest('label') || q('label[for="' + b.id + '"]') || b); await sleep(250); } }
    const left = boxes.filter((b) => b.checked).map((b) => norm(txt(rowOf(b))).slice(0, 30));
    await closeOverlay(d, 'Done');
    if (left.length !== names.length) throw new Error('partners: wanted ' + names.join(', ') + '; of ' + seen.join(' | ') + ' selected ' + left.join(', '));
    return left;
  };

  // ---------------------------------------------------------------- profiles
  O.processing = async (name) => { const h = leaf(/^Processing profile$/); const b = h && after(h, 'Change profile'); if (!b) throw new Error('no processing profile section'); return applyProfile(b, name, 'processing profile', 0, /Your processing profiles/i); };
  O.shipping = async (name, nth) => { const h = leaf(/^Shipping option$/); const b = h && after(h, 'Change'); if (!b) throw new Error('no shipping option section'); return applyProfile(b, name, 'shipping profile', nth, /Shipping options/i); };
  O.returns = async (name) => { const h = leaf(/^Returns and exchanges$/); const b = h && after(h, 'Change policy'); if (!b) throw new Error('no returns section'); return applyProfile(b, name, 'returns policy', 0, /Return and exchange policies/i); };

  // ---------------------------------------------------------------- attributes (selects by label)
  O.attributes = async (map) => {
    const done = [];
    for (const [label, val] of Object.entries(map)) {
      const sel = qa('select').filter((s) => /^attribute-/.test(s.id)).find((s) => lc(txt(q('label[for="' + s.id + '"]'))).startsWith(lc(label)));
      if (!sel) { done.push(label + ': NOT FOUND'); continue; }
      done.push(label + ': ' + setSelect(sel, val));
    }
    return done;
  };

  // ---------------------------------------------------------------- custom options (personalization boxes)
  const P = 'field-personalizationQuestions-';
  // each custom option is a [data-testid=personalization-questions-item] with two buttons: edit, delete (memory: etsy-listing-editor-quirks)
  const fieldRows = () => qa('[data-testid=personalization-questions-item]').filter(vis);
  O.readFields = () => fieldRows().map((r) => { const t = norm(r.innerText); const m = t.match(/^(.*?)\s*(Text box|List of options|File upload)\s*•\s*(Optional|Required)(?:\s*•\s*(.*))?$/); return m ? { title: m[1], kind: m[2], required: m[3] === 'Required', instructions: m[4] || '' } : { raw: t.slice(0, 80) }; });
  O.field = async (f) => {
    const kindLabel = { text: 'Text box', list: 'List of options', file: 'File upload' }[f.type || 'text'];
    const have = fieldRows().find((r) => norm(r.innerText).startsWith(f.title + ' ' + kindLabel) || norm(r.innerText).startsWith(f.title));
    if (have) {
      const cur = O.readFields().find((x) => norm(x.title) === norm(f.title));
      if (cur && cur.kind === kindLabel && cur.required === !!f.required && norm(cur.instructions) === norm(f.instructions || '')) return 'already as planned';
    }
    if (have) {
      const edit = qa('button', have).filter(vis)[0];
      press(edit);
    }
    else {
      press(qa('button, clg-button').find((b) => vis(b) && txt(b) === 'Add field'));
      await pickMenu((t) => t.startsWith(kindLabel));
    }
    const qt = await waitFor(() => byId(P + 'questionText'), 5000);
    if (!qt) throw new Error('custom option dialog did not open');
    const d = qt.closest('[role=dialog]') || qt.closest('form') || qt.parentElement.parentElement.parentElement;
    await setText(qt, f.title);
    if (f.instructions != null && byId(P + 'instructions')) await setText(byId(P + 'instructions'), f.instructions);
    if (f.max && byId(P + 'charCountMax')) await setText(byId(P + 'charCountMax'), String(f.max));
    if (f.price != null && byId(P + 'addOnPrice')) await setText(byId(P + 'addOnPrice'), String(f.price));
    const radio = q('[data-testid=' + (f.required ? 'is-required-yes-option' : 'is-required-no-option') + ']');
    if (radio && !radio.hasAttribute('checked')) { press(radio); await sleep(250); }
    if (f.type === 'list') {
      for (const o of f.options || []) {
        const inp = qa('input[type=text]', d).filter(vis).find((i) => /option/i.test(i.id + i.name + (i.getAttribute('aria-label') || '')) && !i.value);
        if (!inp) throw new Error('list of options: no empty option box');
        await setText(inp, o); await sleep(200);
      }
    }
    await sleep(300);
    const done = btnByText('Done')[0];
    if (!done || done.disabled) { const why = norm(txt(d)).match(/(must|cannot|only|too)[^.]{0,80}/i); throw new Error('Done is disabled for "' + f.title + '"' + (why ? ': ' + why[0] : ' (instructions over 120 chars, or more than one ALL-CAPS word?)')); }
    press(done);
    await sleep(900);
    return f.title;
  };

  // ---------------------------------------------------------------- variations
  const varTable = () => qa('table').filter(vis).find((t) => /\bPrice\b/.test(txt(t)) || /\bSKU\b/.test(txt(t)));
  O.readVariations = () => {
    const t = varTable();
    if (!t) return { names: [], rows: [] };
    const heads = qa('thead th, tr:first-child th', t).map((h) => norm(txt(h)));
    const ncol = heads.findIndex((h) => /^(SKU|Price|Quantity|Visible)$/.test(h));
    const names = heads.slice(0, ncol < 0 ? heads.length : ncol).filter(Boolean);
    const rows = qa('tbody tr, tr', t).filter((r) => qa('input[type=text]', r).length).map((r) => {
      const cells = qa('td, th', r);
      const key = cells.filter((c) => !c.querySelector('input')).map((c) => norm(txt(c))).filter((s) => s && !/^Variation row number|^Enabled status/.test(s)).slice(0, names.length);
      const val = (n) => { const i = qa('input[type=text]', r).find((x) => new RegExp('controls\\.' + n + '$').test(x.name)); return i ? i.value : undefined; };
      const sw = qa('input[type=checkbox]', r).pop();
      return { key, price: val('price'), sku: val('sku'), quantity: val('quantity'), enabled: sw ? sw.checked : undefined, r };
    });
    return { names, rows };
  };
  async function manageDialog() { return waitFor(() => openDialogs().find((d) => /Manage variations/.test(txt(d))), 4000); }
  async function newVariation(v) {
    let d = await manageDialog();
    const trigger = d ? qa('clg-button', d).find((b) => txt(b) === 'Add variation') : qa('clg-button').find((b) => vis(b) && txt(b) === 'Add variation');
    if (!trigger) throw new Error('no Add variation button');
    press(trigger);
    await sleep(700);
    await pickMenu((t, m) => t === 'Create new' && !qa('[role=menuitem]', m).some((i) => /^Text box/.test(txt(i))));
    const dlg = await waitFor(() => openDialogs().find((x) => /Add a variation/.test(txt(x))), 4000);
    if (!dlg) throw new Error('"Add a variation" dialog did not open');
    const std = qa('clg-button', dlg).find((b) => txt(b) === 'Create your own');
    press(std); await sleep(1000);
    const c = await waitFor(() => byId('le-unstructured-variation-name-input') && openDialogs().pop(), 4000);
    await setText(byId('le-unstructured-variation-name-input'), v.name);
    const sw = q('input[type=checkbox][id^=wt-switch]', c);
    if (sw) setCheck(sw, !!v.linkPhotos);
    const oi = byId('le-unstructured-variation-option-input');
    for (const o of v.options) { await setText(oi, o); press(btnByText('Add', c)[0]); await sleep(300); }
    await sleep(400);
    const done = btnByText('Done', c)[0];
    if (!done || done.disabled) throw new Error('variation "' + v.name + '": Done disabled');
    press(done);
    await sleep(1500);
  }
  const sameVars = (cur, want) => JSON.stringify(cur.names.map(lc)) === JSON.stringify(want.map((v) => lc(v.name))) && want.every((v) => { const seen = [...new Set(cur.rows.map((r) => r.key[want.indexOf(v)]))]; return JSON.stringify(seen.map(lc)) === JSON.stringify(v.options.map(lc)); });
  O.variations = async (vars, rows) => {
    let cur = O.readVariations();
    const notes = [];
    if (!cur.rows.length) {
      for (const v of vars) await newVariation(v);
      const d = await manageDialog();
      if (!d) throw new Error('Manage variations dialog missing');
      const tog = (name, on) => { const l = qa('label', d).find((x) => txt(x) === name); const s = l && d.querySelector('input#' + CSS.escape(l.getAttribute('for'))); if (s) setCheck(s, on); };
      tog('Prices vary', rows.some((r) => r.price != null));
      tog('SKUs vary', rows.some((r) => r.sku != null));
      tog('Quantities vary', rows.some((r) => r.quantity != null));
      tog('Processing profiles vary', false);
      await sleep(300);
      press(btnByText('Apply', d)[0]);
      await waitFor(() => O.readVariations().rows.length, 8000);
      cur = O.readVariations();
      notes.push('created ' + vars.map((v) => v.name + '(' + v.options.length + ')').join(' x '));
    } else if (!sameVars(cur, vars)) {
      throw new Error('the listing already has other variations (' + cur.names.join(' / ') + '); not changed: edit them by hand in Manage variations');
    } else notes.push('variations already as planned');
    let n = 0; const miss = [];
    for (const want of rows) {
      const row = cur.rows.find((r) => JSON.stringify(r.key.map(lc)) === JSON.stringify(want.opts.map(lc)));
      if (!row) { miss.push(want.opts.join('/')); continue; }
      const inp = (k) => qa('input[type=text]', row.r).find((x) => new RegExp('controls\\.' + k + '$').test(x.name));
      if (want.price != null && inp('price')) await setText(inp('price'), Number(want.price).toFixed(2));
      if (want.sku != null && inp('sku')) await setText(inp('sku'), want.sku);
      if (want.quantity != null && inp('quantity')) await setText(inp('quantity'), String(want.quantity));
      if (want.enabled === false) { const sw = qa('input[type=checkbox]', row.r).pop(); if (sw && sw.checked) press(sw); }
      n++;
    }
    notes.push(n + ' rows filled');
    if (miss.length) notes.push('NO ROW for ' + miss.slice(0, 4).join(', ') + (miss.length > 4 ? ' +' + (miss.length - 4) : ''));
    return notes.join('; ');
  };

  // ---------------------------------------------------------------- photos
  const photoItems = () => qa('[aria-roledescription=sortable]').filter((e) => e.querySelector('img'));
  const photoSrcs = () => photoItems().map((e) => e.querySelector('img').src);
  O.photoCount = () => photoItems().length;
  O.waitPhotos = async (n, ms = 120000) => {
    const ok = await waitFor(() => { const it = photoItems(); return it.length === n && it.every((e) => { const i = e.querySelector('img'); return i.complete && i.naturalWidth >= 570 && !i.src.startsWith('blob:'); }); }, ms, 500);
    if (!ok) throw new Error('photos not all processed: ' + photoItems().length + ' of ' + n + ' shown, widths ' + photoItems().map((e) => e.querySelector('img').naturalWidth).join(','));
    return n;
  };
  O.upload = async (files) => {
    const before = O.photoCount();
    if (before + files.length > 20) throw new Error('over 20 photos: ' + before + ' there + ' + files.length + ' new');
    const inp = qa('input[type=file]')[0];
    if (!inp) throw new Error('no photo upload box');
    const dt = new DataTransfer();
    files.forEach((f) => dt.items.add(f));
    inp.files = dt.files;
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    await O.waitPhotos(before + files.length);
    return files.length;
  };
  O.clearPhotos = async () => {
    const all = btnByText('Delete all')[0];
    if (!all) throw new Error('no "Delete all" for photos here (edit page): use replace');
    press(all); await sleep(700);
    const dlg = topDialog(); const b = dlg && btnByText('Delete all', dlg).pop();
    if (!b) throw new Error('delete-all confirmation not found');
    press(b); await sleep(1200);
  };
  O.deleteOldPhotos = async (srcs) => {
    for (const s of srcs) {
      const it = photoItems().find((e) => e.querySelector('img').src === s);
      const b = it && q('[data-testid=image-delete-button]', it);
      if (b) { safeClick(b, 'delete a replaced photo'); await sleep(900); }
    }
  };
  O.photoSrcs = photoSrcs;
  O.movePhoto = async (from, to) => {
    const it = photoItems(); const a = it[from], b = it[to];
    a.scrollIntoView({ block: 'center' });
    const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
    const sx = ra.x + ra.width / 2, sy = ra.y + ra.height / 2, ex = rb.x + rb.width / 2 + (to < from ? -1 : 1) * ra.width * 0.2, ey = rb.y + rb.height / 2;
    const fire = (t, x, y, tgt) => (tgt || a).dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: t === 'mouseup' ? 0 : 1, view: window }));
    fire('mousedown', sx, sy); await sleep(50);
    for (let i = 1; i <= 12; i++) { fire('mousemove', sx + ((ex - sx) * i) / 12, sy + ((ey - sy) * i) / 12, document); await sleep(30); }
    await sleep(150); fire('mouseup', ex, ey, document); await sleep(600);
  };
  // order: new position of each current photo, e.g. [2,0,1] puts the current third first
  O.reorder = async (order) => {
    const want = order.map((i) => photoSrcs()[i]);
    for (let pos = 0; pos < want.length; pos++) {
      const cur = photoSrcs().indexOf(want[pos]);
      if (cur !== pos) await O.movePhoto(cur, pos);
    }
    return photoSrcs().every((s, i) => s === want[i]);
  };

  // ---------------------------------------------------------------- save, publish
  const BOTTOM = () => qa('button, clg-button').filter(vis);
  O.publishButton = () => BOTTOM().find((b) => /^Publish( copy)?( with)?( changes)?$/.test(txt(b)) && !b.closest('[role=dialog]'));
  O.saveDraftButton = () => BOTTOM().find((b) => /^Save( as)? draft$/.test(txt(b)));
  O.saveDraft = async (marker) => {
    const b = O.saveDraftButton();
    if (!b) throw new Error('no "Save draft" button');
    if (b.disabled || b.getAttribute('aria-disabled') === 'true' || /no unsaved changes/i.test(txt(main()) + ' ' + txt(document.body).slice(-300))) return 'nothing to save (the editor has no unsaved changes)';
    try { sessionStorage.setItem('duoEtsyPublish', JSON.stringify({ ...marker, t: Date.now() })); } catch {}
    press(b);
    await waitFor(() => !/listing-editor/.test(location.pathname) || O.problems().length, 40000, 500);
    const p = O.problems();
    if (/listing-editor/.test(location.pathname)) throw new Error('draft not saved, the editor says: ' + (p.join(' | ') || 'nothing'));
    return 'saved';
  };
  O.problems = () => {
    const r = qa('[role=alert], .wt-alert, [class*=error], [aria-invalid=true]').filter(vis).map((e) => norm(txt(e)).slice(0, 90)).filter((x) => /error|fix|required|invalid|must|cannot|can't|too (long|short)/i.test(x)).filter((x, i, a) => a.indexOf(x) === i).slice(0, 5);
    const m = norm(document.body.innerText).match(/fix the following errors?[^.]{0,120}?(?= Cancel| Preview| Save( as)? draft| Discard|$)/i);
    return m ? [m[0].slice(0, 140), ...r.filter((x) => !m[0].startsWith(x.slice(0, 30)))] : r;
  };
  // Cancel whatever dialog a failed step left open, so the next step starts clean.
  O.closeStray = async () => { for (const d of openDialogs()) { const b = btnByText('Cancel', d)[0] || btnByText('Close', d)[0]; if (b) { press(b); await sleep(500); } } };
  // Presses Publish, then the fee dialog's Publish. The page then leaves the editor; E.result() on the next page says what was published.
  O.publish = async (marker) => {
    const b = O.publishButton();
    if (!b) throw new Error('no Publish button (' + BOTTOM().map((x) => txt(x)).filter((t) => /publish|save/i.test(t)).join(' / ') + ')');
    try { sessionStorage.setItem('duoEtsyPublish', JSON.stringify({ ...marker, t: Date.now() })); } catch {}
    press(b);
    await sleep(1800);
    const fee = openDialogs().find((d) => btnByText('Publish', d).length);
    if (fee) press(btnByText('Publish', fee).pop());
    await waitFor(() => !/listing-editor/.test(location.pathname) || O.problems().length, 40000, 500);
    const p = O.problems();
    return p.length && /listing-editor/.test(location.pathname) ? 'NOT PUBLISHED, the editor says: ' + p.join(' | ') : 'pressed';
  };

  E.ops = O;
})();
