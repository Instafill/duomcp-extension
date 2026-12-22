// etsy.editor.run / etsy.editor.read: drive Etsy's listing editor through the page code (page/*.js, injected by the
// manifest as a MAIN-world content script on /your/shops/me/*, global window.duoEtsy). The page code fills, reads back,
// saves and publishes; this side maps the tool input, waits for the editor, polls long runs and reports.
import type { NativeCall } from "../index";
import { toPlan, parseReport, type Mode } from "./plan";
import * as Tab from "../../tab";
import { ToolError, signInText } from "../../errors";
import { fetchFile } from "../../files";

/** Wait until the page code is there and the editor has rendered its title field. */
async function editorReady(c: NativeCall, ms = 30000): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    const s = await Tab.inPage(c.tabId, () => {
      const E = (window as any).duoEtsy;
      const blocked = E && E.blocked ? E.blocked() : "";
      return { api: !!(E && E.run), editor: !!document.getElementById("listing-title-input"), blocked, path: location.pathname };
    }, []).catch(() => ({ api: false, editor: false, blocked: "", path: "" }));
    if (s.blocked) throw new ToolError(/sign-in/.test(s.blocked) ? signInText(c.pack) : "STOP " + s.blocked);
    if (s.api && s.editor) return;
    if (/\/signin/.test(s.path)) throw new ToolError(signInText(c.pack));
    if (Date.now() - t0 > ms) throw new ToolError(s.api ? "the listing editor did not load (is the listing id right, and is it your listing?)" : "the Duo MCP page code is not in the Etsy tab: reload the extension");
    await Tab.sleep(700);
  }
}

export async function run(c: NativeCall) {
  const mode = String(c.args.mode || "create") as Mode;
  if (!["create", "edit", "copy"].includes(mode)) throw new ToolError("unknown mode " + mode);
  const input = { ...((c.args.input || {}) as Record<string, any>) };
  if (Array.isArray(input.photo_urls)) {
    const refs = input.photo_urls;
    const got = [];
    for (let n = 0; n < refs.length; n++) {
      const x = refs[n];
      if (x && typeof x === "object" && typeof x.file === "string") { c.progress("fetching photo " + (n + 1) + "/" + refs.length); got.push(await fetchFile(x)); }
      else got.push(x);
    }
    input.photo_urls = got;
  }
  const plan = toPlan(mode, input);
  await editorReady(c);
  c.progress("filling the listing editor");
  let text: string = await Tab.inPage(c.tabId, (p: any) => (window as any).duoEtsy.run(p), [plan]);
  const t0 = Date.now();
  while (/RUNNING at "/.test(text) && Date.now() - t0 < 15 * 60000) {
    const at = (text.match(/RUNNING at "([^"]+)"/) || [])[1];
    c.progress("working on " + (at || "the listing"));
    let next: string | null = null;
    try { next = await Tab.inPage(c.tabId, () => { const E = (window as any).duoEtsy; return E && E.job ? E.wait(25000) : null; }, []); } catch { next = null; }
    if (next == null) break; // the page moved on (a save or publish loaded another page)
    text = next;
  }
  // After a save or publish the editor is gone; the listings page says what became of it.
  if (/RUNNING at "/.test(text) || ((plan.publish || plan.saveDraft) && !/listing-editor/.test(await Tab.currentUrl(c.tabId)))) {
    await Tab.sleep(1500);
    const res = await Tab.inPage(c.tabId, () => { const E = (window as any).duoEtsy; return E && E.result ? E.result() : null; }, []).catch(() => null);
    if (res) text += "\n" + res;
  }
  const o = parseReport(text);
  if (!o.ok) throw new ToolError(text);
  return { text, data: { listing_id: o.listingId ?? null, status: o.status ?? null, published: o.published, saved_draft: o.saved, failed_steps: o.failed } };
}

export async function read(c: NativeCall) {
  await editorReady(c);
  await Tab.sleep(400);
  const st = await Tab.inPage(c.tabId, () => (window as any).duoEtsy.read(), []);
  const id = (String(st?.url || "").match(/listing-editor\/edit\/(\d+)/) || [])[1];
  const lines = [
    "listing " + (id || "?") + ": " + (st.title || "(no title)"),
    "price " + (st.price || "-") + ", quantity " + (st.quantity || "-") + ", sku " + (st.sku || "-") + ", photos " + st.photos,
    "tags (" + (st.tags || []).length + "): " + (st.tags || []).join(", "),
    "category: " + (st.category || "-"),
    st.variationNames && st.variationNames.length ? "variations: " + st.variationNames.join(" / ") + ", " + (st.rows || []).length + " rows" : "no variations",
    "processing: " + (st.processing || "-") + "; shipping: " + (st.shipping || "-") + "; returns: " + (st.returns || "-"),
  ];
  return { text: lines.join("\n"), data: { listing_id: id || null, ...st } };
}
