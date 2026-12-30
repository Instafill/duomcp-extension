// Midjourney (midjourney.com has no public API): the tools work through the site's own pages, signed in as the user.
// Ported from PostersHQ's Midjourney extension (tools/mj-api-extension, 2026-12-17), which ran 145 jobs:
//  - A job is sent from its own focused window (a background tab's timers are slowed): /imagine, /editor, or the job's
//    page for upscale and vary.
//  - WHICH job a click made is read from Midjourney's own answer to that click (POST /api/submit-jobs, read by wrapping
//    the page's fetch before the click): exactly one answer with exactly one job id, to a request that carries this
//    prompt (or the source job and version). Anything else is "sent, Midjourney id unknown": nothing is guessed.
//  - Reading (status, a job, recent jobs, folders) uses Duo MCP's own tab, without a window.
// Midjourney's terms do not allow automated use: the tools page says so, and the user who turns the site on keeps that
// risk. Spending is capped here (MAX_SUBMITS a day) whatever the agent asks.
import type { NativeCall } from "../index";
import * as Tab from "../../tab";
import * as Pacer from "../../pacer";
import { ToolError } from "../../errors";
import { pageInfo, pageRecent, pageSubmit, pageReady, pageFolder, pageAddToFolder, pageUpload } from "./page";
import { fetchFile, putFile, sha256, type FileRef } from "../../files";
import { judgeAnswers, crossCheck, type Job } from "./judge";
export { judgeAnswers };

export const MAX_SUBMITS = 150; // jobs sent per day (local time), all tools together
export const MAX_UPLOADS = 100; // pictures uploaded to Midjourney per day (mj_upload)
const HOME = "https://www.midjourney.com/imagine";
import { UUID } from "./judge";
const cdn = (job: string, n: number) => `https://cdn.midjourney.com/${job}/0_${n}.png`;
const sleep = Tab.sleep;

type Input = Record<string, any>;
const inputOf = (c: NativeCall): Input => ((c.args && (c.args as any).input) || {}) as Input;

// ---- the Duo MCP tab, on midjourney.com (loaded only when it is not there already) ----
async function onSite(c: NativeCall): Promise<{ userId: string }> {
  const url = await Tab.currentUrl(c.tabId);
  // reused only when the page answers: a background tab the browser put to sleep is loaded again
  if (!/^https:\/\/www\.midjourney\.com\//.test(url) || !(await Tab.awake(c.tabId))) {
    const { paceNav } = await import("../../interp");
    await paceNav(c.pack, c.progress);
    await Pacer.refresh(c.pack);
    c.progress("opening midjourney.com");
    await Tab.load(c.tabId, HOME);
    await sleep(2000);
  }
  return signedIn(c, c.tabId);
}

async function signedIn(c: NativeCall, tabId: number): Promise<{ userId: string }> {
  // one request of the page's own: 25 s is ample, and a tab that does not answer must not hold the browser for 90
  let info = await Tab.inPage(tabId, pageInfo, [], 25000);
  for (let i = 0; i < 4 && info.state === "unknown"; i++) { await sleep(1500); info = await Tab.inPage(tabId, pageInfo, [], 25000); }
  if (info.state === "challenge") {
    await Pacer.trip(c.pack, "Midjourney showed a human check");
    throw new ToolError("Midjourney showed a \"verify you are human\" page: Midjourney is stopped in Duo MCP until midnight. Open midjourney.com yourself to clear it.");
  }
  if (info.state === "out") throw new ToolError("signed out of Midjourney: sign in at midjourney.com in this browser, then try again");
  if (info.state !== "in" || !info.userId) throw new ToolError("could not read the Midjourney page (not known to be signed out); try again in a minute");
  return { userId: info.userId };
}

// ---- the daily cap on jobs sent ----
async function countSubmit(): Promise<void> {
  const day = new Date().toDateString();
  const { mjSubmits } = (await chrome.storage.local.get("mjSubmits")) as { mjSubmits?: { day: string; n: number } };
  const n = mjSubmits && mjSubmits.day === day ? mjSubmits.n : 0;
  if (n >= MAX_SUBMITS) throw new ToolError(`rate limit: ${MAX_SUBMITS} Midjourney jobs sent today, the daily cap; it opens again at midnight`);
  await chrome.storage.local.set({ mjSubmits: { day, n: n + 1 } });
}

