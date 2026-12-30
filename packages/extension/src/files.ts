// Photos the server downloaded for a call (docs/protocol.md, "Tool calls" step 1): {file,name,type,size} references,
// fetched with the device token and turned into the {b64,name,type} the page code takes.
import * as Cfg from "./config";

/** `get`: the request that reads the bytes from the server's bucket (a signed link and the headers it needs, the file's
 * own key among them); absent when the server keeps the file itself. */
export interface FileRef { file: string; name?: string; type?: string; size?: number; get?: { url: string; headers?: Record<string, string> } }
const plainHeaders = (h: unknown): Record<string, string> => Object.fromEntries(Object.entries(h && typeof h === "object" ? (h as Record<string, unknown>) : {}).filter(([k, v]) => /^[a-z0-9-]{1,80}$/i.test(k) && typeof v === "string") as [string, string][]);

/** One photo the server downloaded (GET /ext/file/<id>), as the page code takes it. */
export async function fetchFile(ref: FileRef): Promise<{ b64: string; name: string; type: string }> {
  const acct = await Cfg.getAccount();
  if (!acct) throw new Error("this browser is not connected to Duo MCP");
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(String(ref.file))) throw new Error("bad file id");
  // a server with a bucket (R2) gives a signed link to it: read straight from there, without the device token
  const r = ref.get && typeof ref.get.url === "string" && /^https:\/\//.test(ref.get.url)
    ? await fetch(ref.get.url, { headers: plainHeaders(ref.get.headers), signal: AbortSignal.timeout(120000), cache: "no-store", credentials: "omit" })
    : await fetch(acct.base + "/ext/file/" + ref.file, { headers: { authorization: "Bearer " + acct.token }, signal: AbortSignal.timeout(60000), cache: "no-store" });
  if (r.status === 401) throw new Error("this browser was disconnected from the account");
  if (!r.ok) throw new Error("photo " + (ref.name || ref.file) + " could not be fetched (" + r.status + "; downloads are kept one hour)");
  const u8 = new Uint8Array(await r.arrayBuffer());
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(u8.subarray(i, i + 0x8000)));
  return { b64: btoa(s), name: ref.name || ref.file + ".jpg", type: ref.type || r.headers.get("content-type") || "image/jpeg" };
}

/** Hands a picture back (docs/protocol.md, "Files"): the server names a file and where to PUT it, a signed link to its
 * bucket (R2) or, on a server without one, itself (with the device token). Answers the file's id (a tool result's
 * `images` shows it to the calling model) and the request that downloads it: a link that works for 15 minutes and the
 * headers it needs (the file's own key). */
export async function putFile(body: Blob, type: string): Promise<{ file: string; url: string; headers: Record<string, string> }> {
  const acct = await Cfg.getAccount();
  if (!acct) throw new Error("this browser is not connected to Duo MCP");
  const auth = { authorization: "Bearer " + acct.token };
  const n = await fetch(acct.base + "/ext/file/new", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ type, size: body.size }), signal: AbortSignal.timeout(30000) }).catch(() => null);
  if (n && n.status === 401) throw new Error("this browser was disconnected from the account");
  const j = n && n.ok ? await n.json() : await (n ? n.json().catch(() => ({})) : Promise.resolve({}));
  if (!n || !n.ok) throw new Error("Duo MCP did not take the picture (" + (n ? n.status : "no answer") + (j && j.error ? ": " + j.error : "") + ")");
  const put = String(j.put || "");
  const ownServer = put.startsWith(acct.base + "/");
  if (!ownServer && !/^https:\/\//.test(put)) throw new Error("Duo MCP gave no place to send the picture");
  for (let t = 0; ; t++) {
    const r = await fetch(put, { method: "PUT", headers: { "content-type": type, ...plainHeaders(j.headers), ...(ownServer && j.auth ? auth : {}) }, body, credentials: "omit", signal: AbortSignal.timeout(180000) }).catch(() => null);
    if (r && r.ok) return { file: String(j.file), url: String(j.url), headers: plainHeaders(j.get_headers) };
    if (t >= 2 || (r && r.status >= 400 && r.status < 500)) throw new Error("the picture could not be sent (" + (r ? r.status : "no answer") + ")");
    await new Promise((ok) => setTimeout(ok, 2000 * (t + 1)));
  }
}

/** A picture's bytes as hex SHA-256, so the receiver can check the file it put back together. */
export async function sha256(b: Blob): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", await b.arrayBuffer());
  return Array.from(new Uint8Array(d)).map((x) => x.toString(16).padStart(2, "0")).join("");
}
