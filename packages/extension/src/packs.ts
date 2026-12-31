// The packs this browser can run: the copies bundled at build time, replaced by the server's newer copy from `welcome`
// when this interpreter supports it. Packs are data only; `native` steps name functions compiled into the extension.
import type { PackManifest, Recipe } from "@duomcp/recipe";
import etsy from "../../../packs/etsy/pack.json";
import midjourney from "../../../packs/midjourney/pack.json";
import gsc from "../../../packs/gsc/pack.json";
import x from "../../../packs/x/pack.json";
import chatgpt from "../../../packs/chatgpt/pack.json";
import { supports } from "./template";

export const BUNDLED: PackManifest[] = [etsy as unknown as PackManifest, midjourney as unknown as PackManifest, gsc as unknown as PackManifest, x as unknown as PackManifest, chatgpt as unknown as PackManifest];
let current = new Map<string, PackManifest>(BUNDLED.map((p) => [p.id, p]));
let enabled = new Set<string>(BUNDLED.map((p) => p.id));

/** Restore the server's copies saved by an earlier welcome (the service worker may have been restarted). */
export async function loadSaved(): Promise<void> {
  const { serverPacks, enabledPacks } = await chrome.storage.local.get(["serverPacks", "enabledPacks"]);
  if (Array.isArray(serverPacks)) apply(serverPacks as PackManifest[], false);
  if (Array.isArray(enabledPacks)) enabled = new Set(enabledPacks as string[]);
}

/** The server's list: its enabled packs. Unsupported or unknown-domain packs keep the bundled copy (if any). */
export function apply(list: PackManifest[], save = true): void {
  const next = new Map<string, PackManifest>(BUNDLED.map((p) => [p.id, p]));
  for (const p of list || []) {
    if (!p || typeof p.id !== "string" || !Array.isArray(p.tools) || !Array.isArray(p.domains)) continue;
    if (!supports(p.minInterpreter)) continue;
    const mine = next.get(p.id);
    // a server copy may not widen what a bundled pack reaches: its domains must be the bundled ones (permissions are static)
    if (mine && !p.domains.every((d) => mine.domains.includes(d))) continue;
    if (!mine) continue; // v1: host access is declared in the manifest, so only bundled sites can run
    next.set(p.id, p);
  }
  current = next;
  enabled = new Set((list || []).map((p) => p && p.id).filter((id): id is string => typeof id === "string" && next.has(id)));
  if (save) chrome.storage.local.set({ serverPacks: list || [], enabledPacks: [...enabled] });
}

export const all = () => [...current.values()];
export const get = (id: string) => current.get(id);
export const isEnabled = (id: string) => enabled.has(id);
export const enabledIds = () => [...enabled];
export const bundledIds = () => BUNDLED.map((p) => p.id);

export function findTool(packId: string, toolId: string): { pack: PackManifest; tool: Recipe } | null {
  const pack = current.get(packId);
  const tool = pack?.tools.find((t) => t.id === toolId);
  return pack && tool ? { pack, tool } : null;
}

/** The pack whose domains hold this URL (top-level page loads, content-script senders). */
export function packOfUrl(url: string | undefined): PackManifest | null {
  if (!url) return null;
  let host = "";
  try { const u = new URL(url); if (u.protocol !== "https:") return null; host = u.hostname; } catch { return null; }
  for (const p of current.values()) if (p.domains.some((d) => host === d || host.endsWith("." + d))) return p;
  return null;
}