// ---- a window of its own for sending ----
async function openWindow(url: string): Promise<{ winId: number; tabId: number }> {
  const win = await chrome.windows.create({ url, focused: true, width: 1400, height: 900 });
  const tabId = win!.tabs![0].id!;
  for (let i = 0; i < 60; i++) { if ((await chrome.tabs.get(tabId)).status === "complete") break; await sleep(500); }
  await sleep(2500);
  return { winId: win!.id!, tabId };
}

async function waitReady(c: NativeCall, tabId: number, mj: string, userId: string, minutes: number): Promise<{ ready: boolean; error?: string }> {
  const end = Date.now() + minutes * 60000;
  for (let i = 0; Date.now() < end; i++) {
    const r = await Tab.inPage(tabId, pageReady, [mj, userId]).catch(() => null);
    if (r && r.ready) return { ready: true };
    if (r && r.error) return { ready: false, error: r.error };
    if (i % 6 === 0) c.progress(`Midjourney is ${r && r.queue ? r.queue : "working"} on ${mj.slice(0, 8)} (${i * 5} s)`);
    await sleep(5000);
  }
  return { ready: false };
}

async function addToFolder(tabId: number, folder: string, mj: string, indexes: number[]): Promise<{ folder_id?: string; folder_error?: string }> {
  try {
    const f = await Tab.inPage(tabId, pageFolder, [folder]);
    if (!f || !f.id) return { folder_error: (f && f.error) || "no answer from the page" };
    const a = await Tab.inPage(tabId, pageAddToFolder, [f.id, mj, indexes]);
    return a && a.ok ? { folder_id: f.id } : { folder_id: f.id, folder_error: (a && a.error) || "no answer from the page" };
  } catch (e: any) {
    return { folder_error: String(e?.message || e) };
  }
}

const count = (kind: string) => (kind === "upscale" ? 1 : 4);
const resultOf = (kind: string, mj: string, extra: Record<string, unknown>) => {
  const images = Array.from({ length: count(kind) }, (_, n) => cdn(mj, n));
  return { job: mj, kind, url: `https://www.midjourney.com/jobs/${mj}`, images, indexes: images.map((_, n) => n), ...extra };
};

