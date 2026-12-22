// Tool input (packs/etsy/pack.json, schema "listing", snake_case) -> the plan the page code runs (page/run.js keys).
// Pure, so the tests check it without a browser.
export type Mode = "create" | "edit" | "copy";
export interface Photo { b64: string; name?: string; type?: string }

export function toPlan(mode: Mode, input: Record<string, any>): Record<string, any> {
  const i = input || {};
  const p: Record<string, any> = {};
  for (const k of ["title", "description", "tags", "category", "price", "quantity", "sku", "attributes"]) if (i[k] != null) p[k] = i[k];
  if (i.photo_urls != null) {
    if (!Array.isArray(i.photo_urls)) throw new Error("photo_urls must be a list");
    p.photos = i.photo_urls.map((x: unknown, n: number) => {
      if (!x || typeof x !== "object" || typeof (x as Photo).b64 !== "string") throw new Error("photo " + (n + 1) + " was not downloaded (photo_urls are fetched by the Duo MCP server)");
      const f = x as Photo;
      return { b64: f.b64, name: f.name || "photo-" + (n + 1) + ".jpg", type: f.type || "image/jpeg" };
    });
  }
  if (i.photo_mode != null) p.photoMode = i.photo_mode;
  // positions from 1 in the tool input; the page code counts from 0 (legacy photoOrder)
  if (i.photo_order != null) p.photoOrder = (i.photo_order as number[]).map((n) => Number(n) - 1);
  if (i.variations != null) p.variations = i.variations.map((v: any) => ({ name: v.name, options: v.options, ...(v.link_photos != null ? { linkPhotos: !!v.link_photos } : {}) }));
  if (i.rows != null) p.rows = i.rows;
  if (i.personalization != null) p.customOptions = i.personalization;
  if (i.processing_profile != null) p.processing = i.processing_profile;
  if (i.shipping_profile != null) p.shipping = i.shipping_profile;
  if (i.shipping_index != null) p.shippingIndex = Number(i.shipping_index) - 1;
  if (i.returns_policy != null) p.returns = i.returns_policy;
  if (i.who_made != null) p.whoMade = i.who_made;
  if (i.when_made != null) p.whenMade = i.when_made;
  if (i.is_supply != null) p.isSupply = !!i.is_supply;
  if (i.production_partners != null) p.partners = i.production_partners;
  const save = i.save ?? "check";
  if (save === "check") p.dryRun = true;
  else if (save === "draft") p.saveDraft = true;
  else if (save === "publish") p.publish = true;
  else throw new Error('save must be "check", "draft" or "publish"');
  if (mode === "create") p.target = { mode: "create" };
  else {
    const id = String(i.listing_id ?? "").trim();
    if (!/^\d{4,15}$/.test(id)) throw new Error("listing_id must be the listing's number");
    p.target = { mode, id };
  }
  return p;
}

export interface RunOutcome { ok: boolean; listingId?: string; status?: string; published: boolean; saved: boolean; failed: number }

/** Reads the page code's text report. */
export function parseReport(text: string): RunOutcome {
  const t = String(text || "");
  const failed = (t.match(/^FAIL /gm) || []).length;
  const stop = /^STOP /m.test(t) || /^FAIL plan/m.test(t) || /^(NAVIGATE|WAIT|BUSY)/m.test(t.trim());
  let listingId: string | undefined, status: string | undefined;
  const m1 = t.match(/listing (\d+) \((\w+)\)/);
  if (m1) { listingId = m1[1]; status = m1[2]; }
  const m2 = !listingId && t.match(/draft is listing (\d+)/);
  if (m2) { listingId = m2[1]; status = "draft"; }
  const m3 = !listingId && t.match(/listing-editor\/(?:edit)\/(\d+)/);
  if (m3) listingId = m3[1];
  return {
    ok: !stop,
    listingId,
    status,
    published: /^ok publish/m.test(t) && !/NOT PUBLISHED/.test(t),
    saved: /^ok save draft/m.test(t),
    failed,
  };
}
