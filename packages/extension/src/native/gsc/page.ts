// The functions that run inside a Search Console page (world MAIN). Each is self-contained: it is serialized and
// injected, so it may use nothing from this file's scope.

/** One call to Search Console's own internal API, the way its pages make it: a POST to the page's batchexecute
 * endpoint, same origin, with the signed-in user's cookies and the page's own session values. The XSRF value is read
 * here and sent to Search Console only: it is never returned, stored or logged. */
export async function pageRpc(rpc: string, req: unknown): Promise<{ answer?: unknown; error?: string; http?: number; signedOut?: boolean }> {
  const w = ((window as any).WIZ_global_data || {}) as Record<string, string>;
  let at = w.SNlM0e, sid = w.FdrFJe, bl = w.cfb2h;
  if (!at) { // an older page shape: the same values in the inline script
    const s = [...document.querySelectorAll("script")].map((x) => x.textContent || "").find((t) => /WIZ_global_data\s*=/.test(t)) || "";
    const get = (k: string) => { const m = new RegExp('"' + k + '":"([^"]*)"').exec(s); try { return m ? JSON.parse('"' + m[1] + '"') : ""; } catch { return ""; } };
    at = get("SNlM0e"); sid = get("FdrFJe"); bl = get("cfb2h");
  }
  if (!at) return { signedOut: true };
  const qs = new URLSearchParams({ rpcids: rpc, "source-path": "/search-console", hl: document.documentElement.lang || "en", _reqid: String(100000 + Math.floor(Math.random() * 800000)), rt: "c" });
  if (sid) qs.set("f.sid", sid);
  if (bl) qs.set("bl", bl);
  const body = new URLSearchParams({ "f.req": JSON.stringify([[[rpc, JSON.stringify(req), null, "generic"]]]), at });
  let res: Response;
  try {
    res = await fetch("/_/SearchConsoleAggReportUi/data/batchexecute?" + qs, { method: "POST", credentials: "include", headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" }, body });
  } catch (e: any) {
    return { error: "the request did not go through: " + String(e && e.message ? e.message : e).slice(0, 100) };
  }
  const text = await res.text();
  if (!res.ok) return { http: res.status, error: "HTTP " + res.status };
  // )]}' then chunks of <length>\n<json>; the answer is the "wrb.fr" entry for this call
  for (const line of text.split("\n")) {
    if (!line.startsWith("[[")) continue;
    let entries: any[];
    try { entries = JSON.parse(line); } catch { continue; }
    for (const e of entries) {
      if (e[0] !== "wrb.fr" || e[1] !== rpc) continue;
      if (e[2]) return { answer: JSON.parse(e[2]) };
      return { error: "Search Console refused it (code " + JSON.stringify(e[5] || null) + ")" };
    }
  }
  return { error: "no answer for this request" };
}

/** The signed-in Google account, as the page's own account button names it. */
export function pageAccount(): string | null {
  const label = document.querySelector('[aria-label^="Google Account:"]');
  const m = label && /\(([^)]+@[^)]+)\)/.exec(label.getAttribute("aria-label") || "");
  return m ? m[1].toLowerCase() : null;
}