/** imagine, edit, upscale, vary: send one job, then (unless wait is false) wait for its pictures. */
async function submit(c: NativeCall, kind: "imagine" | "edit" | "upscale" | "vary"): Promise<{ text: string; data: unknown }> {
  const i = inputOf(c);
  const prompt = String(i.prompt || "").trim();
  if (kind === "imagine" || kind === "edit") {
    if (!prompt) throw new ToolError("prompt is empty");
    if (/(^|\s)--(r|repeat)\b/i.test(prompt) || /\{[^}]*,[^}]*\}/.test(prompt)) throw new ToolError("refused: --repeat and {a, b} permutations make several jobs from one call; send one call per job");
  }
  if (kind === "edit" && !/^https:\/\//.test(String(i.image_url || ""))) throw new ToolError("image_url must be a public https link to a picture");
  const source = String(i.job || "");
  if ((kind === "upscale" || kind === "vary") && !UUID.test(source)) throw new ToolError("job must be a Midjourney job id (36 characters, from an earlier result)");
  const index = Math.max(0, Math.min(3, Number(i.index ?? 0) | 0));
  const mode = kind === "upscale" ? "4k" : kind === "vary" ? String(i.strength || "subtle") : null;
  const job: Job = { kind, prompt, image_url: i.image_url, source_job: source, source_index: index };
  const url = kind === "edit" ? "https://www.midjourney.com/editor" : kind === "imagine" ? HOME : `https://www.midjourney.com/jobs/${source}?index=${index}`;
  const wait = i.wait === true; // default: answer once Midjourney has the job; mj_job is the in-progress poll

  await countSubmit();
  c.progress("opening a Midjourney window");
  const w = await openWindow(url);
  try {
    const { userId } = await signedIn(c, w.tabId);
    c.progress("sending to Midjourney");
    let s: any;
    try {
      s = await Tab.inPage(w.tabId, pageSubmit, [kind, prompt, i.image_url || null, mode, !!i.hd], 150000);
    } catch (e: any) {
      throw new ToolError("unknown-id: the page was lost after the click (" + String(e?.message || e).slice(0, 80) + "). Check mj_recent before sending it again.");
    }
    if (!s) throw new ToolError("unknown-id: no answer from the page. Check mj_recent before sending it again.");
    if (s.error) throw new ToolError(s.error);
    const j = judgeAnswers(job, s.answers);
    if (j.error) throw new ToolError(j.error + (s.notice ? " Midjourney said: " + s.notice : ""));
    const mj = j.mj!;
    if (!wait) {
      // the folder takes the job's pictures while they are still being made (checked live 2026-12-22); a refusal is reported
      const folder = i.folder ? await addToFolder(w.tabId, String(i.folder), mj, Array.from({ length: count(kind) }, (_, n) => n)) : {};
      const fe = (folder as any).folder_error ? ` Folder: ${(folder as any).folder_error} (use mj_folder_add once it is ready).` : "";
      return { text: `Sent to Midjourney as job ${mj}. Call mj_job with it until the pictures are ready.${fe}`, data: resultOf(kind, mj, { ready: false, ...folder }) };
    }

    c.progress(`sent as ${mj.slice(0, 8)}; waiting for the pictures`);
    const minutes = Math.max(1, Math.min(20, Number(i.wait_minutes || 15)));
    const r = await waitReady(c, w.tabId, mj, userId, minutes);
    if (r.error) throw new ToolError(`job ${mj}: ${r.error}`);
    let check: string | null = null;
    const l = await Tab.inPage(w.tabId, pageRecent, [userId, 40]).catch(() => null);
    const listed = l && l.jobs && l.jobs.find((x) => x.id === mj);
    if (listed) check = crossCheck(job, listed);
    if (check) throw new ToolError(`cross-check failed: Midjourney job ${mj.slice(0, 8)} is ${check}; it may not be this call's job`);
    let folder: Record<string, unknown> = {};
    if (r.ready && i.folder) folder = await addToFolder(w.tabId, String(i.folder), mj, Array.from({ length: count(kind) }, (_, n) => n));
    const data = resultOf(kind, mj, { ready: r.ready, ...folder });
    if (!r.ready) return { text: `Sent as job ${mj}, not ready after ${minutes} min. Call mj_job with it later.`, data };
    return { text: `Done: Midjourney job ${mj}, ${count(kind)} picture(s).\n` + (data.images as string[]).join("\n") + ((folder as any).folder_error ? `\nFolder: ${(folder as any).folder_error}` : (folder as any).folder_id ? `\nAdded to the folder.` : ""), data };
  } finally {
    chrome.windows.remove(w.winId).catch(() => undefined);
  }
}

export const imagine = (c: NativeCall) => submit(c, "imagine");
export const edit = (c: NativeCall) => submit(c, "edit");
export const upscale = (c: NativeCall) => submit(c, "upscale");
export const vary = (c: NativeCall) => submit(c, "vary");

export async function status(c: NativeCall): Promise<{ text: string; data: unknown }> {
  const { userId } = await onSite(c);
  const l = await Tab.inPage(c.tabId, pageRecent, [userId, 1]);
  const day = new Date().toDateString();
  const { mjSubmits } = (await chrome.storage.local.get("mjSubmits")) as { mjSubmits?: { day: string; n: number } };
  const sent = mjSubmits && mjSubmits.day === day ? mjSubmits.n : 0;
  const data = { signed_in: true, running: l.running ?? null, waiting: l.waiting ?? null, sent_today: sent, daily_cap: MAX_SUBMITS };
  return { text: `Signed in to Midjourney. Running ${data.running ?? "?"}, waiting ${data.waiting ?? "?"}. Sent today through Duo MCP: ${sent} of ${MAX_SUBMITS}.`, data };
}

