// The recipe interpreter, version 1 (docs/protocol.md, packages/recipe). Runs one tool's steps in the Duo MCP tab.
// Every URL is checked against the pack's domains; every page load waits for the pack's rate limit.
import { allowedUrl, type PackManifest, type Recipe, type Step } from "@duomcp/recipe";
import { template, type Ctx } from "./template";
import * as Pacer from "./pacer";
import * as Tab from "./tab";
import { clock } from "./limits";
import { NATIVE } from "./native";
import { ToolError, signInText } from "./errors";
export { ToolError };

/** `images`: files handed back with putFile that the answer shows the calling model as pictures (docs/protocol.md, "Files"). */
export interface Result { text: string; data?: unknown; images?: string[] }
export type Progress = (text: string) => void;


/** Wait for the pack's page-load gap when it is under 60 s; otherwise refuse with the time it opens. */
export async function paceNav(pack: PackManifest, progress: Progress): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const g = await Pacer.gate(pack, "nav");
    if (g.ok) return;
    if (g.stopped || g.waitMs > 60000) throw new ToolError("rate limit: next " + pack.name + " page load allowed at " + clock(Date.now() + g.waitMs) + " (" + g.why + ")");
    progress("waiting " + Math.ceil(g.waitMs / 1000) + " s before the next " + pack.name + " page load (" + g.why + ")");
    await Tab.sleep(g.waitMs + 300);
  }
  throw new ToolError("rate limit: " + pack.name + " page loads are still too close together; try again in a minute");
}

function loggedOut(pack: PackManifest, url: string): boolean {
  const m = pack.loggedOut?.urlMatches;
  if (!m || !url) return false;
  try { return new URL(url).pathname.includes(m) || new RegExp(m).test(new URL(url).pathname); } catch { return false; }
}

let active: { pack: string; tabId: number } | null = null;
/** The pack whose tool is running in `tabId` now (its page-side run gate is already counted). */
export const activeRunIn = (packId: string, tabId: number | undefined) => !!active && active.pack === packId && active.tabId === tabId;

/** `internal`: a run the browser starts itself (follow.ts). It is not counted against the pack's daily runs, which
 * bound what callers ask for, but a stop (restricted page) holds for it too; page loads are paced and counted as ever. */
export async function run(pack: PackManifest, tool: Recipe, input: unknown, progress: Progress, opts: { internal?: boolean } = {}): Promise<Result> {
  const st = opts.internal ? await Pacer.status(pack) : null;
  if (st && st.stopUntil) throw new ToolError("stopped for the day: " + (st.stopReason || pack.name + " showed a restricted page"));
  const g = st ? { ok: true, stopped: false, waitMs: 0, why: "" } : await Pacer.startRun(pack);
  if (!g.ok) throw new ToolError(g.stopped && g.waitMs > 60000 ? "rate limit: " + g.why + "; " + pack.name + " opens again at " + clock(Date.now() + g.waitMs) : "rate limit: " + g.why);
  const tabId = await Tab.ensureAwakeTab();
  active = { pack: pack.id, tabId };
  const ctx: Ctx = { input: input ?? {}, steps: {} };
  let last: unknown;
  try {
    for (const step of tool.steps) {
      last = await runStep(pack, step, ctx, tabId, progress);
      ctx.steps[step.id] = last;
    }
  } finally {
    active = null;
  }
  if (last && typeof last === "object" && "text" in (last as any)) return last as Result;
  return { text: typeof last === "string" ? last : JSON.stringify(last ?? "done"), data: typeof last === "object" ? last : undefined };
}

async function runStep(pack: PackManifest, step: Step, ctx: Ctx, tabId: number, progress: Progress): Promise<unknown> {
  switch (step.op) {
    case "navigate": {
      const url = String(template(step.url, ctx, encodeURIComponent));
      if (!allowedUrl(pack, url)) throw new ToolError("refused: " + url.split("?")[0] + " is outside " + pack.name + "'s domains");
      await paceNav(pack, progress);
      // the gate says the gap is over; lift the blocking rule now rather than when its alarm fires (Chrome fires alarms
      // up to 30 s late, so back-to-back calls had their own page load blocked)
      await Pacer.refresh(pack);
      progress("opening " + new URL(url).pathname);
      const landed = await Tab.load(tabId, url);
      const frame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 }).catch(() => null);
      if (frame && frame.errorOccurred) throw new ToolError("the page did not load (blocked by the rate limit or offline); try again in a minute");
      if (loggedOut(pack, landed)) throw new ToolError(signInText(pack));
      if (landed && !allowedUrl(pack, landed) && !/^chrome-error:/.test(landed)) throw new ToolError("the page went to another site: " + new URL(landed).hostname);
      if (/^chrome-error:/.test(landed)) throw new ToolError("the page did not load (blocked by the rate limit or offline); try again shortly");
      return { url: landed };
    }
    case "native": {
      const fn = NATIVE[step.fn];
      if (!fn) throw new ToolError("this extension has no function " + step.fn + ": update Duo MCP");
      return fn({ pack, tabId, args: template(step.args, ctx) as Record<string, unknown>, progress });
    }
    case "read": {
      const sel = String(template(step.selector, ctx));
      return Tab.inPage(tabId, (s: string, attr: string | null, all: boolean) => {
        const els = all ? [...document.querySelectorAll(s)] : [document.querySelector(s)].filter(Boolean);
        const val = (e: Element) => (attr ? e.getAttribute(attr) : ((e as HTMLElement).innerText || e.textContent || "").trim());
        return all ? els.map((e) => val(e as Element)) : els[0] ? val(els[0] as Element) : null;
      }, [sel, step.attr ?? null, !!step.all]);
    }
    case "click": {
      const sel = String(template(step.selector, ctx));
      return Tab.inPage(tabId, (s: string) => {
        const e = document.querySelector(s) as HTMLElement | null;
        if (!e) return { error: "nothing matches " + s };
        const label = ((e.innerText || e.getAttribute("aria-label") || "") + "").slice(0, 60);
        if (/\b(buy|purchase|checkout|pay|delete|send message|refund|close shop)\b/i.test(label)) return { error: 'refused to click "' + label + '"' };
        e.click();
        return label || true;
      }, [sel]).then(unwrap);
    }
    case "fill": {
      const sel = String(template(step.selector, ctx));
      const value = String(template(step.value, ctx));
      return Tab.inPage(tabId, (s: string, v: string) => {
        const e = document.querySelector(s) as HTMLInputElement | null;
        if (!e) return { error: "nothing matches " + s };
        const proto = e.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(e, v);
        e.dispatchEvent(new Event("input", { bubbles: true }));
        e.dispatchEvent(new Event("change", { bubbles: true }));
        return e.value === v;
      }, [sel, value]).then(unwrap);
    }
    default:
      throw new ToolError('step "' + step.op + '" is not supported by this version of Duo MCP yet');
  }
}

function unwrap(r: any) { if (r && typeof r === "object" && "error" in r) throw new ToolError(String(r.error)); return r; }
