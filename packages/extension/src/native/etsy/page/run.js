// Part 3 of content/page.js: plan -> steps -> short text report. The only entry points a session needs:
//   await duoEtsy.run(plan)     plan = a listing spec object (the service worker maps the tool input to it)
//   await duoEtsy.wait()        when run() answered RUNNING (a tool call may not take longer than ~40 s)
//   duoEtsy.read()              the editor's saved values as one object;  duoEtsy.check(plan) what differs from a plan
//   duoEtsy.result()            on the listings page after a publish: the new listing's address
//   duoEtsy.probe('dialog')     compact outline of what is on screen, for a failure (instead of a screenshot)
(() => {
  const E = window.duoEtsy;
  if (!E || E.run) return;
  const O = E.ops;
  const { sleep, txt, q, qa, waitFor, guard } = E._;
  const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const lc = (s) => norm(s).toLowerCase();

  // ---- the extension's bridge (isolated world, content/bridge): the rate-limit questions go to the service worker ----
  let seq = 0;
  const pending = new Map();
  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (ev.source !== window || !m || m.duo !== 'res' || !pending.has(m.id)) return;
    pending.get(m.id)(m); pending.delete(m.id);
  });
  function bridge(op, args, ms = 90000) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const t = setTimeout(() => { pending.delete(id); reject(new Error('bridge timeout (' + op + '): is the Duo MCP extension loaded in this tab? Reload the tab.')); }, ms);
      pending.set(id, (m) => { clearTimeout(t); m.ok ? resolve(m) : reject(new Error('bridge ' + op + ': ' + m.error)); });
      window.postMessage({ duo: 'req', id, op, ...args }, '*');
    });
  }
  E.bridge = bridge;
  // The rate limit lives in the extension's service worker (limits.js); the page asks before it starts a run and before any
  // step that loads a page (save, publish). No answer = no run: an unverified limit is no limit.
  E.trip = (reason) => { bridge('tripped', { reason }, 5000).catch(() => {}); };
  async function gateInfo(kind) { try { const g = await bridge('gate', { kind }, 8000); return { ok: g.open, waitMs: g.waitMs, stopped: g.stopped, why: g.why }; } catch (e) { return { ok: false, waitMs: 0, stopped: true, why: 'the extension\'s rate limit could not be asked (' + e.message + ')' }; } }
  async function navGate() {
    for (let i = 0; i < 6; i++) {
      const g = await gateInfo('nav');
      if (g.ok) return;
      if (g.stopped || g.waitMs > 70000) { const e = new Error('STOP RATE LIMIT: ' + g.why + ' (wait ' + Math.ceil(g.waitMs / 1000) + ' s)'); e.stop = true; throw e; }
      await sleep(g.waitMs + 500);
    }
    const e = new Error('STOP RATE LIMIT: page loads still too close together'); e.stop = true; throw e;
  }
  E.ping = async () => { try { return 'bridge ok ' + (await bridge('ping', {}, 8000)).text; } catch (e) { return 'FAIL ' + e.message; } };
  E._plan = { normalize: (p) => normalize(p), validate: (p) => validate(p) };
  async function loadFile(spec) {
    const s = spec || {};
    if (!s.b64) throw new Error('a photo arrived without its data (photo_urls are downloaded by the Duo MCP server)');
    const m = s;
    const bin = atob(m.b64); const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new File([u8], s.name || 'photo.jpg', { type: m.type || 'image/jpeg' });
  }

  // ---- plan: the etsy-prints listing format is accepted as it is ----
  function normalize(p) {
    p = { ...p };
    if (p.variation1 && !p.variations) {
      p.variations = [p.variation1, p.variation2].filter(Boolean).map((v) => ({ name: v.name, options: v.options }));
      const sizeKey = (o) => [o.size, o.finish];
      p.rows = p.rows || (p.options || []).map((o) => ({ opts: p.variations.length === 2 ? sizeKey(o) : [o.size], price: o.price, sku: o.etsy_sku, quantity: o.quantity }));
    }
    if (p.personalization && !p.customOptions) {
      const f = p.personalization;
      p.customOptions = [{ type: 'text', title: f.name, instructions: f.help, required: f.optional === false, max: f.max }];
    }
    p.target = p.target || { mode: 'create' };
    return p;
  }
  function validate(p) {
    const e = [];
    if (p.title != null && (!norm(p.title) || p.title.length > 140)) e.push('title must be 1-140 chars (is ' + (p.title || '').length + ')');
    if (p.tags) { if (p.tags.length > 13) e.push('more than 13 tags'); p.tags.filter((t) => t.length > 20).forEach((t) => e.push('tag over 20 chars: ' + t)); }
    if (p.photos && p.photos.length > 20) e.push('more than 20 photos');
    (p.customOptions || []).forEach((f) => { if ((f.instructions || '').length > 120) e.push('custom option instructions over 120 chars: ' + f.title); if ((String(f.instructions || '').match(/\b[A-Z]{2,}\b/g) || []).length > 1) e.push('more than one ALL-CAPS word in instructions: ' + f.title); });
    (p.variations || []).forEach((v) => { if (new Set(v.options).size !== v.options.length) e.push('duplicate options in ' + v.name); });
    if (p.rows && p.variations) p.rows.forEach((r) => { if (r.opts.length !== p.variations.length) e.push('row ' + r.opts.join('/') + ' has the wrong number of options'); });
    return e;
  }
  function targetUrl(t) {
    const base = 'https://www.etsy.com/your/shops/me/listing-editor/';
    return t.mode === 'create' ? base + 'create' : base + t.mode + '/' + t.id;
  }
  const onTarget = (t) => (t.mode === 'create' ? /listing-editor\/create/.test(location.pathname) : location.pathname.includes('listing-editor/' + t.mode + '/' + t.id));

  // ---- read back ----
  E.read = () => {
    const v = O.readVariations();
    const sel = (id) => { const s = document.getElementById(id); return s ? txt(s.selectedOptions[0]) : undefined; };
    const mt = norm(txt(q('main')));
    const near = (head, btn) => { const m = mt.match(new RegExp(head + '\\s+(.*?)\\s+' + btn + '(\\s|$)')); return m ? m[1].slice(0, 70) : undefined; };
    // A profile or policy panel is a heading line, then the name on its own line, then details ("From 28216",
    // "20 active listings", the policy text). Etsy renders the shipping type badge inline, so the name line reads
    // "Prints: US UK EU AUFixed": drop a badge glued to the name. Seen 2026-12-21 on listing 4643881802.
    const lines = ((q('main') || {}).innerText || '').split('\n').map((l) => l.trim()).filter(Boolean);
    const nameAfter = (head) => { const i = lines.findIndex((l) => l === head); const n = i < 0 ? undefined : lines[i + 1]; return n && n.replace(/(?<=\S)(Fixed|Calculated|Free shipping)$/, '').slice(0, 70); };
    const who = qa('input[type=radio][name=whoMade]').find((r) => r.checked);
    return {
      url: location.href,
      title: (document.getElementById('listing-title-input') || {}).value,
      description: (document.getElementById('listing-description-textarea') || {}).value,
      tags: qa('button[aria-label^="Delete tag "]').map((b) => b.getAttribute('aria-label').slice(11)),
      category: O.currentCategory(),
      price: (document.getElementById('listing-price-input') || {}).value,
      quantity: (document.getElementById('listing-quantity-input') || {}).value,
      sku: (document.getElementById('listing-sku-input') || {}).value,
      photos: O.photoCount(),
      whoMade: who && norm(txt(q('label[for="' + who.id + '"]'))),
      whenMade: sel('when-made-select'),
      processing: near('Processing profile', 'Change profile'),
      shipping: nameAfter('Shipping option') || near('Shipping option', 'Change'),
      returns: nameAfter('Returns and exchanges') || near('Returns and exchanges', 'Change policy'),
      variationNames: v.names,
      rows: v.rows.map(({ r, ...x }) => x),
      customOptions: O.readFields(),
      attributes: Object.fromEntries(qa('select').filter((s) => /^attribute-/.test(s.id)).map((s) => [norm(txt(q('label[for="' + s.id + '"]'))), txt(s.selectedOptions[0])])),
    };
  };
  // lines for what differs between a plan and the editor (empty = everything as planned)
  E.check = (plan, st = E.read()) => {
    const p = normalize(plan), d = [];
    const cmp = (name, want, got) => { if (want != null && norm(want) !== norm(got)) d.push('DIFF ' + name + ': wanted "' + norm(want).slice(0, 50) + '", editor has "' + norm(got).slice(0, 50) + '"'); };
    cmp('title', p.title, st.title); cmp('description', p.description != null ? String(p.description).replace(/\s+$/, '') : null, st.description && st.description.replace(/\s+$/, '')); cmp('price', p.price != null ? Number(p.price).toFixed(2) : null, st.price);
    cmp('quantity', p.quantity, st.quantity); cmp('sku', p.sku, st.sku); cmp('category', p.category, st.category);
    if (p.tags && JSON.stringify([...p.tags].sort()) !== JSON.stringify([...st.tags].sort())) d.push('DIFF tags: wanted ' + p.tags.length + ', editor has ' + st.tags.length + ' (' + p.tags.filter((t) => !st.tags.includes(t)).slice(0, 3).join(', ') + ' missing)');
    if (p.photos && p.photos.length !== st.photos && !(p.photoMode === 'append')) d.push('DIFF photos: wanted ' + p.photos.length + ', editor shows ' + st.photos);
    if (p.processing && !lc(st.processing).includes(lc(p.processing))) d.push('DIFF processing: wanted "' + p.processing + '", editor has "' + st.processing + '"');
    if (p.shipping && !lc(st.shipping).includes(lc(p.shipping))) d.push('DIFF shipping: wanted "' + p.shipping + '", editor has "' + st.shipping + '"');
    if (p.returns && !lc(st.returns).includes(lc(p.returns))) d.push('DIFF returns: wanted "' + p.returns + '", editor has "' + st.returns + '"');
    if (p.whoMade && !lc(st.whoMade).includes(lc(p.whoMade))) d.push('DIFF whoMade: wanted ' + p.whoMade + ', editor has ' + st.whoMade);
    if (p.whenMade) cmp('whenMade', p.whenMade, st.whenMade);
    for (const f of p.customOptions || []) { const h = st.customOptions.find((x) => x.title === f.title); if (!h) d.push('DIFF custom option missing: ' + f.title); else if (!!h.required !== !!f.required) d.push('DIFF custom option "' + f.title + '": required is ' + h.required); }
    for (const w of p.rows || []) {
      const r = st.rows.find((x) => JSON.stringify(x.key.map(lc)) === JSON.stringify(w.opts.map(lc)));
      if (!r) { d.push('DIFF row missing: ' + w.opts.join('/')); continue; }
      if (w.price != null && Number(r.price) !== Number(w.price)) d.push('DIFF price ' + w.opts.join('/') + ': wanted ' + w.price + ', editor has ' + r.price);
      if (w.sku != null && r.sku !== w.sku) d.push('DIFF sku ' + w.opts.join('/') + ': wanted ' + w.sku + ', editor has ' + r.sku);
    }
    for (const [k, val] of Object.entries(p.attributes || {})) { const got = Object.entries(st.attributes).find(([n]) => lc(n).startsWith(lc(k))); if (!got || lc(got[1]) !== lc(val)) d.push('DIFF attribute ' + k + ': wanted ' + val + ', editor has ' + (got ? got[1] : 'none')); }
    return d;
  };

  // ---- a run ----
  async function execute(job, p) {
    const say = (s) => job.lines.push(s);
    const step = async (name, fn) => {
      guard(); job.now = name;
      await O.closeStray();
      try { const r = await fn(); say('ok ' + name + (r === undefined || r === true ? '' : ': ' + (Array.isArray(r) ? r.join(', ') : r))); }
      catch (e) { if (e.stop) throw e; say('FAIL ' + name + ': ' + e.message); job.failed++; await O.closeStray(); }
    };
    const t = p.target;
    const edit = t.mode === 'edit';
    if (p.title != null) await step('title', () => O.title(p.title).then((ok) => ok || 'did not stick'));
    if (p.description != null) await step('description', () => O.description(p.description).then((ok) => ok || 'did not stick'));
    if (p.category) await step('category', () => O.category(p.category));
    if (p.tags) await step('tags', async () => { const r = await O.tags(p.tags); return r.length + ' tags'; });
    if (p.photos && p.photos.length) await step('photos', async () => {
      const files = []; for (const f of p.photos) files.push(await loadFile(f));
      const old = O.photoSrcs();
      if (old.length && p.photoMode === 'replace') {
        if (old.length + files.length > 20) { const keep = 20 - files.length; if (keep < 0) throw new Error('too many new photos'); }
      }
      if (old.length && p.photoMode !== 'replace' && p.photoMode !== 'append') throw new Error('the listing already has ' + old.length + ' photos: set photoMode to "replace" or "append"');
      if (old.length && p.photoMode === 'replace' && !edit) { try { await O.clearPhotos(); } catch (e) { say('note ' + e.message); } }
      const left = O.photoSrcs();
      const room = 20 - left.length;
      if (files.length > room && left.length) { await O.deleteOldPhotos(left.slice(0, files.length - room)); }
      await O.upload(files);
      if (p.photoMode === 'replace' && edit) await O.deleteOldPhotos(old.filter((s) => O.photoSrcs().includes(s)));
      if (p.photoOrder) await O.reorder(p.photoOrder);
      return O.photoCount() + ' on the listing, processed';
    });
    if (p.whoMade) await step('who made it', () => O.radio('whoMade', p.whoMade));
    if (p.isSupply != null) await step('what is it', () => O.radio('isSupply', p.isSupply ? 'supply' : 'finished'));
    if (p.whenMade) await step('when made', () => O.whenMade(p.whenMade));
    if (p.partners) await step('production partners', () => O.partners(p.partners));
    if (p.price != null) await step('price', () => O.price(Number(p.price).toFixed(2)));
    if (p.quantity != null) await step('quantity', () => O.quantity(String(p.quantity)));
    if (p.sku != null) await step('sku', () => O.sku(p.sku));
    for (const f of p.customOptions || []) await step('custom option ' + f.title, () => O.field(f));
    if (p.variations) await step('variations', () => O.variations(p.variations, p.rows || []));
    if (p.attributes) await step('attributes', () => O.attributes(p.attributes));
    if (p.processing) await step('processing profile', () => O.processing(p.processing));
    if (p.shipping) await step('shipping profile', () => O.shipping(p.shipping, p.shippingIndex));
    if (p.returns) await step('returns policy', () => O.returns(p.returns));
    job.now = 'read back';
    await sleep(500);
    const st = E.read();
    const diff = E.check(p, st);
    say(diff.length ? diff.join('\n') : 'read back: everything as planned');
    const bad = O.problems();
    if (bad.length) say('editor shows: ' + bad.join(' | '));
    if (p.saveDraft && !p.publish) { const f0 = job.failed; await step('save draft', async () => { await navGate(); return O.saveDraft({ title: p.title, slug: p.slug }); }); if (job.failed === f0) { if (/listing-editor/.test(location.pathname)) say('draft is listing ' + ((location.pathname.match(/edit\/(\d+)/) || [])[1] || '(new, not saved)')); else await step('draft id', () => E.result()); } }
    if (p.publish === true && p.dryRun !== true) {
      if (job.failed || diff.length) say('NOT PUBLISHED: ' + (job.failed + diff.length) + ' problems above (publish:true needs a clean read back)');
      else { await step('publish', async () => { await navGate(); return O.publish({ title: p.title, slug: p.slug }); }); if (!/listing-editor/.test(location.pathname)) await step('listing', () => E.result()); }
    } else say('NOT PUBLISHED (' + (p.dryRun ? 'dry run' : 'publish was not set to true') + '). Editor: ' + location.href);
  }

  E.run = async (planOrName, opts = {}) => {
    if (E.job && !E.job.done) return 'BUSY: ' + E.job.name + ' is running (' + E.job.now + '); await duoEtsy.wait()';
    const blk = E.blocked(); if (blk) return 'STOP ' + blk;
    let p;
    if (!planOrName || typeof planOrName !== 'object') return 'FAIL plan: give the plan as an object';
    p = planOrName;
    p = normalize({ ...p, ...opts });
    const errs = validate(p);
    if (errs.length) return 'FAIL plan invalid:\n' + errs.join('\n');
    if (!onTarget(p.target)) return 'NAVIGATE ' + targetUrl(p.target) + '  (open it in this tab, wait for the editor, then run again)';
    if (!document.getElementById('listing-title-input')) return 'WAIT the editor has not loaded yet; run again in a few seconds';
    const g = await gateInfo('run');
    if (!g.ok) return 'STOP RATE LIMIT: ' + g.why + ' (wait ' + Math.ceil(g.waitMs / 1000) + ' s). Do not retry before then.';
    const job = (E.job = { name: p.slug || p.title || 'plan', lines: [], failed: 0, now: 'start', done: false, t0: Date.now() });
    job.promise = execute(job, p).catch((e) => { job.lines.push(e.stop ? e.message : 'FAIL ' + e.message); }).finally(() => { job.done = true; });
    return E.wait();
  };
  E.wait = async (ms = 33000) => {
    const job = E.job; if (!job) return 'no run';
    await Promise.race([job.promise, sleep(ms)]);
    const head = (p) => (job.name + ' ' + Math.round((Date.now() - job.t0) / 1000) + 's').slice(0, 60) + p;
    return job.done ? head(job.failed ? ': ' + job.failed + ' step(s) failed' : ': done') + '\n' + job.lines.join('\n') : head(': RUNNING at "' + job.now + '", await duoEtsy.wait()') + '\n' + job.lines.join('\n');
  };

  // after Publish the editor is gone; on the listings page this says what became of it
  E.result = async () => {
    let m; try { m = JSON.parse(sessionStorage.getItem('duoEtsyPublish') || 'null'); } catch {}
    if (!m) return 'no publish was started in this tab';
    if (/listing-editor/.test(location.pathname)) return 'still in the editor: ' + (O.problems().join(' | ') || 'no message shown');
    const title = lc((m.title || '').slice(0, 30));
    // list view has edit links in rows; grid view (cards) may not, and cuts long titles: look for the card that holds the
    // title's start and read the first listing id in its markup
    const short = title.slice(0, 18);
    const byLink = () => qa('a[href*="listing-editor/edit/"]').map((a) => ({ row: a.closest('tr, li, [data-listing-id]') || a.parentElement.parentElement.parentElement, id: a.href.match(/edit\/(\d+)/)[1] })).filter((x) => lc(txt(x.row)).includes(title));
    const byCard = () => {
      const els = qa('a, h2, h3, p, span, div').filter((e) => e.children.length < 4 && (lc(txt(e)).includes(short) || lc(e.getAttribute('title') || '').includes(short)));
      for (const e of els) for (let n = e, i = 0; n && i < 8; n = n.parentElement, i++) {
        const m = n.outerHTML.match(/listing(?:-editor\/edit\/|\/|[_-]?id["'=:\s]+)(\d{8,12})/i);
        if (m) return [{ row: n, id: m[1] }];
      }
      return [];
    };
    const rows = await waitFor(() => { const a = byLink(); if (a.length) return a; const c = byCard(); return c.length ? c : null; }, 45000); // [] is truthy: null keeps waiting
    const hit = rows && rows[0];
    const id = hit && hit.id;
    const status = hit && (/Draft/i.test(new URL(location.href).searchParams.get('state') || '') ? 'draft' : /Active/i.test(txt(hit.row)) ? 'active' : 'listed');
    return hit ? 'listing ' + id + ' (' + status + ') https://www.etsy.com/listing/' + id : 'on ' + location.pathname + ' but a listing titled like this is not in the list yet (check the Drafts / Active filter)';
  };
})();
