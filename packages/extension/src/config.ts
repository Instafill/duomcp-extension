// Settings and the device token, in chrome.storage.local. The token is never logged or shown.
export const PROD_BASE = "https://duomcp.com";
export const DEV_BASE = "http://localhost:8787";
/** Only these servers may pair this browser or be set as its server. */
export const ALLOWED_BASES = [PROD_BASE, DEV_BASE];

export interface Account { token: string; email: string; base: string }

export async function getBase(): Promise<string> {
  const { base } = await chrome.storage.local.get("base");
  return typeof base === "string" && ALLOWED_BASES.includes(base) ? base : PROD_BASE;
}
export async function setBase(base: string): Promise<void> {
  if (!ALLOWED_BASES.includes(base)) throw new Error("server must be one of " + ALLOWED_BASES.join(", "));
  const cur = await getBase();
  await chrome.storage.local.set({ base });
  if (cur !== base) await chrome.storage.local.remove(["token", "email"]); // a token belongs to one server
}
export async function getAccount(): Promise<Account | null> {
  const { token, email } = await chrome.storage.local.get(["token", "email"]);
  return typeof token === "string" && token ? { token, email: String(email || ""), base: await getBase() } : null;
}
export async function setAccount(token: string, email: string): Promise<void> { await chrome.storage.local.set({ token, email }); }
export async function forget(): Promise<void> { await chrome.storage.local.remove(["token", "email"]); }

export const version = () => chrome.runtime.getManifest().version;

/** The sites this browser takes calls for (empty = every site). Set on the settings page, or by the link the browser
 * was paired with (`ops link <email> <sites>`), which lets several browsers share one extension folder; failing those,
 * `serves.txt` in the extension's folder (site ids, comma or line separated).
 * When the user has several browsers, a call goes to one that names its site before one that serves every site. */
export async function getServes(): Promise<string[]> {
  const { serves } = await chrome.storage.local.get("serves");
  if (Array.isArray(serves)) return serves.map(String);
  try {
    const r = await fetch(chrome.runtime.getURL("serves.txt"));
    if (r.ok) return (await r.text()).split(/[\s,]+/).map((s) => s.trim()).filter((s) => /^[a-z0-9-]{1,40}$/.test(s));
  } catch { /* no file */ }
  return [];
}
export async function setServes(list: string[] | null): Promise<void> {
  if (list === null) await chrome.storage.local.remove("serves");
  else await chrome.storage.local.set({ serves: list.filter((s) => /^[a-z0-9-]{1,40}$/.test(s)) });
}

/** "Chrome on Windows", "Edge on macOS". */
export function deviceName(): string {
  const ua = (navigator as any).userAgentData;
  const brands: string[] = ua?.brands?.map((b: any) => b.brand) || [];
  const browser = brands.find((b) => /Edge/.test(b)) ? "Edge" : brands.find((b) => /Opera/.test(b)) ? "Opera" : brands.find((b) => /Brave/.test(b)) ? "Brave" : "Chrome";
  const os = ua?.platform || (/Windows/.test(navigator.userAgent) ? "Windows" : /Mac/.test(navigator.userAgent) ? "macOS" : /Linux/.test(navigator.userAgent) ? "Linux" : "");
  return browser + (os ? " on " + os : "");
}
