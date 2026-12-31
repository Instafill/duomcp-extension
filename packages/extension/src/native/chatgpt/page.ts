// Functions that run INSIDE a chatgpt.com page (world MAIN, through chrome.scripting): each is self-contained, since
// Chrome serialises the function alone. None of them sets a timer: Edge runs a background tab's chained timers about
// once a minute (X pack, 2026-12-30), so every wait is the service worker's, between short calls.
// Nothing here reads, copies or replays ChatGPT's own auth headers or any token: the directory's JSON is fetched the
// way the directory page fetches it for a visitor (same origin, the browser's own cookies, no extra header), and search
// is typed into the page's own "Search plugins" box, the way a person searches.

/** What the tab shows: a Cloudflare check, a sign-in page, whether someone is signed in, the search box. */
export function pageState(): { host: string; path: string; challenge: boolean; loginPage: boolean; signedIn: boolean | null; searchBox: boolean; ready: string } {
  const vis = (e: Element | null) => !!e && (e as HTMLElement).getClientRects().length > 0;
  const title = document.title || "";
  const body = ((document.body && document.body.innerText) || "").slice(0, 4000);
  const challenge = /^just a moment|attention required/i.test(title) ||
    !!document.querySelector('iframe[src*="challenges.cloudflare.com"], #challenge-form, #challenge-running, #cf-challenge-running, .cf-turnstile, #turnstile-wrapper') ||
    /verify you are human|checking (if the site connection is secure|your browser)/i.test(body);
  const loginPage = location.hostname !== "chatgpt.com" || /^\/(auth|log-?in|sign-?up)(\/|$)/.test(location.pathname);
  const profile = document.querySelector('[data-testid="accounts-profile-button"], [data-testid="profile-button"], button[aria-label="Open profile menu"]');
  const loginBtn = [...document.querySelectorAll('[data-testid="login-button"], button, a')].some((e) => vis(e) && /^(log in|sign in)$/i.test(((e as HTMLElement).innerText || "").trim()));
  return {
    host: location.hostname, path: location.pathname, challenge, loginPage,
    signedIn: vis(profile) ? true : loginBtn ? false : null,
    searchBox: !!document.querySelector('input[placeholder="Search plugins"]'),
    ready: document.readyState,
  };
}

/** One GET of the directory's own JSON, same origin, with the browser's cookies and no header of ours. Only paths under
 *  /backend-api/ps/ (the directory) are fetched. The body is handed back parsed; a page that is not JSON (a Cloudflare
 *  check, a sign-in page) is reported as such. */
export async function pageGet(path: string): Promise<{ status: number; json?: unknown; size?: number; html?: boolean; challenge?: boolean; error?: string }> {
  if (!/^\/backend-api\/ps\/[A-Za-z0-9_~.%\-/]+(\?[A-Za-z0-9_~.%\-=&+]*)?$/.test(path)) return { status: 0, error: "refused: not a plugin directory path" };
  let res: Response;
  try {
    res = await fetch(path, { credentials: "include" });
  } catch (e: any) {
    return { status: 0, error: "the request did not go through: " + String(e && e.message ? e.message : e).slice(0, 100) };
  }
  const text = await res.text();
  try {
    return { status: res.status, json: JSON.parse(text), size: text.length };
  } catch {
    const html = /<html|<!doctype/i.test(text.slice(0, 600));
    return { status: res.status, size: text.length, html, challenge: html && /just a moment|challenges\.cloudflare\.com|cf-chl|verify you are human/i.test(text.slice(0, 20000)) };
  }
}

/** Types `q` into the page's "Search plugins" box as a person would (the native value setter, then an input event,
 *  which React takes). */
export function pageSearchSet(q: string): { ok: boolean; why?: string; value?: string } {
  const el = document.querySelector('input[placeholder="Search plugins"]') as HTMLInputElement | null;
  if (!el) return { ok: false, why: "no search box" };
  el.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, q);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true, value: el.value };
}

/** The search box's value, the plugin links on the page in DOM order (hrefs only), and whether the page says nothing
 *  was found. */
export function pageSearchRead(): { value: string | null; hrefs: string[]; none: boolean } {
  const el = document.querySelector('input[placeholder="Search plugins"]') as HTMLInputElement | null;
  const hrefs = [...document.querySelectorAll('a[href*="/plugins/"]')].map((a) => a.getAttribute("href") || "").filter(Boolean);
  const body = ((document.body && document.body.innerText) || "").slice(0, 20000);
  return { value: el ? el.value : null, hrefs, none: /no (plugins|results|matches)( were)? found|no plugins match|nothing (was )?found/i.test(body) };
}
