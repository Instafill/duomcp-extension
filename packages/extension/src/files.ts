// Photos the server downloaded for a call (docs/protocol.md, "Tool calls" step 1): {file,name,type,size} references,
// fetched with the device token and turned into the {b64,name,type} the page code takes.
import * as Cfg from "./config";

export interface FileRef { file: string; name?: string; type?: string; size?: number }

/** One photo the server downloaded (GET /ext/file/<id>), as the page code takes it. */
export async function fetchFile(ref: FileRef): Promise<{ b64: string; name: string; type: string }> {
  const acct = await Cfg.getAccount();
  if (!acct) throw new Error("this browser is not connected to Duo MCP");
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(String(ref.file))) throw new Error("bad file id");
  const r = await fetch(acct.base + "/ext/file/" + ref.file, { headers: { authorization: "Bearer " + acct.token }, signal: AbortSignal.timeout(60000), cache: "no-store" });
  if (r.status === 401) throw new Error("this browser was disconnected from the account");
  if (!r.ok) throw new Error("photo " + (ref.name || ref.file) + " could not be fetched (" + r.status + "; downloads are kept one hour)");
  const u8 = new Uint8Array(await r.arrayBuffer());
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(u8.subarray(i, i + 0x8000)));
  return { b64: btoa(s), name: ref.name || ref.file + ".jpg", type: ref.type || r.headers.get("content-type") || "image/jpeg" };
}
