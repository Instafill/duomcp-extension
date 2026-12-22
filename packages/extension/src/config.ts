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

/** "Chrome on Windows", "Edge on macOS". */
export function deviceName(): string {
  const ua = (navigator as any).userAgentData;
  const brands: string[] = ua?.brands?.map((b: any) => b.brand) || [];
  const browser = brands.find((b) => /Edge/.test(b)) ? "Edge" : brands.find((b) => /Opera/.test(b)) ? "Opera" : brands.find((b) => /Brave/.test(b)) ? "Brave" : "Chrome";
  const os = ua?.platform || (/Windows/.test(navigator.userAgent) ? "Windows" : /Mac/.test(navigator.userAgent) ? "macOS" : /Linux/.test(navigator.userAgent) ? "Linux" : "");
  return browser + (os ? " on " + os : "");
}