export async function job(c: NativeCall): Promise<{ text: string; data: unknown }> {
  const id = String(inputOf(c).job || "");
  if (!UUID.test(id)) throw new ToolError("job must be a Midjourney job id (36 characters)");
  const pics = async () => { const h = await fetch(cdn(id, 0), { method: "HEAD" }).catch(() => null); return !!h && h.ok && +(h.headers.get("content-length") || 0) > 100000; };
  // Midjourney's picture server answers this worker itself, so "ready" never waits for the page. Edge puts the idle Duo
  // MCP tab to sleep, and a poll that asked the page first stood still for 90 s while a finished 4K upscale waited
  // (2026-12-22). The page is asked for the list entry (type, prompt, parent) only when it answers at once.
  if (await pics()) {
    const live = /^https:\/\/www\.midjourney\.com\//.test(await Tab.currentUrl(c.tabId)) && (await Tab.awake(c.tabId));
    const info = live ? await Tab.inPage(c.tabId, pageInfo, [], 15000).catch(() => null) : null;
    const l = info && info.state === "in" && info.userId ? await Tab.inPage(c.tabId, pageRecent, [info.userId, 100], 20000).catch(() => null) : null;
    return jobAnswer(id, { ready: true }, l && l.jobs ? l.jobs.find((x) => x.id === id) : undefined);
  }
  const { userId } = await onSite(c);
  // the in-progress poll: wait up to wait_seconds (default 40, under the MCP answer window) for the first picture,
  // checking Midjourney's picture server from here (no page work while waiting)
  const until = Date.now() + 1000 * Math.max(0, Math.min(45, Number(inputOf(c).wait_seconds ?? 40)));
  for (let k = 0; Date.now() < until; k++) {
    if (await pics()) break;
    if (k % 3 === 0) {
      const q = await Tab.inPage(c.tabId, pageReady, [id, userId]).catch(() => null);
      if (q && (q.ready || q.error)) break;
      c.progress(`Midjourney: ${q && q.queue ? q.queue : "working"}`);
    }
    await sleep(4000);
  }
  const r = await Tab.inPage(c.tabId, pageReady, [id, userId]);
  const l = await Tab.inPage(c.tabId, pageRecent, [userId, 100]).catch(() => null);
  return jobAnswer(id, r, l && l.jobs ? l.jobs.find((x) => x.id === id) : undefined);
}

function jobAnswer(id: string, r: { ready?: boolean; error?: string; queue?: string }, listed: { type: string; cmd: string; parent_id?: unknown; parent_grid?: unknown; t?: unknown } | undefined): { text: string; data: unknown } {
  const kind = listed && /upscal/i.test(listed.type) ? "upscale" : "grid";
  const data: Record<string, unknown> = { job: id, ready: !!r.ready, queue: r.queue || null, error: r.error || null, url: `https://www.midjourney.com/jobs/${id}` };
  if (listed) Object.assign(data, { type: listed.type, prompt: listed.cmd, parent_job: listed.parent_id, parent_index: listed.parent_grid, enqueued: listed.t });
  if (r.ready) data.images = Array.from({ length: kind === "upscale" ? 1 : 4 }, (_, n) => cdn(id, n));
  const text = r.ready ? `Job ${id} is ready.\n` + (data.images as string[]).join("\n") : r.error ? `Job ${id}: ${r.error}` : `Job ${id} is not ready yet${r.queue ? " (" + r.queue + " in Midjourney)" : ""}: call mj_job again.`;
  return { text, data };
}

export async function recent(c: NativeCall): Promise<{ text: string; data: unknown }> {
  const limit = Math.max(1, Math.min(200, Number(inputOf(c).limit || 20) | 0));
  const { userId } = await onSite(c);
  const l = await Tab.inPage(c.tabId, pageRecent, [userId, limit]);
  if (l.error) throw new ToolError(l.error);
  const jobs = (l.jobs || []).slice(0, limit + (l.running || 0) + (l.waiting || 0));
  const text = jobs.length ? jobs.map((j) => `${j.id} ${j.type || ""}${j.queue ? " [" + j.queue + "]" : ""} ${j.t ? String(j.t).slice(0, 16) : ""} ${j.cmd.slice(0, 80)}`).join("\n") : "No jobs.";
  return { text, data: { jobs, running: l.running, waiting: l.waiting } };
}

