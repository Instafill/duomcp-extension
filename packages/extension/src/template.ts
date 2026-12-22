// Recipe templating, interpreter version 1. A string that is exactly "{{path}}" becomes the value at that path, whatever
// its type ("{{input}}" = the whole tool input). A string with {{path}} inside text gets the value as text (encoded with
// `enc` when given, e.g. encodeURIComponent for URLs). Paths: input, input.x.y, steps.<id>.x. A missing value inside text
// is an error: a URL with an empty listing id must never be loaded.
export interface Ctx { input: unknown; steps: Record<string, unknown>; roots?: Record<string, unknown> } // roots: follow.ts adds result and deliver

const WHOLE = /^\{\{\s*([\w.]+)\s*\}\}$/;
const PART = /\{\{\s*([\w.]+)\s*\}\}/g;

export function lookup(ctx: Ctx, path: string): unknown {
  const [head, ...rest] = path.split(".");
  const extra = ctx.roots && Object.prototype.hasOwnProperty.call(ctx.roots, head);
  let v: unknown = head === "input" ? ctx.input : head === "steps" ? ctx.steps : extra ? ctx.roots![head] : undefined;
  if (head !== "input" && head !== "steps" && !extra) throw new Error("unknown template root: " + head);
  for (const k of rest) {
    if (v == null || typeof v !== "object") return undefined;
    v = (v as Record<string, unknown>)[k];
  }
  return v;
}

export function template(v: unknown, ctx: Ctx, enc?: (s: string) => string): unknown {
  if (typeof v === "string") {
    const w = v.match(WHOLE);
    if (w) return lookup(ctx, w[1]);
    return v.replace(PART, (_, p: string) => {
      const x = lookup(ctx, p);
      if (x == null || x === "" || typeof x === "object") throw new Error("missing value for {{" + p + "}}");
      return enc ? enc(String(x)) : String(x);
    });
  }
  if (Array.isArray(v)) return v.map((x) => template(x, ctx, enc));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, template(x, ctx, enc)]));
  return v;
}

/** Interpreter version this extension runs. A pack whose minInterpreter is higher is not used. */
export const INTERPRETER = 1;
export const supports = (minInterpreter: string | number | undefined) => Number(minInterpreter ?? 1) <= INTERPRETER;
