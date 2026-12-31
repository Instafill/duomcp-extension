// X (x.com): the tools work through x.com's own pages, signed in as the user, in Duo MCP's own tab. Ported from the
// VideoMakers runs on kc-local (2026-11-10..12, @VideoMakers_io; VideoMakers' x-crawler.js and the
// run kits' likejob/followjob/replyjob), which Claude in Chrome drove then:
//  - Reading records the answers X's web app itself receives while the tab moves to a page (search, a profile, a post,
//    "About this account"); nothing builds or replays an X request. The recorder (pageHook) is put into the Duo MCP tab
//    only, at every page commit; the user's own X tabs are never touched.
//  - Page changes happen inside the app (history + popstate, as X's links do), one per gap of the pack's pacing; a full
//    page load only to open x.com or when the app answers nothing (a page it had already loaded).
//  - Limits measured then: ~50 profile loads and ~45-60 searches per 15 minutes before a 429. On a 429 X is paused in Duo
//    MCP for 16 minutes (COOL_MS), as the crawler did; a locked account or a sign-in wall stops at once.
//  - Writes (like, follow, reply) press the page's own buttons, capped a day and spaced (WRITE_*), as the runs paced them
//    (25 replies in 3 hours, follows and likes between).
// X's terms do not allow automated use without its consent: the pack is opt-in and its page says so.
import type { NativeCall } from "../index";
import * as Tab from "../../tab";
import * as Pacer from "../../pacer";
import { ToolError } from "../../errors";
import { fetchFile, type FileRef } from "../../files";
import { pageHook, pageState, pageGo, pageTake, pageOps, pageScroll, pageLikeState, pageLikeClick, pageFollowState, pageFollowClick, pageReplyBox, pageReplyFocus, pageReplyPaste, pageReplyAttach, pageReplyCheck, pageReplyPress, pageReplyResult } from "./page";
import { collect, aboutFrom, postId, handleOf, rateLimited, postLine, userLine, type Captured, type XPost, type XUser } from "./parse";

const HOME = "https://x.com/home";
// X's operation names (they change; any user timeline and any post conversation is taken)
const PROFILE_OPS = "(?!UserByScreenName$)User[A-Za-z]*(Tweets|Media|Timeline|Replies|Posts)[A-Za-z]*";
const POST_OPS = "TweetDetail|TweetResultByRestId|[A-Za-z]*(Conversation|PostDetail|TweetDetail)[A-Za-z]*";
export const COOL_MS = 16 * 60000;
export const WRITE_CAPS: Record<string, number> = { like: 100, follow: 50, reply: 40, post: 10 }; // a day (local time)
export const WRITE_GAP_MS = 20000; // between any two writes
export const REPLY_GAP_MS = 90000; // between two replies
const sleep = Tab.sleep;
type Input = Record<string, any>;
const inputOf = (c: NativeCall): Input => ((c.args && (c.args as any).input) || {}) as Input;
const clock = (t: number) => { const d = new Date(t); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };

/** Puts the recorder into the Duo MCP tab whenever a page of x.com commits in it, before X's own code asks anything. */
export function install(): void {
  chrome.webNavigation.onCommitted.addListener(async (d) => {
    if (d.frameId !== 0 || !/^https:\/\/x\.com\//.test(d.url)) return;
    if (d.tabId !== (await Tab.duoTabId())) return;
    chrome.scripting.executeScript({ target: { tabId: d.tabId }, world: "MAIN", injectImmediately: true, func: pageHook }).catch(() => undefined);
  });
}

// ---- X's 429 pause ----
async function coolCheck(): Promise<void> {
  const { xCool } = (await chrome.storage.local.get("xCool")) as { xCool?: number };
  if (xCool && xCool > Date.now()) throw new ToolError(`rate limit: X answered "too many requests" earlier; X is paused in Duo MCP until ${clock(xCool)} (16 minutes, as X's limit resets)`);
}
async function cool(): Promise<never> {
  const until = Date.now() + COOL_MS;
  await chrome.storage.local.set({ xCool: until });
  throw new ToolError(`rate limit: X answered "too many requests" (429). X is paused in Duo MCP until ${clock(until)}; try again then`);
}

// ---- the tab, on x.com and signed in ----
async function check(c: NativeCall): Promise<string> {
  let s = await Tab.inPage(c.tabId, pageState, [], 20000);
  for (let i = 0; i < 6 && !s.me && !s.login && !s.locked; i++) { await sleep(1000); s = await Tab.inPage(c.tabId, pageState, [], 20000); }
  if (s.locked) {
    await Pacer.trip(c.pack, "X shows the account as locked");
    throw new ToolError("X shows this account as locked or limited: X is stopped in Duo MCP until midnight. Open x.com yourself in this browser to see what X asks.");
  }
  if (s.login) throw new ToolError("signed out of X: sign in at x.com in this browser, then try again");
  if (!s.me) throw new ToolError("could not read the X page (no signed-in account seen" + (s.error ? "; X says: " + s.error : "") + "); try again in a minute");
  return s.me;
}

async function onX(c: NativeCall): Promise<string> {
  await coolCheck();
  const url = await Tab.currentUrl(c.tabId);
  if (!/^https:\/\/x\.com\//.test(url) || !(await Tab.awake(c.tabId))) await fullLoad(c, HOME);
  await Tab.inPage(c.tabId, pageHook, [], 15000);
  return check(c);
}

async function fullLoad(c: NativeCall, url: string): Promise<void> {
  const { paceNav } = await import("../../interp");
  await paceNav(c.pack, c.progress);
  await Pacer.refresh(c.pack);
  c.progress("opening " + url.replace("https://", ""));
  await Tab.load(c.tabId, url);
  await sleep(1500);
  await Tab.inPage(c.tabId, pageHook, [], 15000);
}

/** Waits here (the page's own timers are slowed in a background tab) for X's answers to `need`, then scrolls. */
async function take(c: NativeCall, need: string, keep: string, since: number, waitMs: number, scrolls: number): Promise<Captured[]> {
  const get = () => Tab.inPage(c.tabId, pageTake, [need, keep, since], 15000);
  let r = await get();
  for (let t = 0; t < waitMs && !r.n; t += 500) { await sleep(500); r = await get(); }
  if (r.n) { await sleep(1000); r = await get(); }
  for (let i = 0; i < scrolls && r.n && !rateLimited(r.caps); i++) {
    const n = r.n;
    c.progress(`scrolling for more (page ${i + 2})`);
    await Tab.inPage(c.tabId, pageScroll, [], 15000);
    for (let t = 0; t < 8000 && r.n === n; t += 500) { await sleep(500); r = await get(); }
    await sleep(800); r = await get();
  }
  return r.caps;
}

/** Moves the tab to `path` and answers what X's app received for it. `need`: the operations that must answer. */
async function open(c: NativeCall, path: string, need: string, keep = "", scrolls = 0): Promise<Captured[]> {
  await onX(c);
  const { paceNav } = await import("../../interp");
  const here = new URL(await Tab.currentUrl(c.tabId)).pathname.toLowerCase();
  const needRe = new RegExp("^(" + need + ")$");
  let caps: Captured[] = [];
  if (here !== path.split("?")[0].toLowerCase()) {
    await paceNav(c.pack, c.progress);
    c.progress("x.com" + path.split("?")[0]);
    const t0 = await Tab.inPage(c.tabId, pageGo, [path], 15000);
    caps = await take(c, need, keep, t0, 15000, scrolls);
  }
  if (!caps.some((x) => needRe.test(x.op))) {
    // the app answered nothing (a page it already had, or the move did not take): load the page itself
    const t0 = Date.now();
    await fullLoad(c, "https://x.com" + path);
    await check(c);
    caps = await take(c, need, keep, t0 - 30000, 20000, scrolls);
  }
  lastOps = await Tab.inPage(c.tabId, pageOps, [Date.now() - 120000], 15000).catch(() => []);
  if (rateLimited(caps)) await cool();
  return caps;
}

async function until<T>(f: () => Promise<T>, ok: (v: T) => boolean, ms: number): Promise<T> {
  let v = await f();
  for (let t = 0; t < ms && !ok(v); t += 500) { await sleep(500); v = await f(); }
  return v;
}

// ---- writes: caps and spacing ----
async function writeGate(kind: "like" | "follow" | "reply" | "post"): Promise<() => Promise<void>> {
  const day = new Date().toDateString();
  const { xWrites } = (await chrome.storage.local.get("xWrites")) as { xWrites?: { day: string; n: Record<string, number>; last: number; lastReply: number } };
  const st = xWrites && xWrites.day === day ? xWrites : { day, n: {}, last: xWrites?.last || 0, lastReply: xWrites?.lastReply || 0 };
  const n = st.n[kind] || 0;
  if (n >= WRITE_CAPS[kind]) throw new ToolError(`rate limit: ${WRITE_CAPS[kind]} ${kind === "reply" ? "replies" : kind + "s"} today, Duo MCP's daily cap for X; it opens again at midnight`);
  const next = Math.max(st.last + WRITE_GAP_MS, kind === "reply" || kind === "post" ? st.lastReply + REPLY_GAP_MS : 0);
  const wait = next - Date.now();
  if (wait > 60000) throw new ToolError(`rate limit: the next X ${kind} is allowed at ${clock(next)} (replies at least ${REPLY_GAP_MS / 1000} s apart, any two writes ${WRITE_GAP_MS / 1000} s)`);
  if (wait > 0) await sleep(wait + Math.floor(Math.random() * 3000));
  return async () => {
    const now = Date.now();
    const { xWrites: cur } = (await chrome.storage.local.get("xWrites")) as { xWrites?: any };
    const s = cur && cur.day === day ? cur : { day, n: {}, last: 0, lastReply: 0 };
    s.n[kind] = (s.n[kind] || 0) + 1; s.last = now; if (kind === "reply" || kind === "post") s.lastReply = now;
    await chrome.storage.local.set({ xWrites: s });
  };
}

const pages = (v: unknown, max: number) => Math.max(1, Math.min(max, Number(v ?? 1) | 0 || 1));
const usersOf = (u: Record<string, XUser>, keys: string[]) => keys.map((k) => u[k]).filter(Boolean);
/** Which of X's answers a read used (operation and HTTP status), so an empty result can be told from a changed shape. */
let lastOps: string[] = [];
const seen = (_caps: Captured[]) => lastOps;
/** raw: true answers X's own answers too (cut), to map a changed format. */
const rawOf = (i: Input, caps: Captured[]) => (i.raw === true ? { raw: caps.map((x) => ({ op: x.op, status: x.status, body: x.body.slice(0, 200000) })) } : {});

// ---- the tools ----

export async function status(c: NativeCall): Promise<{ text: string; data: unknown }> {
  const me = await onX(c);
  const day = new Date().toDateString();
  const { xWrites, xCool } = (await chrome.storage.local.get(["xWrites", "xCool"])) as { xWrites?: any; xCool?: number };
  const n = xWrites && xWrites.day === day ? xWrites.n : {};
  const used = Object.fromEntries(Object.keys(WRITE_CAPS).map((k) => [k, { today: n[k] || 0, cap: WRITE_CAPS[k] }]));
  const paused = xCool && xCool > Date.now() ? clock(xCool) : null;
  return { text: `Signed in to X as @${me}.${paused ? " Paused after a 429 until " + paused + "." : ""} Today: ${Object.entries(used).map(([k, v]) => `${v.today}/${v.cap} ${k === "reply" ? "replies" : k + "s"}`).join(", ")}.`, data: { handle: me, writes: used, paused_until: paused } };
}

export async function search(c: NativeCall): Promise<{ text: string; data: unknown }> {
  const i = inputOf(c);
  const q = String(i.query || "").trim();
  if (!q) throw new ToolError("query is empty");
  if (q.length > 500) throw new ToolError("query is longer than 500 characters");
  const tab = String(i.tab || "top");
  const f = ({ top: "top", latest: "live", people: "user", media: "media" } as Record<string, string>)[tab];
  if (!f) throw new ToolError('tab must be "top", "latest", "people" or "media"');
  const caps = await open(c, "/search?q=" + encodeURIComponent(q) + "&src=typed_query&f=" + f, "SearchTimeline", "", pages(i.pages, 4) - 1);
  const r = collect(caps);
  if (tab === "people") {
    const people = usersOf(r.users, r.people);
    return { text: `${people.length} accounts for "${q}" (People):\n` + people.map(userLine).join("\n"), data: { query: q, tab, users: people, errors: r.errors, answers: seen(caps), ...rawOf(i, caps) } };
  }
  const authors = [...new Set(r.posts.map((p) => p.handle.toLowerCase()))];
  return { text: `${r.posts.length} posts for "${q}" (${tab}):\n` + r.posts.map(postLine).join("\n"), data: { query: q, tab, posts: r.posts, users: usersOf(r.users, authors), errors: r.errors, answers: seen(caps), ...rawOf(i, caps) } };
}

export async function profile(c: NativeCall): Promise<{ text: string; data: unknown }> {
  const i = inputOf(c);
  const h = handleOf(i.handle);
  if (!h) throw new ToolError("handle must be an X username (letters, digits, _; up to 15), @name or a profile link");
  const tab = String(i.tab || "posts");
  const path = ({ posts: "", replies: "/with_replies", media: "/media" } as Record<string, string>)[tab];
  if (path === undefined) throw new ToolError('tab must be "posts", "replies" or "media"');
  const caps = await open(c, "/" + h + path, PROFILE_OPS, "UserByScreenName", pages(i.pages, 4) - 1);
  const r = collect(caps);
  const user = r.users[h.toLowerCase()] || null;
  if (!user) {
    const errs = r.errors.join("; ");
    throw new ToolError("X answered no profile for that account" + (errs ? " (" + errs + ")" : " (does it exist, or is it suspended?)"));
  }
  const mine = (p: XPost) => p.handle.toLowerCase() === h.toLowerCase() || !!p.repost_of;
  const posts = r.posts.filter(mine);
  return { text: userLine(user) + `\n${posts.length} posts (${tab}):\n` + posts.map(postLine).join("\n"), data: { user, tab, posts, errors: r.errors, answers: seen(caps), ...rawOf(i, caps) } };
}

export async function post(c: NativeCall): Promise<{ text: string; data: unknown }> {
  const i = inputOf(c);
  const p = postId(i.post);
  if (!p) throw new ToolError("post must be a post link (https://x.com/<name>/status/<id>) or its id");
  const caps = await open(c, (p.handle ? "/" + p.handle : "/i") + "/status/" + p.id, POST_OPS, "", pages(i.pages, 3) - 1);
  const r = collect(caps);
  const focal = r.posts.find((x) => x.id === p.id) || null;
  if (!focal) throw new ToolError("X answered no post " + p.id + (r.errors.length ? " (" + r.errors.join("; ") + ")" : " (deleted, or from a protected account?)"));
  // X lists the conversation in order: the posts it answers, the post, then the replies
  const at = r.posts.indexOf(focal);
  const thread = r.posts.slice(0, at), replies = r.posts.slice(at + 1);
  const author = r.users[focal.handle.toLowerCase()] || null;
  return {
    text: postLine(focal) + (thread.length ? `\nIn reply to:\n` + thread.map(postLine).join("\n") : "") + `\n${replies.length} replies shown:\n` + replies.map(postLine).join("\n"),
    data: { post: focal, author, thread, replies, errors: r.errors, answers: seen(caps), ...rawOf(i, caps) },
  };
}

export async function about(c: NativeCall): Promise<{ text: string; data: unknown }> {
  const i = inputOf(c);
  const h = handleOf(i.handle);
  if (!h) throw new ToolError("handle must be an X username, @name or a profile link");
  const caps = await open(c, "/" + h + "/about", "AboutAccountQuery");
  const g = caps.filter((x) => x.op === "AboutAccountQuery").pop();
  const a = g ? aboutFrom(h, g.body) : null;
  if (!a) throw new ToolError('X answered no "About this account" for that account (does it exist?)');
  return {
    text: `@${a.handle}: based in ${a.based_in ?? "?"}${a.based_in_accurate === false ? " (X: may not be accurate)" : ""}; joined ${a.joined ? a.joined.slice(0, 10) : "?"}; ${a.verified ? "verified" + (a.verified_since ? " since " + a.verified_since.slice(0, 10) : "") : "not verified"}; username changed ${a.username_changes ?? "?"} times; connected via ${a.source ?? "?"}`,
    data: a,
  };
}

/** Like, follow and reply open the page first (paced, as a read), then press the page's own button. */
export async function like(c: NativeCall): Promise<{ text: string; data: unknown }> {
  const p = postId(inputOf(c).post);
  if (!p) throw new ToolError("post must be a post link (https://x.com/<name>/status/<id>) or its id");
  const done = await writeGate("like");
  const caps = await open(c, (p.handle ? "/" + p.handle : "/i") + "/status/" + p.id, POST_OPS);
  const focal = collect(caps).posts.find((x) => x.id === p.id);
  if (focal && focal.liked === true) return { text: "Already liked: " + focal.url, data: { post: p.id, liked: true, already: true } };
  const st = () => Tab.inPage(c.tabId, pageLikeState, [p.id], 15000);
  const s0 = await until(st, (v) => v.found && (v.liked || v.button), 15000);
  if (!s0.found) throw new ToolError("the post is not on its page (deleted, protected or not loaded)");
  const r = { already: s0.liked };
  if (!s0.liked) {
    if (!s0.button) throw new ToolError("no Like button on the post");
    c.progress("pressing Like");
    await Tab.inPage(c.tabId, pageLikeClick, [p.id], 15000);
    const s1 = await until(st, (v) => v.liked, 6000);
    if (!s1.liked) throw new ToolError("X did not take the like (the button did not change)");
    await done();
  }
  return { text: (r.already ? "Already liked: " : "Liked: ") + (focal ? focal.url : p.id), data: { post: p.id, liked: true, already: !!r.already } };
}

export async function follow(c: NativeCall): Promise<{ text: string; data: unknown }> {
  const h = handleOf(inputOf(c).handle);
  if (!h) throw new ToolError("handle must be an X username, @name or a profile link");
  const done = await writeGate("follow");
  const me = await onX(c);
  if (me.toLowerCase() === h.toLowerCase()) throw new ToolError("that is this browser's own account");
  const caps = await open(c, "/" + h, PROFILE_OPS, "UserByScreenName");
  const u = collect(caps).users[h.toLowerCase()];
  if (u && u.you_follow === true) return { text: `Already following @${u.handle}`, data: { handle: u.handle, following: true, already: true } };
  const st = () => Tab.inPage(c.tabId, pageFollowState, [h], 15000);
  const s0 = await until(st, (v) => v.following || v.can || v.pending || v.gone, 15000);
  if (s0.gone) throw new ToolError("the account does not exist or is suspended");
  const r: { already: boolean; why?: string } = { already: s0.following || s0.pending };
  if (s0.pending) r.why = "a follow request was already sent (the account is protected)";
  if (!r.already) {
    if (!s0.can) throw new ToolError("no Follow button on the profile");
    c.progress("pressing Follow");
    await Tab.inPage(c.tabId, pageFollowClick, [h], 15000);
    const s1 = await until(st, (v) => v.following || v.pending, 6000);
    if (!s1.following && !s1.pending) throw new ToolError("X did not take the follow (the button did not change)");
    if (s1.pending) r.why = "a follow request was sent (the account is protected)";
    await done();
  }
  return { text: (r.already ? "Already following @" : "Following @") + h + (r.why ? " (" + r.why + ")" : ""), data: { handle: h, following: true, already: !!r.already, note: r.why || null } };
}

export async function reply(c: NativeCall): Promise<{ text: string; data: unknown }> {
  const i = inputOf(c);
  const p = postId(i.post);
  if (!p) throw new ToolError("post must be a post link (https://x.com/<name>/status/<id>) or its id");
  const text = String(i.text || "").trim();
  if (!text) throw new ToolError("text is empty");
  if (text.length > 4000) throw new ToolError("text is longer than 4000 characters");
  const refs: FileRef[] = Array.isArray(i.image) ? i.image : [];
  if (refs.length > 4) throw new ToolError("at most 4 pictures in a reply");
  const send = i.send === true;
  const done = send ? await writeGate("reply") : async () => undefined;
  const caps = await open(c, (p.handle ? "/" + p.handle : "/i") + "/status/" + p.id, POST_OPS);
  const focal = collect(caps).posts.find((x) => x.id === p.id);
  if (!focal) throw new ToolError("X answered no post " + p.id + " (deleted, or from a protected account?)");
  const imgs: { b64: string; type: string; name: string }[] = [];
  for (const [n, ref] of refs.entries()) {
    const f = await fetchFile(ref);
    const type = /^image\/(png|jpeg|webp|gif)$/.test(f.type) ? f.type : "image/png";
    imgs.push({ b64: f.b64, type, name: "picture-" + (n + 1) + "." + (type === "image/jpeg" ? "jpg" : type.slice(6)) });
  }
  c.progress(send ? "writing the reply" : "checking the reply box");
  const box = await until(() => Tab.inPage(c.tabId, pageReplyBox, [p.id], 15000), (v) => v.box || !v.onPost, 15000);
  if (!box.onPost) throw new ToolError("the tab is not on the post's page");
  if (!box.box) throw new ToolError(box.limited ? "the author limits who can reply to this post" : "no reply box under the post");
  if (!box.empty) throw new ToolError("the reply box is not empty (a draft is in it); nothing was changed");
  if (!send) return { text: `Checked: the post ${focal.url} is open and its reply box is free. Nothing was sent; call again with send: true to post the reply${imgs.length ? " with " + imgs.length + " picture(s)" : ""}.`, data: { post: p.id, sent: false } };
  const norm = (x: string) => x.replace(/\s+/g, " ").trim();
  await Tab.inPage(c.tabId, pageReplyFocus, [], 15000);
  await sleep(500);
  await Tab.inPage(c.tabId, pageReplyPaste, [text], 15000);
  await until(() => Tab.inPage(c.tabId, pageReplyCheck, [], 15000), (v) => v.text === norm(text), 5000);
  if (imgs.length) {
    if (!(await Tab.inPage(c.tabId, pageReplyAttach, [imgs], 60000))) throw new ToolError("no picture input in the reply box; the text is in the box (a draft), nothing sent");
    c.progress("attaching " + imgs.length + " picture(s)");
  }
  const chk = await until(() => Tab.inPage(c.tabId, pageReplyCheck, [], 15000), (v) => v.text === norm(text) && v.pictures >= imgs.length && v.ready, 25000);
  if (chk.text !== norm(text)) throw new ToolError("the text in the box is not the text given; nothing sent (the box holds a draft)");
  if (chk.pictures < imgs.length) throw new ToolError("the pictures were not attached; nothing sent (the box holds a draft)");
  if (!chk.ready) throw new ToolError("the Reply button is not active (too long for this account?); nothing sent (the box holds a draft)");
  c.progress("pressing Reply");
  const since = await Tab.inPage(c.tabId, pageReplyPress, [], 15000);
  if (!since) throw new ToolError("no Reply button; nothing sent");
  const res = await until(() => Tab.inPage(c.tabId, pageReplyResult, [since], 15000), (v) => !!(v.id || v.refused || v.url), 20000);
  if (res.refused) throw new ToolError("X refused the reply: " + res.refused);
  if (!res.id && !res.url && !res.cleared) throw new ToolError("Reply was pressed, but X did not confirm and the box still holds the text: check the post before trying again");
  const r = { reply_id: res.id, url: res.url, why: res.id || res.url ? "" : "sent (the box emptied), but X's answer with the reply's id was not seen" };
  await done();
  const me = await Tab.inPage(c.tabId, pageState, [], 15000).then((s) => s.me).catch(() => null);
  const url = r.reply_id ? `https://x.com/${me || "i"}/status/${r.reply_id}` : r.url || null;
  return { text: "Replied under " + focal.url + (url ? ": " + url : "") + (r.why ? " (" + r.why + ")" : ""), data: { post: p.id, sent: true, reply_id: r.reply_id || (url ? url.split("/status/")[1] : null), url, pictures: imgs.length } };
}

/** A new post from the signed-in account, through the home page's own post box (text and up to 4 pictures). A check
 *  unless send: true. A thread: post the first, then x_reply under it with send: true. */
export async function createPost(c: NativeCall): Promise<{ text: string; data: unknown }> {
  const i = inputOf(c);
  const text = String(i.text || "").trim();
  if (!text) throw new ToolError("text is empty");
  if (text.length > 4000) throw new ToolError("text is longer than 4000 characters");
  const refs: FileRef[] = Array.isArray(i.image) ? i.image : [];
  if (refs.length > 4) throw new ToolError("at most 4 pictures in a post");
  const send = i.send === true;
  const done = send ? await writeGate("post") : async () => undefined;
  await open(c, "/home", "HomeTimeline|HomeLatestTimeline");
  const imgs: { b64: string; type: string; name: string }[] = [];
  for (const [n, ref] of refs.entries()) {
    const f = await fetchFile(ref);
    const type = /^image\/(png|jpeg|webp|gif)$/.test(f.type) ? f.type : "image/png";
    imgs.push({ b64: f.b64, type, name: "picture-" + (n + 1) + "." + (type === "image/jpeg" ? "jpg" : type.slice(6)) });
  }
  c.progress(send ? "writing the post" : "checking the post box");
  const box = await until(() => Tab.inPage(c.tabId, pageReplyBox, [""], 15000), (v) => v.box || !v.onPost, 15000);
  if (!box.onPost) throw new ToolError("the tab is not on the home page");
  if (!box.box) throw new ToolError("no post box on the home page");
  if (!box.empty) throw new ToolError("the post box is not empty (a draft is in it); nothing was changed");
  if (!send) return { text: `Checked: the home page's post box is free. Nothing was posted; call again with send: true to post${imgs.length ? " with " + imgs.length + " picture(s)" : ""}.`, data: { sent: false } };
  const norm = (x: string) => x.replace(/\s+/g, " ").trim();
  await Tab.inPage(c.tabId, pageReplyFocus, [], 15000);
  await sleep(500);
  await Tab.inPage(c.tabId, pageReplyPaste, [text], 15000);
  await until(() => Tab.inPage(c.tabId, pageReplyCheck, [], 15000), (v) => v.text === norm(text), 5000);
  if (imgs.length) {
    if (!(await Tab.inPage(c.tabId, pageReplyAttach, [imgs], 60000))) throw new ToolError("no picture input in the reply box; the text is in the box (a draft), nothing sent");
    c.progress("attaching " + imgs.length + " picture(s)");
  }
  const chk = await until(() => Tab.inPage(c.tabId, pageReplyCheck, [], 15000), (v) => v.text === norm(text) && v.pictures >= imgs.length && v.ready, 25000);
  if (chk.text !== norm(text)) throw new ToolError("the text in the box is not the text given; nothing sent (the box holds a draft)");
  if (chk.pictures < imgs.length) throw new ToolError("the pictures were not attached; nothing sent (the box holds a draft)");
  if (!chk.ready) throw new ToolError("the Post button is not active (too long for this account?); nothing sent (the box holds a draft)");
  c.progress("pressing Post");
  const since = await Tab.inPage(c.tabId, pageReplyPress, [], 15000);
  if (!since) throw new ToolError("no Post button; nothing sent");
  const res = await until(() => Tab.inPage(c.tabId, pageReplyResult, [since], 15000), (v) => !!(v.id || v.refused || v.url), 20000);
  if (res.refused) throw new ToolError("X refused the post: " + res.refused);
  if (!res.id && !res.url && !res.cleared) throw new ToolError("Post was pressed, but X did not confirm and the box still holds the text: check the post before trying again");
  await done();
  const me = await Tab.inPage(c.tabId, pageState, [], 15000).then((s) => s.me).catch(() => null);
  const url = res.id ? `https://x.com/${me || "i"}/status/${res.id}` : res.url || null;
  return { text: "Posted" + (url ? ": " + url : " (the box emptied, but X's answer with the post's id was not seen)"), data: { sent: true, post_id: res.id || (url ? url.split("/status/")[1] : null), url, pictures: imgs.length } };
}