export async function folder(c: NativeCall): Promise<{ text: string; data: unknown }> {
  const i = inputOf(c);
  const id = String(i.job || "");
  if (!UUID.test(id)) throw new ToolError("job must be a Midjourney job id (36 characters)");
  const name = String(i.folder || "").trim();
  if (!name) throw new ToolError("folder is empty");
  const indexes = Array.isArray(i.indexes) && i.indexes.length ? i.indexes.map((n: any) => Math.max(0, Math.min(3, Number(n) | 0))) : [0, 1, 2, 3];
  await onSite(c);
  const r = await addToFolder(c.tabId, name, id, indexes);
  if (!r.folder_id || r.folder_error) throw new ToolError("folder: " + (r.folder_error || "not found"));
  return { text: `Added ${indexes.length} picture(s) of ${id} to the folder.`, data: { job: id, folder_id: r.folder_id, indexes } };
}

/** Hands the pictures to a place the caller names (Midjourney's picture server refuses servers, so a caller that keeps
 * the files, like a picture library, has the browser fetch and upload them). `upload_url` holds {n} for the version. */
export async function save(c: NativeCall): Promise<{ text: string; data: unknown }> {
  const i = inputOf(c);
  const id = String(i.job || "");
  if (!UUID.test(id)) throw new ToolError("job must be a Midjourney job id (36 characters)");
  const tpl = String(i.upload_url || "");
  let u: URL;
  try { u = new URL(tpl.replace("{n}", "0")); } catch { throw new ToolError("upload_url is not a link"); }
  const local = u.protocol === "http:" && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname);
  if (u.protocol !== "https:" && !local) throw new ToolError("upload_url must be https (or http on this computer)");
  if (!tpl.includes("{n}")) throw new ToolError("upload_url must contain {n}, the picture's version (0-3)");
  const indexes: number[] = Array.isArray(i.indexes) && i.indexes.length ? i.indexes.map((n: any) => Math.max(0, Math.min(3, Number(n) | 0))) : [0, 1, 2, 3];
  const saved: { n: number; bytes: number; status: number }[] = [];
  for (const n of indexes) {
    const blob = await picture(id, n);
    if (!blob) throw new ToolError(`picture ${n} of ${id} could not be fetched` + (saved.length ? ` (saved before it: ${saved.map((s) => s.n).join(", ")})` : ""));
    c.progress(`uploading picture ${n} (${Math.round(blob.size / 1024)} KB)`);
    const up = await fetch(tpl.replace("{n}", String(n)), { method: "POST", headers: { "Content-Type": blob.type || "image/png" }, body: blob }).catch((e) => ({ ok: false, status: 0, e }) as any);
    if (!up.ok) throw new ToolError(`the upload of picture ${n} answered ${up.status || "nothing (CORS or offline)"}` + (saved.length ? ` (saved before it: ${saved.map((s) => s.n).join(", ")})` : ""));
    saved.push({ n, bytes: blob.size, status: up.status });
  }
  return { text: `Uploaded ${saved.length} picture(s) of ${id}.`, data: { job: id, saved } };
}

/** One of a job's full-size pictures from Midjourney's picture server, which answers this worker (not servers). A later
 * version may still be rendering: up to 2 minutes each. null when it never came. */
async function picture(id: string, n: number): Promise<Blob | null> {
  for (let t = 0; t < 24; t++) {
    const img = await fetch(cdn(id, n)).catch(() => null);
    const b = img && img.ok ? await img.blob() : null;
    if (b && b.size > 100000) return b;
    await sleep(5000);
  }
  return null;
}

const indexesOf = (i: Input): number[] => {
  const a: number[] = Array.isArray(i.indexes) && i.indexes.length ? i.indexes.map((n: any) => Math.max(0, Math.min(3, Number(n) | 0))) : [0, 1, 2, 3];
  return [...new Set(a)];
};

