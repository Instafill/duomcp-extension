// ChatGPT's plugin directory (chatgpt.com/plugins): pure helpers, shared with the tests (node --test). Shapes measured
// 2026-12-09..30 from a signed-in tab (Builders HQ's hand crawl of the directory):
//   GET /backend-api/ps/plugin-categories/<slug>/plugins?scope=GLOBAL&limit=50[&pageToken=...]
//       -> { plugins: [...], pagination: { next_page_token }, category }   (about 650 a page whatever limit says)
//   GET /backend-api/ps/plugins/<id>?useTemplatePresentation=true -> the listing whole (404 for a few)

/** The directory's categories as its page links them. "featured" and "new-and-noteworthy" are curated lists;
 *  "entertainment" answered no plugins in December 2026 (they sit under "other"). */
export const CATEGORIES = [
  "featured", "new-and-noteworthy", "small-business", "real-estate", "productivity", "communication", "creativity",
  "developer-tools", "healthcare", "finance", "travel", "entertainment", "education-and-research", "sales",
  "business-and-operations", "data-and-analytics", "scientific-research", "security", "other",
] as const;

export const MAX_DETAILS = 30;
export const MAX_RESULTS = 50; // ChatGPT's search box shows at most 50
/** Raw list entries in one answer: a category page can be 5 MB (productivity's second page, 2026-12-30), more than
 * Vercel's 4.5 MB body limit lets through, so a page is answered in parts of at most this much JSON. */
export const MAX_PART = 2_500_000;

/** [from, to) ranges of `items` whose JSON stays under `max` each (at least one item a part). Same items, same parts. */
export function splitParts(items: unknown[], max: number): [number, number][] {
  const out: [number, number][] = [];
  let from = 0, size = 0;
  items.forEach((it, k) => {
    const n = JSON.stringify(it ?? null).length + 1;
    if (k > from && size + n > max) { out.push([from, k]); from = k; size = 0; }
    size += n;
  });
  out.push([from, items.length]);
  return out;
}

/** A category slug: one of the known ones, or one shaped like them (a new category on the page). */
export function categoryOf(v: unknown): string | null {
  const s = String(v ?? "").trim().toLowerCase();
  return /^[a-z0-9]+(-[a-z0-9]+){0,6}$/.test(s) && s.length <= 60 ? s : null;
}

/** A plugin id ("plugin_asdk_app_6a78...", "plugin_connector_..."), or a chatgpt.com/plugins/<id> link. */
export function idOf(v: unknown): string | null {
  let s = String(v ?? "").trim();
  const m = s.match(/chatgpt\.com\/plugins\/([^/?#\s]+)/);
  if (m) { try { s = decodeURIComponent(m[1]); } catch { s = m[1]; } }
  return /^[A-Za-z0-9][A-Za-z0-9_~.-]{2,199}$/.test(s) ? s : null;
}

/** Path segments under /plugins/ that are pages of the directory, not plugins. */
const NOT_PLUGINS = new Set(["category", "categories", "search", "featured", "new", "all", "browse", "discover"]);

/** The plugin ids in a list of link hrefs (the search results' <a href>), in order, once each. */
export function idsFromHrefs(hrefs: string[]): string[] {
  const out: string[] = [];
  for (const h of hrefs) {
    const m = String(h || "").match(/\/plugins\/([^/?#\s]+)(?:[/?#]|$)/);
    if (!m) continue;
    let id = m[1];
    try { id = decodeURIComponent(id); } catch { /* keep */ }
    if (NOT_PLUGINS.has(id.toLowerCase()) || !idOf(id) || out.includes(id)) continue;
    out.push(id);
  }
  return out;
}

/** The ids asked for: an array (or one comma-separated string) of ids or links, deduplicated, at most MAX_DETAILS. */
export function idsOf(v: unknown): { ids: string[]; bad: string[] } {
  const raw = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [];
  const ids: string[] = [], bad: string[] = [];
  for (const x of raw) {
    const id = idOf(x);
    if (!id) { if (String(x ?? "").trim()) bad.push(String(x).slice(0, 80)); continue; }
    if (!ids.includes(id)) ids.push(id);
  }
  return { ids, bad };
}

/** The path of one page of a category list. */
export function listPath(category: string, pageToken?: string | null): string {
  return `/backend-api/ps/plugin-categories/${encodeURIComponent(category)}/plugins?scope=GLOBAL&limit=50` + (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "");
}

export const detailPath = (id: string) => `/backend-api/ps/plugins/${encodeURIComponent(id)}?useTemplatePresentation=true`;

/** One page of a category list: the ids in the directory's order, the raw entries, the next page's token. */
export function listPage(j: any): { ids: string[]; plugins: any[]; next_page_token: string | null; category: unknown } | null {
  if (!j || typeof j !== "object" || !Array.isArray(j.plugins)) return null;
  const plugins = j.plugins.filter((p: any) => p && typeof p === "object" && typeof p.id === "string");
  return { ids: plugins.map((p: any) => p.id), plugins, next_page_token: (j.pagination && typeof j.pagination.next_page_token === "string" && j.pagination.next_page_token) || null, category: j.category ?? null };
}

/** The listing's display name, for the tool's text only (never logged). */
export function nameOf(d: any): string {
  const n = d?.release?.display_name || d?.display_name || d?.name || "";
  return String(n).replace(/\s+/g, " ").slice(0, 80);
}
