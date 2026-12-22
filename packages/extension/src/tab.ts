// The one tab Duo MCP works in: opened in the background, reused across calls, reopened if the user closed it. The user's
// own tabs are never driven. Its id lives in chrome.storage.session, so a restarted service worker finds it again.
export async function ensureTab(): Promise<number> {
  const { duoTab } = await chrome.storage.session.get("duoTab");
  if (typeof duoTab === "number") {
    try { const t = await chrome.tabs.get(duoTab); if (t && t.id != null) return t.id; } catch { /* closed */ }
  }
  const t = await chrome.tabs.create({ url: "about:blank", active: false });
  // ask the browser not to discard it (Edge's sleeping tabs may still freeze it: Tab.awake checks before reuse)
  await chrome.tabs.update(t.id!, { autoDiscardable: false }).catch(() => undefined);
  await chrome.storage.session.set({ duoTab: t.id });
  for (const f of tabListeners) await f(t.id!);
  return t.id!;
}

/** Does the tab's page answer at once? false = asleep, frozen, discarded or still loading. */
export async function awake(tabId: number): Promise<boolean> {
  try {
    const t = await chrome.tabs.get(tabId);
    if ((t as any).discarded || (t as any).frozen) return false;
    return (await inPage(tabId, () => 1, [], 5000)) === 1;
  } catch { return false; }
}

/** A tab for this run that answers. Edge puts an idle background tab to sleep after about ten minutes, and a sleeping
 * tab stays deaf even after it is loaded again (2026-12-22: Search Console reads and a Midjourney delivery stood still on
 * one). So a Duo MCP tab that is on a site and does not answer at once is closed and a new one opened: a new tab always
 * answered. (Holding a Web Lock in the page to keep it awake was tried the same day: Search Console's own requests then
 * never came back.) A tab not on a site yet (about:blank, an error page) is kept: it is about to be loaded. */
export async function ensureAwakeTab(): Promise<number> {
  const id = await ensureTab();
  if (!/^https?:/.test(await currentUrl(id)) || (await awake(id))) return id;
  await chrome.storage.session.remove("duoTab");
  await chrome.tabs.remove(id).catch(() => undefined);
  return ensureTab();
}

/** The Duo MCP tab's id, or null when there is none (yet). */
export async function duoTabId(): Promise<number | null> {
  const { duoTab } = await chrome.storage.session.get("duoTab");
  return typeof duoTab === "number" ? duoTab : null;
}

const tabListeners: ((id: number) => Promise<unknown> | unknown)[] = [];
/** Called when a new Duo MCP tab is opened (the pacer moves its blocking rule onto it). */
export function onNewTab(f: (id: number) => Promise<unknown> | unknown): void { tabListeners.push(f); }

export async function currentUrl(tabId: number): Promise<string> {
  try { return (await chrome.tabs.get(tabId)).url || ""; } catch { return ""; }
}

/** Load `url` in the tab and wait until it has finished loading (or failed). */
export async function load(tabId: number, url: string, timeoutMs = 45000): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    let started = false;
    const t = setTimeout(() => { done(); reject(new Error("the page did not finish loading in " + Math.round(timeoutMs / 1000) + " s")); }, timeoutMs);
    const upd = (id: number, info: { status?: string }) => {
      if (id !== tabId) return;
      if (info.status === "loading") started = true;
      if (info.status === "complete" && started) { done(); resolve(); }
    };
    const gone = (id: number) => { if (id === tabId) { done(); reject(new Error("the Duo MCP tab was closed")); } };
    const done = () => { clearTimeout(t); chrome.tabs.onUpdated.removeListener(upd); chrome.tabs.onRemoved.removeListener(gone); };
    chrome.tabs.onUpdated.addListener(upd);
    chrome.tabs.onRemoved.addListener(gone);
    chrome.tabs.update(tabId, { url }).catch((e) => { done(); reject(e); });
  });
  return currentUrl(tabId);
}

/** Run `func(...args)` in the tab's page (world MAIN) and return its (awaited) result. A page that does not answer
 * within `timeoutMs` is an error, never a wait without end: Edge puts idle background tabs to sleep, and a script sent
 * to a sleeping tab waited forever (2026-12-22), holding every later call (the extension runs one at a time). */
export async function inPage<A extends any[], R>(tabId: number, func: (...args: A) => R | Promise<R>, args: A, timeoutMs = 90000): Promise<R> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("the page did not answer in " + Math.round(timeoutMs / 1000) + " s (asleep or frozen?)")), timeoutMs); });
  const [r] = await Promise.race([chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: func as any, args }), late]).finally(() => clearTimeout(timer));
  if (!r) throw new Error("the page did not answer");
  if ((r as any).error) throw new Error(String((r as any).error?.message || (r as any).error));
  return r.result as R;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
