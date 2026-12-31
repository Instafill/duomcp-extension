// Functions that run INSIDE an x.com page (world MAIN, through chrome.scripting): each is self-contained, since Chrome
// serialises the function alone. None of them waits: Edge runs a background tab's chained timers about once a minute
// (tried live 2026-12-30: a 400 ms polling loop in the page stood still for 60 s), so every wait is the service
// worker's, between short calls. Ported from the VideoMakers runs on kc-local (2026-11-10..12, @VideoMakers_io, driven
// then by Claude in Chrome): x-crawler.js (records the answers X's own web app receives; never builds or replays a
// request), likejob.js, followjob.js and replyjob.js (the page's own buttons, read by data-testid and aria-label).

/** Records X's own API answers in this page (GraphQL and the /i/api/ REST calls) into window.__duoXq, the newest 80.
 *  Installed by the service worker at every page commit in the Duo MCP tab only, and again before each read. */
export function pageHook(): boolean {
  const w = window as any;
  if (w.__duoXHook) return true;
  w.__duoXHook = true;
  w.__duoXq = w.__duoXq || [];
  const opOf = (u: string) => {
    const g = u.match(/\/graphql\/[^/]+\/([A-Za-z]+)/);
    if (g) return g[1];
    const r = u.match(/\/i\/api\/(?:1\.1|2)\/([a-z_/]+?)(?:\.json)?(?:\?|$)/);
    return r ? r[1] : "";
  };
  const put = (op: string, status: number, body: string) => {
    w.__duoXq.push({ op, status, body: body.length > 4000000 ? "" : body, t: Date.now() });
    if (w.__duoXq.length > 80) w.__duoXq.splice(0, w.__duoXq.length - 80);
  };
  const XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (this: any, _m: string, u: string | URL) { this.__duoU = String(u); return (XO as any).apply(this, arguments as any); } as any;
  XMLHttpRequest.prototype.send = function (this: any) {
    const x = this; const op = opOf(String(x.__duoU || ""));
    if (op) x.addEventListener("load", () => { try { put(op, x.status, typeof x.responseText === "string" ? x.responseText : ""); } catch { put(op, x.status, ""); } });
    return (XS as any).apply(this, arguments as any);
  } as any;
  const F = window.fetch;
  window.fetch = async function (this: any, ...a: any[]) {
    const u = String((a[0] && a[0].url) || a[0]); const op = opOf(u);
    const res = await (F as any).apply(this, a);
    if (op) res.clone().text().then((b: string) => put(op, res.status, b), () => put(op, res.status, ""));
    return res;
  } as any;
  return true;
}

/** What the page shows about the account: who is signed in, a sign-in screen, a locked account, an error page. */
export function pageState(): { me: string | null; login: boolean; locked: boolean; error: string | null; path: string } {
  const p = location.pathname;
  const prof = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]') as HTMLAnchorElement | null;
  let me: string | null = prof ? (prof.getAttribute("href") || "").replace(/^\//, "").split("/")[0] || null : null;
  if (!me) {
    const sw = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]') as HTMLElement | null;
    const m = sw && sw.innerText.match(/@([A-Za-z0-9_]{1,15})/);
    if (m) me = m[1];
  }
  const text = ((document.body && document.body.innerText) || "").slice(0, 3000);
  const login = !me && (/^\/(i\/flow\/login|login|i\/flow\/signup)/.test(p) || !!document.querySelector('[data-testid="loginButton"], a[href="/login"]'));
  const locked = /^\/account\/access/.test(p) || /your account (is|has been) (locked|suspended)|account is temporarily locked/i.test(text);
  const em = text.match(/something went wrong[^\n]{0,80}|rate limit exceeded|you are over the daily limit[^\n]{0,80}/i);
  return { me, login, locked, error: em ? em[0] : null, path: p };
}

/** In-app page change, as X's own links do (history + popstate), so the recorder keeps running. Returns the time from
 *  which answers belong to this page. */
