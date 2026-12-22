// The pack and recipe format shared by the extension (which runs recipes) and the relay (which lists them as MCP tools).
// Chrome MV3 forbids remotely hosted code, so a pack is DATA only: this file is the contract the bundled interpreter
// accepts. A capability the interpreter does not have needs a new extension release; a new recipe does not.
// Interpreter version 1. A string "{{input}}" is the whole tool input; "{{input.x}}" one field. Wire protocol: docs/protocol.md.

/** What a pack may touch. The interpreter refuses any request or navigation outside `domains`. */
export interface PackManifest {
  id: string; // "etsy"
  name: string; // "Etsy"
  version: string; // semver of the recipes, not of the extension
  domains: string[]; // ["www.etsy.com", "etsy.com"]: requested as optional host permissions when the pack is enabled
  minInterpreter: string; // lowest interpreter version that can run these recipes
  pacing: Pacing;
  selfCheck?: string; // id of a read-only recipe run once a day
  loggedOut?: Detect; // how to tell the user is signed out
  restricted?: Detect; // how to tell the site has limited the account: stop everything at once
  schemas?: Record<string, JsonSchema>; // shared input schemas, used by Recipe.inputFrom
  tools: Recipe[];
}

/** Writes paced like a person. legacy/etsy-ext uses one Etsy page load per 30 s plus daily caps. */
export interface Pacing {
  minGapMs: number;
  jitterMs: number;
  dailyCaps?: Record<string, number>; // per tool id, or "*" for the whole pack
}

export type Detect = { urlMatches?: string; selector?: string; textIncludes?: string };

/** One MCP tool. */
export interface Recipe {
  id: string; // "etsy_update_price": becomes the MCP tool name
  description: string; // shown to the agent
  kind: "read" | "write"; // write tools ask for confirmation unless the user turned that off for this tool
  input?: JsonSchema; // or inputFrom (+ inputExtra merged into it: properties added, required appended)
  inputFrom?: string;
  inputExtra?: { properties?: Record<string, JsonSchema>; required?: string[] };
  steps: Step[];
  output?: Record<string, string>; // result field -> expression over step results
  follow?: Follow; // a slow tool that answers once the site has the job: how the browser finishes it for a caller who gave deliver_to
}

/** "Deliver when ready" (docs/protocol.md, "Delivery"). The server adds a `deliver_to` input to a tool that has this.
 *  With it, the browser runs `poll` (another tool of the pack) about every 10 s, then once a minute, until its data has
 *  `ready: true` or a non-empty `error`; then the `then` tools in order (they hand files over); then POSTs the outcome
 *  as JSON to deliver_to. Args may use {{input.x}}, {{result.x}} (the data of this tool's answer), {{deliver.url}} and
 *  {{deliver.files}} (deliver_to with /{n} added to its path, for file number n). */
export interface Follow {
  poll: { tool: string; args?: Record<string, unknown> };
  then?: { tool: string; args?: Record<string, unknown> }[];
}

export type JsonSchema = Record<string, unknown>;

/** The interpreter's whole instruction set. Prefer `fetch` (the site's own JSON endpoints, from inside the page with
 *  its session); DOM steps are the fallback. `{{input.x}}` and `{{steps.id.y}}` are the only templating. */
export type Step =
  | { id: string; op: "navigate"; url: string }
  | { id: string; op: "fetch"; method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; url: string; body?: unknown; csrfFrom?: Detect; pick?: string }
  | { id: string; op: "waitFor"; selector: string; timeoutMs?: number }
  | { id: string; op: "read"; selector: string; attr?: string; all?: boolean }
  | { id: string; op: "fill"; selector: string; value: string }
  | { id: string; op: "click"; selector: string }
  | { id: string; op: "select"; selector: string; value: string }
  | { id: string; op: "upload"; selector: string; files: string }
  | { id: string; op: "assert"; expr: string; message: string }
  // A function compiled into the extension (packages/extension/src/native). Packs may call them, never add them.
  | { id: string; op: "native"; fn: string; args: Record<string, unknown> };

export const STEP_OPS = ["navigate", "fetch", "waitFor", "read", "fill", "click", "select", "upload", "assert", "native"] as const;

/** Refuses a URL outside the pack's domains. The interpreter calls this before every navigate and fetch. */
export function allowedUrl(pack: Pick<PackManifest, "domains">, url: string): boolean {
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    host = u.hostname;
  } catch {
    return false;
  }
  return pack.domains.includes(host);
}