/** A smaller JPEG copy: the long side at most maxPx (never enlarged). */
async function shrink(b: Blob, maxPx: number): Promise<{ blob: Blob; w: number; h: number }> {
  const bmp = await createImageBitmap(b);
  const k = Math.min(1, maxPx / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
  const cv = new OffscreenCanvas(w, h);
  const g = cv.getContext("2d")!;
  g.imageSmoothingQuality = "high";
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return { blob: await cv.convertToBlob({ type: "image/jpeg", quality: 0.85 }), w, h };
}

/** Up to four pictures side by side, two by two, each cell at most cell px on its long side, numbered as Midjourney numbers them. */
async function sheet(items: { n: number; blob: Blob }[], cell: number): Promise<{ blob: Blob; w: number; h: number }> {
  const bmps = await Promise.all(items.map((x) => createImageBitmap(x.blob)));
  const k = Math.min(1, cell / Math.max(...bmps.map((b) => Math.max(b.width, b.height))));
  const cw = Math.round(Math.max(...bmps.map((b) => b.width)) * k), ch = Math.round(Math.max(...bmps.map((b) => b.height)) * k);
  const cols = items.length > 1 ? 2 : 1, rows = Math.ceil(items.length / cols), gap = 8;
  const cv = new OffscreenCanvas(cols * cw + (cols - 1) * gap, rows * ch + (rows - 1) * gap);
  const g = cv.getContext("2d")!;
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, cv.width, cv.height);
  g.imageSmoothingQuality = "high";
  bmps.forEach((b, i) => {
    const x = (i % cols) * (cw + gap), y = Math.floor(i / cols) * (ch + gap);
    g.drawImage(b, x, y, Math.round(b.width * k), Math.round(b.height * k));
    const label = String(items[i].n), fs = Math.max(16, Math.round(cw / 16));
    g.font = `bold ${fs}px sans-serif`;
    g.fillStyle = "rgba(0,0,0,0.65)";
    g.fillRect(x, y, fs * 1.6, fs * 1.5);
    g.fillStyle = "#ffffff";
    g.fillText(label, x + fs * 0.45, y + fs * 1.1);
    b.close();
  });
  return { blob: await cv.convertToBlob({ type: "image/jpeg", quality: 0.85 }), w: cv.width, h: cv.height };
}

/** mj_images: a job's pictures for the agent itself. "preview" (default): smaller JPEG copies, which the server puts
 * into the MCP answer as images the calling model sees (or one numbered 2x2 sheet). "full": the untouched originals,
 * handed to Duo MCP (its bucket), as download links (one hour) with each file's SHA-256. */
export async function images(c: NativeCall): Promise<{ text: string; data: unknown; images?: string[] }> {
  const i = inputOf(c);
  const id = String(i.job || "");
  if (!UUID.test(id)) throw new ToolError("job must be a Midjourney job id (36 characters)");
  const size = String(i.size || "preview");
  if (size !== "preview" && size !== "full") throw new ToolError('size must be "preview" or "full"');
  const indexes = indexesOf(i);
  const got: { n: number; blob: Blob }[] = [];
  for (const n of indexes) {
    c.progress(`fetching picture ${n} of ${id.slice(0, 8)}`);
    const b = await picture(id, n);
    if (!b) {
      if (n > 0 && got.length) break; // an upscale has picture 0 only
      throw new ToolError(`picture ${n} of ${id} is not on Midjourney's picture server (not ready yet? call mj_job first)`);
    }
    got.push({ n, blob: b });
  }
  const missing = indexes.filter((n) => !got.some((g) => g.n === n));
  const note = missing.length ? ` (no picture ${missing.join(", ")}: an upscale has only 0)` : "";

  if (size === "full") {
    const ext = (t: string) => (t.includes("jpeg") ? "jpg" : t.includes("webp") ? "webp" : "png");
    const hs = (h: Record<string, string>) => Object.keys(h).sort().map((k) => ` -H '${k}: ${h[k]}'`).join("");
    const out: { n: number; type: string; bytes: number; sha256: string; url: string; headers: Record<string, string>; command: string }[] = [];
    for (const g of got) {
      c.progress(`handing over picture ${g.n} (${Math.round(g.blob.size / 1024)} KB)`);
      const type = g.blob.type || "image/png";
      const f = await putFile(g.blob, type);
      // in the data too: some apps (Claude Code) show the model only an answer's data, not its text
      const command = `curl -sf -o ${id.slice(0, 8)}_${g.n}.${ext(type)}${hs(f.headers)} '${f.url}'`;
      out.push({ n: g.n, type, bytes: g.blob.size, sha256: await sha256(g.blob), url: f.url, headers: f.headers, command });
    }
    const lines = out.map((o) => `${o.command}   # ${o.bytes} bytes, sha256 ${o.sha256}`);
    return {
      text: `Full-size pictures of ${id}${note}, the files as Midjourney made them (no recompression). Each is stored encrypted with its own key: run the command as it is within 15 minutes (the headers carry the key; the link alone reads nothing). Call again for fresh links.\n` + lines.join("\n"),
      data: { job: id, size: "full", images: out },
    };
  }

  const maxPx = Math.max(256, Math.min(2048, Number(i.max_px || 1024) | 0));
  const files: string[] = [];
  const shown: { n?: number; ns?: number[]; w: number; h: number; bytes: number }[] = [];
  if (i.sheet === true && got.length > 1) {
    c.progress("making the contact sheet");
    const sh = await sheet(got, Math.floor((maxPx - 8) / 2));
    const f = await putFile(sh.blob, "image/jpeg");
    files.push(f.file);
    shown.push({ ns: got.map((g) => g.n), w: sh.w, h: sh.h, bytes: sh.blob.size });
  } else {
    for (const g of got) {
      const p = await shrink(g.blob, maxPx);
      const f = await putFile(p.blob, "image/jpeg");
      files.push(f.file);
      shown.push({ n: g.n, w: p.w, h: p.h, bytes: p.blob.size });
    }
  }
  const what = shown.length === 1 && shown[0].ns ? `one sheet of pictures ${shown[0].ns.join(", ")} (numbered in their corners)` : `picture${shown.length > 1 ? "s" : ""} ${shown.map((s) => s.n).join(", ")}, in that order`;
  return {
    text: `Job ${id}: ${what}, JPEG previews at most ${maxPx} px${note}. For the untouched originals call mj_images with size "full".`,
    data: { job: id, size: "preview", max_px: maxPx, images: shown },
    images: files,
  };
}