export function pageGo(path: string): number {
  const w = window as any;
  const t = Date.now();
  history.pushState({}, "", path);
  dispatchEvent(new PopStateEvent("popstate", { state: {} }));
  w.__duoXt = t;
  return t;
}

/** X's answers of the operations `needRe` (a regex source) since `since`, with those of `keepRe`: `n` counts `needRe`. */
export function pageTake(needRe: string, keepRe: string, since: number): { n: number; caps: { op: string; status: number; body: string }[] } {
  const w = window as any;
  const re = new RegExp("^(" + needRe + ")$"), keep = new RegExp("^(" + needRe + "|" + (keepRe || "-") + ")$");
  const q = (w.__duoXq || []).filter((c: any) => c.t >= since);
  return { n: q.filter((c: any) => re.test(c.op)).length, caps: q.filter((c: any) => keep.test(c.op)).map((c: any) => ({ op: c.op, status: c.status, body: c.body })) };
}

/** Every answer's operation, status and size since `since` (what the page asked X for). */
export function pageOps(since: number): string[] {
  return ((window as any).__duoXq || []).filter((c: any) => c.t >= since).map((c: any) => c.op + " " + c.status + " " + c.body.length);
}

/** One scroll to the end of the page, which makes X's app ask for the next page of a timeline. */
export function pageScroll(): number { window.scrollTo(0, document.documentElement.scrollHeight); return document.documentElement.scrollHeight; }

/** likejob.js, as two steps: the post's state, and one press of its Like button. */
export function pageLikeState(id: string): { found: boolean; liked: boolean; button: boolean } {
  const art = [...document.querySelectorAll("article")].find((a) => a.querySelector('a[href*="/status/' + id + '"] time') || a.getAttribute("tabindex") === "-1");
  if (!art) return { found: false, liked: false, button: false };
  return { found: true, liked: !!art.querySelector('[data-testid="unlike"]'), button: !!art.querySelector('[data-testid="like"]') };
}
export function pageLikeClick(id: string): boolean {
  const art = [...document.querySelectorAll("article")].find((a) => a.querySelector('a[href*="/status/' + id + '"] time') || a.getAttribute("tabindex") === "-1");
  const b = art && (art.querySelector('[data-testid="like"]') as HTMLElement | null);
  if (!b) return false;
  b.click();
  return true;
}

/** followjob.js, as two steps. Buttons by aria-label: "Follow @h" (not following), "Following @h" / "Unfollow @h"
 *  (already), "Pending" (a request to a protected account). "Subscribe to @h" is another button and is never pressed. */
export function pageFollowState(handle: string): { following: boolean; can: boolean; pending: boolean; gone: boolean } {
  const h = handle.toLowerCase();
  const lab = (b: Element) => (b.getAttribute("aria-label") || "").trim().toLowerCase();
  const all = [...document.querySelectorAll('[data-testid="primaryColumn"] button, [data-testid="primaryColumn"] [role="button"]')];
  const t = ((document.body && document.body.innerText) || "").slice(0, 2000);
  return {
    following: all.some((b) => lab(b) === "following @" + h || lab(b) === "unfollow @" + h),
    can: all.some((b) => lab(b) === "follow @" + h),
    pending: all.some((b) => /^pending/.test(lab(b)) || /cancel.*request/.test(lab(b))),
    gone: /this account doesn.t exist|account suspended/i.test(t),
  };
}
export function pageFollowClick(handle: string): boolean {
  const h = handle.toLowerCase();
  const b = [...document.querySelectorAll('[data-testid="primaryColumn"] button, [data-testid="primaryColumn"] [role="button"]')].find((x) => (x.getAttribute("aria-label") || "").trim().toLowerCase() === "follow @" + h) as HTMLElement | undefined;
  if (!b) return false;
  b.click();
  return true;
}

