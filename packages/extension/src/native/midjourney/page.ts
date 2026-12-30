// Functions that run INSIDE a midjourney.com page (world MAIN, through chrome.scripting): each is self-contained, since
// Chrome serialises the function alone. Ported from PostersHQ's Midjourney extension (tools/mj-api-extension, proven on
// 145 jobs, 2026-12-17..21): the page's own JSON endpoints answer with the signed-in session and need the header
// x-csrf-protection: 1.

/** Who is signed in: the user id the page carries in its HTML, and whether Midjourney answers for that user. 'in' and
 * 'out' only on a clear signal; a challenge page ("verify you are human") is reported as such. */
export async function pageInfo(): Promise<{ state: "in" | "out" | "unknown" | "challenge"; userId?: string; text?: string }> {
  const body = (document.body && document.body.innerText) || "";
  if (/verify you are human|just a moment|checking your browser/i.test(document.title + " " + body.slice(0, 2000))) return { state: "challenge", text: document.title };
  const html = document.documentElement.innerHTML;
  const at = html.indexOf("firebase");
  const m = at < 0 ? null : html.slice(at, at + 400).match(/\bid[\\":]+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/);
  const head = (document.querySelector("header, nav") || document.body) as HTMLElement | null;
  const outPage = !!head && /log in|sign up|sign in/i.test((head.innerText || "").slice(0, 3000)) && !document.querySelector('a[href="/organize"]');
  if (!m) return { state: outPage ? "out" : "unknown" };
  const r = await fetch("/api/user-mutable-state", { credentials: "include", headers: { "x-csrf-protection": "1" } }).catch(() => null);
  if (r && r.ok) return { state: "in", userId: m[1] };
  if (r && (r.status === 401 || r.status === 403)) return { state: "out" };
  return { state: "unknown", userId: m[1] };
}

export interface MjListed { id: string; type: string; parent_id: string | null; parent_grid: number | null; cmd: string; t: string; queue?: "running" | "waiting" }

/** The user's newest jobs from the page's own list, plus what Midjourney is running or has waiting. */
export async function pageRecent(userId: string, size: number): Promise<{ jobs?: MjListed[]; running?: number; waiting?: number; error?: string }> {
  const H = { "x-csrf-protection": "1" };
  const r = await fetch(`/api/imagine?user_id=${userId}&page_size=${size || 40}`, { credentials: "include", headers: H }).catch(() => null);
  if (!r || !r.ok) return { error: "the job list answered " + (r ? r.status : "nothing") };
  const j = await r.json();
  const one = (d: any) => ({ id: d.id || d.job_id, type: d.job_type || "", parent_id: d.parent_id || null, parent_grid: d.parent_grid ?? null, cmd: String(d.full_command || d.prompt || d.command || "").slice(0, 600), t: d.enqueue_time || d.created_at || d.time || "" });
  const jobs: any[] = (j.data || []).map(one);
  const q = await fetch("/api/user-queue", { credentials: "include", headers: H }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
  let running = 0, waiting = 0;
  if (q) {
    for (const [list, name] of [[q.running || [], "running"], [q.waiting || [], "waiting"]] as const) {
      for (const d of list) {
        if (name === "running") running++; else waiting++;
        const o = one(d);
        const have = jobs.find((x) => x.id === o.id);
        if (have) have.queue = name; else if (o.id) jobs.push({ ...o, queue: name });
      }
    }
  }
  return { jobs, running, waiting };
}

/** Sends the job through the page and returns what Midjourney itself answered to the click: the page's fetch is wrapped
 * BEFORE the click so this window's own answer to POST /api/submit-jobs is read. `preclick: true` = nothing was sent. */
export async function pageSubmit(kind: string, prompt: string, imageUrl: string | null, mode: string | null, hd: boolean): Promise<any> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async <T,>(f: () => T, ms = 15000): Promise<T | null> => { for (let t = 0; t < ms; t += 250) { const v = f(); if (v) return v; await sleep(250); } return null; };
  const setVal = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
    const p = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(p, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const signedOut = () => /log in|sign up/i.test(((document.querySelector("header, nav") || document.body) as HTMLElement).innerText.slice(0, 3000)) && !document.querySelector('a[href="/organize"]');
  const pre = (error: string) => ({ error, preclick: true });
  const w = window as any;
  w.__mjCap = [];
  if (!w.__mjWrapped) {
    const orig = window.fetch;
    window.fetch = async function (this: any, ...a: any[]) {
      const first = a[0];
      const url = String((first && first.url) || first);
      let req: string | null = null;
      if (/\/api\/submit-jobs/.test(url)) {
        const body = a[1] && a[1].body;
        req = typeof body === "string" ? body : first && first.clone ? await first.clone().text().catch(() => null) : null;
        if (req === null) req = "";
      }
      const res = await (orig as any).apply(this, a);
      if (req !== null) {
        res.clone().json().then((j: any) => w.__mjCap.push({ status: res.status, req: (req as string).slice(0, 20000), res: j })).catch(() => w.__mjCap.push({ status: res.status, req: (req as string).slice(0, 20000), res: null }));
      }
      return res;
    } as any;
    w.__mjWrapped = true;
  }
  let at = 0;
  const answers = async () => {
    for (let t = 0; t < 60000 && !w.__mjCap.length; t += 250) await sleep(250);
    await sleep(2500); // a second answer would show here
    const notice = [...document.querySelectorAll("[role=alert],[class*=toast]")].map((e) => (e as HTMLElement).innerText).join(" ").slice(0, 300);
    return { answers: w.__mjCap.slice(), at, notice };
  };
  if (kind === "upscale" || kind === "vary") {
    const label = (b: Element) => (b.getAttribute("aria-label") || "").toLowerCase();
    const match = (b: Element) => {
      const l = label(b);
      if (kind === "vary") return l === "vary " + mode;
      if (mode === "4k") return l.includes("upscale") && l.includes("4k");
      return l.includes("upscale") && l.includes(String(mode));
    };
    const btn = await waitFor(() => [...document.querySelectorAll("button")].find((b) => match(b) && !(b as HTMLButtonElement).disabled), 25000);
    if (!btn) {
      if (signedOut()) return pre("signed out of Midjourney");
      return pre(`no "${kind} ${mode}" button on the job page (buttons: ` + [...document.querySelectorAll("button[aria-label]")].map((b) => b.getAttribute("aria-label")).filter((l) => /upscale|vary|rerun/i.test(String(l))).join("|") + ")");
    }
    at = Date.now();
    (btn as HTMLButtonElement).click();
    return answers();
  }
  let box: HTMLTextAreaElement | null;
  if (kind === "edit") {
    const link = await waitFor(() => document.querySelector('input[placeholder="https://..."]') as HTMLInputElement | null);
    if (!link) return pre(signedOut() ? "signed out of Midjourney" : "no image link field on the editor");
    setVal(link, String(imageUrl));
    await sleep(300);
    const add = [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === "Add image");
    if (!add) return pre("no Add image button");
    add.click();
    box = await waitFor(() => document.querySelector('textarea[placeholder^="Describe changes"]') as HTMLTextAreaElement | null, 30000);
    if (!box) return pre('the image was not taken (no "Describe changes" box): is the link a public picture?');
  } else {
    box = await waitFor(() => document.querySelector('textarea#desktop_input_bar, textarea[placeholder="Prompt"]') as HTMLTextAreaElement | null);
    if (!box) return pre(signedOut() ? "signed out of Midjourney" : "no prompt box on /imagine");
  }
  await sleep(500);
  setVal(box, prompt);
  await sleep(300);
  if (kind === "edit") {
    // The Edit page starts with HD ON, shown as the chip "Remove HD"; no button puts it back once removed.
    const chip = () => document.querySelector('button[aria-label="Remove HD"]') as HTMLButtonElement | null;
    if (!hd) {
      if (chip()) { chip()!.click(); await sleep(400); }
      if (chip()) return pre("HD is still on and could not be removed");
    } else if (!chip()) return pre('hd: true, but HD is not on in this editor (no "Remove HD" chip)');
  }
  w.__mjCap = [];
  at = Date.now();
  box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
  return answers();
}

/** Is the job's first picture there? A failure is read only when Midjourney itself no longer has the job. */
export async function pageReady(mjJob: string, userId: string | null): Promise<{ ready?: boolean; error?: string; queue?: string }> {
  const r = await fetch(`https://cdn.midjourney.com/${mjJob}/0_0.png`, { method: "HEAD" }).catch(() => null);
  if (r && r.ok && +(r.headers.get("content-length") || 0) > 100000) return { ready: true };
  if (!userId) return { ready: false };
  const H = { "x-csrf-protection": "1" };
  const q = await fetch("/api/user-queue", { credentials: "include", headers: H }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
  if (!q) return { ready: false };
  if ((q.running || []).some((d: any) => (d.id || d.job_id) === mjJob)) return { ready: false, queue: "running" };
  if ((q.waiting || []).some((d: any) => (d.id || d.job_id) === mjJob)) return { ready: false, queue: "waiting" };
  const l = await fetch(`/api/imagine?user_id=${userId}&page_size=40`, { credentials: "include", headers: H }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
  if (!l || (l.data || []).some((d: any) => d.id === mjJob)) return { ready: false };
  const notice = [...document.querySelectorAll("[role=alert],[class*=toast]")].map((e) => (e as HTMLElement).innerText).join(" ");
  if (/failed|banned|not allowed|moderat|run out/i.test(notice)) return { error: "Midjourney no longer has the job: " + notice.slice(0, 160) };
  return { ready: false };
}

/** A Midjourney folder by id, or by name (made, private, when it does not exist). */
export async function pageFolder(target: string): Promise<{ id?: string; error?: string; made?: boolean }> {
  const H = { "x-csrf-protection": "1" };
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(target)) return { id: target };
  const list = async () => {
    const r = await fetch("/api/project-catalog", { credentials: "include", headers: H }).catch(() => null);
    if (!r || !r.ok) return null;
    return (((await r.json()).projects || []) as any[]).filter((p) => p.title === target && p.status !== "deleted" && p.status !== "archived");
  };
  let found = await list();
  if (found === null) return { error: "could not read the folder list" };
  let made = false;
  if (!found.length) {
    const r = await fetch("/api/projects", { method: "POST", credentials: "include", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ title: target, visibility: "private" }) }).catch(() => null);
    if (!r || !r.ok) return { error: "could not make the folder (" + (r ? r.status : "no answer") + ")" };
    made = true;
    found = (await list()) || [];
  }
  return found.length ? { id: found[0].id, made } : { error: "the folder is not in the list after making it" };
}

export async function pageAddToFolder(folderId: string, mjJob: string, indexes: number[]): Promise<{ ok?: boolean; error?: string }> {
  const images = indexes.map((i) => ({ job_id: mjJob, grid_index: i }));
  const r = await fetch("/api/projects", { method: "PUT", credentials: "include", headers: { "x-csrf-protection": "1", "Content-Type": "application/json" }, body: JSON.stringify({ project_id: folderId, images }) }).catch(() => null);
  return r && r.ok ? { ok: true } : { error: "adding to the folder answered " + (r ? r.status : "nothing") };
}

/** Uploads a picture the way midjourney.com's own prompt-bar upload does (read from the site's code, 2026-12-29:
 * `_D` → `gMe("storage-upload-file")`): POST /api/storage-upload-file, a form with `file` and `optimistic_id` (the
 * file's SHA-256 in hex), header X-CSRF-Protection: 1. Midjourney answers {shortUrl, bucketPathname}; the short link is
 * what the site puts in a prompt as an image reference. An error answer may carry {error} ("banned", "image_denied"). */
export async function pageUpload(b64: string, type: string, name: string): Promise<{ url?: string; path?: string; status?: number; error?: string }> {
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  const d = await crypto.subtle.digest("SHA-256", u8);
  const hash = Array.from(new Uint8Array(d)).map((x) => x.toString(16).padStart(2, "0")).join("");
  const fd = new FormData();
  fd.append("file", new File([u8], name, { type }));
  fd.append("optimistic_id", hash);
  const r = await fetch("/api/storage-upload-file", { method: "POST", credentials: "include", headers: { "X-CSRF-Protection": "1" }, body: fd }).catch(() => null);
  if (!r) return { error: "Midjourney's upload did not answer" };
  const t = await r.text().catch(() => "");
  let j: any = null;
  try { j = JSON.parse(t); } catch { /* not JSON */ }
  if (r.ok && j && typeof j.shortUrl === "string") return { url: j.shortUrl, path: typeof j.bucketPathname === "string" ? j.bucketPathname : undefined, status: r.status };
  const why = j && typeof j.error === "string" ? j.error : "";
  return { status: r.status, error: "Midjourney's upload answered " + r.status + (why ? " (" + String(why).slice(0, 80) + ")" : "") };
}