/** mj_upload: puts the caller's picture on Midjourney (the prompt bar's own upload, from the Duo MCP tab) and answers
 * Midjourney's link for it, which works as an image prompt, a style or omni reference, and as mj_edit's image_url. */
export async function upload(c: NativeCall): Promise<{ text: string; data: unknown }> {
  const i = inputOf(c);
  const refs: FileRef[] = Array.isArray(i.image) ? i.image : [];
  if (!refs.length) throw new ToolError("image is empty: give an https link, an id from duo_upload_link, or a data:image/...;base64 value");
  if (refs.length > 4) throw new ToolError("at most 4 pictures a call");
  const day = new Date().toDateString();
  const { mjUploads } = (await chrome.storage.local.get("mjUploads")) as { mjUploads?: { day: string; n: number } };
  let n = mjUploads && mjUploads.day === day ? mjUploads.n : 0;
  if (n + refs.length > MAX_UPLOADS) throw new ToolError(`rate limit: ${MAX_UPLOADS} pictures uploaded to Midjourney today, the daily cap; it opens again at midnight`);
  await onSite(c);
  const out: { url: string; cdn_url?: string; bytes: number }[] = [];
  for (const ref of refs) {
    const f = await fetchFile(ref);
    const type = /^image\/(png|jpeg|webp|gif)$/.test(f.type) ? f.type : "image/png";
    const ext = type === "image/jpeg" ? "jpg" : type.slice(6);
    c.progress(`uploading picture ${out.length + 1} of ${refs.length} to Midjourney`);
    const r = await Tab.inPage(c.tabId, pageUpload, [f.b64, type, "image." + ext], 160000);
    if (!r || !r.url) throw new ToolError((r && r.error) || "no answer from the Midjourney page" + (out.length ? ` (uploaded before it: ${out.map((o) => o.url).join(" ")})` : ""));
    n++;
    await chrome.storage.local.set({ mjUploads: { day, n } });
    // the site turns its storage path into https://cdn.midjourney.com/u/<path>, a link its editor takes directly
    const cdnUrl = r.path && !/^https?:/.test(r.path) ? "https://cdn.midjourney.com/u/" + r.path.replace(/^\/+/, "") : undefined;
    out.push({ url: r.url, cdn_url: cdnUrl, bytes: Math.floor((f.b64.length * 3) / 4) });
  }
  return {
    text: `Uploaded to Midjourney:\n${out.map((o) => o.url + (o.cdn_url ? "  (editor: " + o.cdn_url + ")" : "")).join("\n")}\nPut the link at the start of an mj_imagine prompt as an image prompt, or after --sref (style) or --oref (omni reference). For mj_edit's image_url use the cdn.midjourney.com link.`,
    data: { images: out },
  };
}