/** replyjob.js, as steps. The reply box under the open post (id) or the home page's post box (id ""): there, and empty? */
export function pageReplyBox(id: string): { onPost: boolean; box: boolean; empty: boolean; limited: boolean } {
  const e = document.querySelector('[data-testid="primaryColumn"] [data-testid="tweetTextarea_0"]') as HTMLElement | null;
  const t = ((document.body && document.body.innerText) || "").slice(0, 4000);
  return {
    onPost: id ? new RegExp("/status/" + id + "(/|$)").test(location.pathname) : location.pathname === "/home",
    box: !!e, empty: !!e && !(e.innerText || "").replace(/\s+/g, " ").trim(),
    limited: /who can reply|people mentioned|can reply to this/i.test(t),
  };
}
/** Puts the cursor in the reply box (the editor wants focus before the paste). */
export function pageReplyFocus(): boolean {
  const e = document.querySelector('[data-testid="primaryColumn"] [data-testid="tweetTextarea_0"]') as HTMLElement | null;
  if (!e) return false;
  e.focus(); e.click();
  return true;
}
/** The text as a paste event, which X's editor takes as typed. */
export function pageReplyPaste(text: string): boolean {
  const e = document.querySelector('[data-testid="primaryColumn"] [data-testid="tweetTextarea_0"]') as HTMLElement | null;
  if (!e) return false;
  const dt = new DataTransfer(); dt.setData("text/plain", text);
  e.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  return true;
}
/** The pictures into the reply box's own file input. */
export function pageReplyAttach(imgs: { b64: string; type: string; name: string }[]): boolean {
  const inp = document.querySelector('[data-testid="primaryColumn"] input[data-testid="fileInput"]') as HTMLInputElement | null;
  if (!inp) return false;
  const d2 = new DataTransfer();
  for (const f of imgs) {
    const bin = atob(f.b64); const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    d2.items.add(new File([u8], f.name, { type: f.type }));
  }
  inp.files = d2.files; inp.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}
/** What the box holds now: the text (spaces folded), how many pictures show, whether Reply can be pressed. */
export function pageReplyCheck(): { text: string; pictures: number; ready: boolean } {
  const e = document.querySelector('[data-testid="primaryColumn"] [data-testid="tweetTextarea_0"]') as HTMLElement | null;
  const btn = document.querySelector('[data-testid="primaryColumn"] [data-testid="tweetButtonInline"]') as HTMLButtonElement | null;
  return {
    text: ((e && e.innerText) || "").replace(/\s+/g, " ").trim(),
    pictures: document.querySelectorAll('[data-testid="primaryColumn"] [data-testid="attachments"] img, [data-testid="primaryColumn"] [data-testid="attachments"] video').length,
    ready: !!btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true",
  };
}
/** Presses Reply once. Answers the time from which X's answer (CreateTweet) belongs to this press. */
export function pageReplyPress(): number {
  const btn = document.querySelector('[data-testid="primaryColumn"] [data-testid="tweetButtonInline"]') as HTMLButtonElement | null;
  if (!btn) return 0;
  const t = Date.now();
  btn.click();
  return t;
}
/** After the press: our reply's id from X's CreateTweet answer, X's refusal, the "sent" notice's link, an emptied box. */
export function pageReplyResult(since: number): { id: string | null; refused: string | null; url: string | null; cleared: boolean } {
  const w = window as any;
  let id: string | null = null, refused: string | null = null;
  const c = (w.__duoXq || []).find((x: any) => x.t >= since && x.op === "CreateTweet");
  if (c) {
    try { id = JSON.parse(c.body).data.create_tweet.tweet_results.result.rest_id || null; } catch { /* below */ }
    if (!id) { let m = ""; try { m = JSON.parse(c.body).errors[0].message; } catch { /* none */ } refused = (m || "HTTP " + c.status).slice(0, 160); }
  }
  const toast = document.querySelector('[data-testid="toast"] a[href*="/status/"]');
  const url = toast ? "https://x.com" + (toast.getAttribute("href") || "").split("/").slice(0, 4).join("/") : null;
  const e = document.querySelector('[data-testid="primaryColumn"] [data-testid="tweetTextarea_0"]') as HTMLElement | null;
  return { id, refused, url, cleared: !((e && e.innerText) || "").replace(/\s+/g, " ").trim() };
}
