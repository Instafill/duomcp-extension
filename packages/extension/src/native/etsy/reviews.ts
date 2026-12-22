// etsy.reviews.list / etsy.reviews.reply: the shop's reviews as Shop Manager's dashboard activity shows them (filter
// "Reviews"), and the public response a seller may post once under each. Etsy has no reviews page of its own for the seller
// (/your/shops/me/reviews is a 404): the activity feed is where "Post a public response" lives. Studied 2026-12-21: each
// review is a block "<buyer> left|updated a review on your listing / <listing title> / <review text> / <when>", with a
// "Post a public response" button that opens an inline form (textarea#publicResponse, up to 840 characters, a submit button
// "Post a public response", and Etsy's note that the buyer can no longer edit the review once a response is posted).
import type { NativeCall } from "../index";
import * as Tab from "../../tab";
import { ToolError, signInText } from "../../errors";

export interface Review { n: number; buyer: string; buyer_id: string; action: string; listing: string; text: string; when: string; stars: number | null; can_reply: boolean; response: string }

/** In the page (MAIN world): show the Reviews filter, load up to `limit` items, and read them. Self-contained. */
async function readReviews(limit: number): Promise<{ ok: boolean; why?: string; reviews?: Review[] }> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const vis = (e: Element) => !!(e as HTMLElement).offsetParent;
  const lines = (e: Element) => ((e as HTMLElement).innerText || "").split("\n").map((s) => s.trim()).filter(Boolean);
  if (/\/signin/.test(location.pathname)) return { ok: false, why: "signin" };
  for (let i = 0; i < 40 && ![...document.querySelectorAll("button, a, label, [role=tab]")].some((e) => ((e as HTMLElement).innerText || "").trim() === "Reviews"); i++) await sleep(300);
  const filter = [...document.querySelectorAll("button, a, label, [role=tab]")].find((e) => ((e as HTMLElement).innerText || "").trim() === "Reviews") as HTMLElement | undefined;
  if (!filter) return { ok: false, why: "the dashboard's activity list did not load (no Reviews filter)" };
  filter.click();
  await sleep(2500);
  const heads = () => [...document.querySelectorAll("h1, h2, h3, h4, h5, h6, p, span, div")].filter((e) => vis(e) && e.children.length <= 2 && / (left|updated) a review on your listing$/.test(((e as HTMLElement).innerText || "").trim()));
  for (let i = 0; i < 6 && heads().length < limit; i++) {
    const more = [...document.querySelectorAll("button")].find((b) => vis(b) && /^Show more$/i.test((b.innerText || "").trim()));
    if (!more) break;
    more.click();
    await sleep(2000);
  }
  const seen = new Set<Element>();
  const out: Review[] = [];
  for (const h of heads()) {
    // the block: climb until it also holds the "ago"/date line
    let box: Element = h;
    for (let i = 0; i < 8 && box.parentElement; i++) {
      box = box.parentElement;
      if (lines(box).length >= 4) break;
    }
    if (seen.has(box)) continue;
    seen.add(box);
    const L = lines(box);
    const head = ((h as HTMLElement).innerText || "").trim();
    const m = head.match(/^(.*) (left|updated) a review on your listing$/) || [];
    const i0 = L.indexOf(head);
    const rest = L.slice(i0 + 1).filter((s) => !/^(Post a public response|Set up targeted offer|Show more)$/i.test(s));
    const whenI = rest.findIndex((s) => /\bago$|^(yesterday|today)$|^[A-Z][a-z]{2} \d{1,2}, \d{4}$/i.test(s));
    const listing = rest[0] || "";
    const body = whenI > 1 ? rest.slice(1, whenI) : rest.slice(1, 2);
    const when = whenI >= 0 ? rest[whenI] : "";
    const after = whenI >= 0 ? rest.slice(whenI + 1) : [];
    const starEl = box.querySelector("[aria-label*='star' i], [title*='star' i]");
    const starTxt = starEl ? starEl.getAttribute("aria-label") || starEl.getAttribute("title") || "" : "";
    const stars = Number((starTxt.match(/(\d(?:\.\d)?)\s*(?:out of|\/)\s*5/i) || [])[1]) || null;
    const person = box.querySelector("a[href*='/people/']");
    const buyerId = person ? ((person.getAttribute("href") || "").match(/\/people\/([^/?#]+)/) || [])[1] || "" : "";
    const canReply = [...box.querySelectorAll("button")].some((b) => /^Post a public response$/i.test((b.innerText || "").trim()));
    out.push({ n: out.length + 1, buyer: m[1] || "", buyer_id: buyerId, action: m[2] || "", listing, text: body.join(" "), when, stars, can_reply: canReply, response: canReply ? "" : after.join(" ").slice(0, 900) });
    if (out.length >= limit) break;
  }
  return { ok: true, reviews: out };
}

/** In the page: find the one review (by buyer name or profile id, and listing words), fill and (if post) submit the response. */
async function replyInPage(who: string, listing: string, text: string, post: boolean): Promise<{ ok: boolean; why?: string; buyer?: string; listing?: string; posted?: boolean }> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const vis = (e: Element) => !!(e as HTMLElement).offsetParent;
  const lc = (s: string) => String(s || "").toLowerCase().trim();
  const heads = [...document.querySelectorAll("h1, h2, h3, h4, h5, h6, p, span, div")].filter((e) => vis(e) && e.children.length <= 2 && / (left|updated) a review on your listing$/.test(((e as HTMLElement).innerText || "").trim()));
  const found: { box: Element; buyer: string; listing: string; btn: HTMLButtonElement | null }[] = [];
  for (const h of heads) {
    let box: Element = h;
    for (let i = 0; i < 8 && box.parentElement; i++) { box = box.parentElement; if (((box as HTMLElement).innerText || "").split("\n").filter((s) => s.trim()).length >= 4) break; }
    if (found.some((f) => f.box === box)) continue;
    const buyer = (((h as HTMLElement).innerText || "").match(/^(.*) (left|updated) a review/) || [])[1] || "";
    const person = box.querySelector("a[href*='/people/']");
    const id = person ? ((person.getAttribute("href") || "").match(/\/people\/([^/?#]+)/) || [])[1] || "" : "";
    if (lc(buyer) !== lc(who) && lc(id) !== lc(who)) continue;
    const L = ((box as HTMLElement).innerText || "").split("\n").map((s) => s.trim()).filter(Boolean);
    const lst = L[L.indexOf(((h as HTMLElement).innerText || "").trim()) + 1] || "";
    if (listing && !lc(lst).includes(lc(listing))) continue;
    const btn = ([...box.querySelectorAll("button")].find((b) => /^Post a public response$/i.test((b.innerText || "").trim())) as HTMLButtonElement) || null;
    found.push({ box, buyer, listing: lst, btn });
  }
  if (!found.length) return { ok: false, why: "no review from that buyer" + (listing ? " on that listing" : "") + " among the recent ones" };
  const open = found.filter((f) => f.btn);
  if (!open.length) return { ok: false, why: "that review already has a public response (Etsy allows one)" };
  if (open.length > 1) return { ok: false, why: "that buyer has " + open.length + " reviews without a response: give listing (words from its title) to pick one" };
  const f = open[0];
  if (!post) return { ok: true, buyer: f.buyer, listing: f.listing, posted: false };
  f.btn!.click();
  let ta: HTMLTextAreaElement | null = null;
  for (let i = 0; i < 30 && !ta; i++) { await sleep(200); ta = f.box.querySelector("textarea#publicResponse, textarea[name=publicResponse]") || document.querySelector("textarea#publicResponse"); }
  if (!ta) return { ok: false, why: "the response form did not open" };
  // type it the way a keyboard does (React only enables Post after real input events); fall back to the value setter
  ta.focus();
  ta.select();
  let typed = false;
  try { typed = document.execCommand("insertText", false, text); } catch { typed = false; }
  if (!typed || ta.value !== text) {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    set.call(ta, text);
    ta.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    ta.dispatchEvent(new Event("change", { bubbles: true }));
  }
  await sleep(500);
  if (ta.value !== text) return { ok: false, why: "the text did not stick in the response box" };
  const form = ta.closest("form") || f.box;
  let submit: HTMLButtonElement | null = null;
  for (let i = 0; i < 40; i++) { submit = [...form.querySelectorAll("button")].find((b) => b.type === "submit" && /Post a public response/i.test(b.innerText || "")) as HTMLButtonElement || null; if (submit && !submit.disabled) break; await sleep(250); }
  if (!submit || submit.disabled) return { ok: false, why: "the Post button stayed disabled (nothing was posted)" };
  submit.click();
  // done when Etsy marks the review "You responded" (or the form closes); "Loading" while it saves is not an error
  for (let i = 0; i < 60; i++) {
    await sleep(300);
    if (/\bYou responded\b/.test((f.box as HTMLElement).innerText || "")) return { ok: true, buyer: f.buyer, listing: f.listing, posted: true };
    const gone = !document.body.contains(ta) || !vis(ta);
    if (gone && i > 3) return { ok: true, buyer: f.buyer, listing: f.listing, posted: true };
  }
  const err = [...form.querySelectorAll("[role=alert], .wt-text-red, .wt-validation__message")].map((e) => ((e as HTMLElement).innerText || "").trim()).filter((t) => t && !/^loading/i.test(t))[0];
  return { ok: false, why: err ? "Etsy said: " + err.slice(0, 120) : "no confirmation after pressing Post: check the review before trying again" };
}

async function onDashboard(c: NativeCall): Promise<void> {
  const url = await Tab.currentUrl(c.tabId);
  if (/\/signin/.test(url)) throw new ToolError(signInText(c.pack));
  if (!/\/your\/shops\/me\/dashboard/.test(url)) throw new ToolError("the Shop Manager dashboard did not open");
}

export async function list(c: NativeCall) {
  await onDashboard(c);
  const a = (c.args.input || {}) as Record<string, any>;
  const limit = Math.max(1, Math.min(60, Number(a.limit) || 20));
  c.progress("reading reviews");
  const r = await Tab.inPage(c.tabId, readReviews, [limit]);
  if (!r.ok) throw new ToolError(r.why === "signin" ? signInText(c.pack) : String(r.why));
  let rs = r.reviews || [];
  if (a.unanswered) rs = rs.filter((x) => x.can_reply);
  const lines = rs.map((x) => x.n + ". " + x.buyer + (x.stars ? " (" + x.stars + "★)" : "") + ", " + x.when + ", on \"" + x.listing.slice(0, 70) + "\": \"" + x.text.slice(0, 300) + "\"" + (x.can_reply ? " [no response yet]" : x.response ? " [responded]" : ""));
  return { text: (lines.length ? lines.join("\n") : "no reviews found") + "\nTo thank a buyer: etsy_reply_review with buyer (the name as shown) and text.", data: { reviews: rs } };
}

export async function reply(c: NativeCall) {
  await onDashboard(c);
  const a = (c.args.input || {}) as Record<string, any>;
  const who = String(a.buyer || "").trim();
  const listing = String(a.listing || "").trim();
  const text = String(a.text || "").trim();
  const post = a.post === true;
  if (!who) throw new ToolError("buyer is required (the name shown on the review, or their profile id)");
  if (!text) throw new ToolError("text is required");
  if (text.length > 840) throw new ToolError("text is " + text.length + " characters; Etsy allows 840");
  c.progress("finding the review");
  await Tab.inPage(c.tabId, readReviews, [40]); // shows the Reviews filter and loads more
  // posting: bring the Duo MCP tab to the front for that moment. A background tab gets no animation frames, and Etsy's
  // form only turns its Post button on in one (2026-12-21: "Post button stayed disabled" in kc-local's browser only)
  let back: number | null = null;
  if (post) {
    try {
      const me = await chrome.tabs.get(c.tabId);
      const [cur] = await chrome.tabs.query({ active: true, windowId: me.windowId });
      if (cur && cur.id != null && cur.id !== c.tabId) back = cur.id;
      await chrome.tabs.update(c.tabId, { active: true });
      await Tab.sleep(400);
    } catch { /* still try */ }
  }
  let r: Awaited<ReturnType<typeof replyInPage>>;
  try {
    r = await Tab.inPage(c.tabId, replyInPage, [who, listing, text, post]);
  } finally {
    if (back != null) await chrome.tabs.update(back, { active: true }).catch(() => undefined);
  }
  if (!r.ok) throw new ToolError(String(r.why));
  if (!r.posted) return { text: "CHECK (nothing posted): would post this public response under " + r.buyer + "'s review of \"" + (r.listing || "").slice(0, 70) + "\" (" + text.length + "/840 characters). Once posted, the buyer can no longer edit the review. Call again with post: true to post it.", data: { posted: false } };
  return { text: "ok posted a public response under " + r.buyer + "'s review of \"" + (r.listing || "").slice(0, 70) + "\"", data: { posted: true } };
}
