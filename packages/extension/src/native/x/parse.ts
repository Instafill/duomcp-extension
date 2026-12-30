// X (x.com): how the answers of X's own web app become users and posts. Pure functions, run in the service worker and
// in the tests. The shapes are the ones the VideoMakers crawler read from x.com in November 2026 (its
// x-crawler.js: the 2026 user schema with `core`, `profile_bio`, `relationship_counts`,
// `tweet_counts`, `avatar`; the old `legacy` block kept as a fallback). Nothing here makes a request.

export interface XUser {
  id: string; handle: string; name: string; bio: string; avatar: string | null; banner: string | null;
  followers: number | null; following: number | null; posts: number | null; media_count: number | null;
  verified: boolean; protected: boolean; location: string | null; website: string | null; joined: string | null;
  you_follow?: boolean; follows_you?: boolean;
}
export interface XMedia { type: string; url: string | null; video_url?: string | null; duration_ms?: number | null; width?: number | null; height?: number | null }
export interface XPost {
  id: string; url: string; handle: string; name: string; text: string; created_at: string | null; lang: string | null;
  views: number | null; likes: number | null; reposts: number | null; replies: number | null; quotes: number | null; bookmarks: number | null;
  reply_to: { id: string; handle: string } | null; quoted: { id: string; handle: string; text: string } | null;
  media: XMedia[]; liked?: boolean; pinned?: boolean;
  repost_of?: XPost; // a repost: the post that was reposted (this one's text and counts are the original's)
}
export interface Captured { op: string; status: number; body: string }

const num = (v: unknown): number | null => (v === null || v === undefined || v === "" || isNaN(Number(v)) ? null : Number(v));
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const iso = (v: unknown): string | null => { if (typeof v !== "string" && typeof v !== "number") return null; const d = new Date(v as any); return isNaN(d.getTime()) ? null : d.toISOString(); };

/** t.co links back to what they stand for. */
export function expand(t: string, e: any): string {
  try { for (const u of (e && e.urls) || []) if (u.url && u.expanded_url) t = t.split(u.url).join(u.expanded_url); } catch { /* keep */ }
  return t;
}

export function userFrom(u: any): XUser | null {
  if (!u || u.__typename !== "User") return null;
  const L = u.legacy || {}, C = u.core || {}, PB = u.profile_bio || {}, RC = u.relationship_counts || {}, TC = u.tweet_counts || {};
  const handle = C.screen_name || L.screen_name;
  if (!handle || !u.rest_id) return null;
  const dE = (PB.entities && PB.entities.description) || (L.entities && L.entities.description);
  const uE = (PB.entities && PB.entities.url) || (L.entities && L.entities.url);
  const RP = u.relationship_perspectives || {};
  const out: XUser = {
    id: String(u.rest_id), handle, name: C.name || L.name || handle, bio: expand(PB.description ?? L.description ?? "", dE),
    avatar: str(u.avatar && u.avatar.image_url) || str(L.profile_image_url_https), banner: str(u.banner && u.banner.image_url) || str(L.profile_banner_url),
    followers: num(RC.followers ?? L.followers_count), following: num(RC.following ?? L.friends_count),
    posts: num(TC.tweets ?? L.statuses_count), media_count: num(TC.media_tweets ?? L.media_count),
    verified: !!(u.is_blue_verified || (u.verification && u.verification.verified)),
    protected: !!((u.privacy && u.privacy.protected) ?? L.protected),
    location: str(u.location && u.location.location) || str(L.location),
    website: uE && uE.urls && uE.urls[0] ? str(uE.urls[0].expanded_url) : null,
    joined: iso(C.created_at || L.created_at),
  };
  const yf = RP.following ?? L.following, fy = RP.followed_by ?? L.followed_by;
  if (typeof yf === "boolean") out.you_follow = yf;
  if (typeof fy === "boolean") out.follows_you = fy;
  return out;
}

function mediaOf(L: any): XMedia[] {
  const list = (L.extended_entities && L.extended_entities.media) || (L.entities && L.entities.media) || [];
  return list.map((m: any) => {
    const vi = m.video_info || {};
    const mp4 = (vi.variants || []).filter((v: any) => v.content_type === "video/mp4").sort((a: any, b: any) => (b.bitrate || 0) - (a.bitrate || 0));
    const o: XMedia = { type: String(m.type || "photo"), url: str(m.media_url_https), width: num(m.original_info && m.original_info.width), height: num(m.original_info && m.original_info.height) };
    if (m.type === "video" || m.type === "animated_gif") { o.video_url = mp4[0] ? str(mp4[0].url) : null; o.duration_ms = num(vi.duration_millis); }
    return o;
  });
}

/** A post (Tweet or TweetWithVisibilityResults) and its author. */
export function postFrom(t0: any, depth = 0): { post: XPost; user: XUser } | null {
  let t = t0;
  if (t && t.__typename === "TweetWithVisibilityResults") t = t.tweet;
  if (!t || !t.legacy || !t.rest_id) return null;
  const user = userFrom(t.core && t.core.user_results && t.core.user_results.result);
  if (!user) return null;
  const L = t.legacy;
  const rt = L.retweeted_status_result && L.retweeted_status_result.result;
  const nt = t.note_tweet && t.note_tweet.note_tweet_results && t.note_tweet.note_tweet_results.result;
  let text = nt ? expand(nt.text || "", nt.entity_set) : expand(L.full_text || "", L.entities);
  text = text.replace(/\s*https:\/\/t\.co\/\w+\s*$/, "").trim();
  const q = t.quoted_status_result && t.quoted_status_result.result;
  const qp = q && depth < 1 ? postFrom(q, depth + 1) : null;
  const post: XPost = {
    id: String(t.rest_id), url: "https://x.com/" + user.handle + "/status/" + t.rest_id, handle: user.handle, name: user.name, text,
    created_at: iso(L.created_at), lang: str(L.lang),
    views: num(t.views && t.views.count), likes: num(L.favorite_count), reposts: num(L.retweet_count), replies: num(L.reply_count),
    quotes: num(L.quote_count), bookmarks: num(L.bookmark_count),
    reply_to: L.in_reply_to_status_id_str ? { id: String(L.in_reply_to_status_id_str), handle: String(L.in_reply_to_screen_name || "") } : null,
    quoted: qp ? { id: qp.post.id, handle: qp.post.handle, text: qp.post.text.slice(0, 280) } : null,
    media: mediaOf(L),
  };
  if (typeof L.favorited === "boolean") post.liked = L.favorited;
  if (rt && depth < 1) { const o = postFrom(rt, depth + 1); if (o) post.repost_of = o.post; }
  return { post, user };
}

function walk(o: any, fn: (o: any) => boolean | void, d = 0): void {
  if (!o || typeof o !== "object" || d > 60) return;
  if (fn(o) === true) return; // handled: do not look inside
  for (const k in o) { const v = o[k]; if (v && typeof v === "object") walk(v, fn, d + 1); }
}

export interface Collected { users: Record<string, XUser>; posts: XPost[]; people: string[]; errors: string[] }

/** Timeline items in the order X shows them: posts (with what they quote or repost folded in, not listed twice) and
 *  people (a People search, "Who to follow"). Every author and every user object met is kept in `users`, by handle in
 *  lower case. `errors`: X's own error messages in the answers. */
export function collect(caps: Captured[]): Collected {
  const users: Record<string, XUser> = {};
  const posts: XPost[] = [];
  const seen = new Set<string>();
  const people: string[] = [];
  const errors: string[] = [];
  const putUser = (u: XUser) => { const k = u.handle.toLowerCase(); users[k] = { ...(users[k] || {}), ...Object.fromEntries(Object.entries(u).filter(([, v]) => v !== null && v !== undefined && v !== "")) } as XUser; if (!users[k].handle) users[k] = u; };
  for (const c of caps) {
    let j: any;
    try { j = JSON.parse(c.body); } catch { continue; }
    for (const e of (j && j.errors) || []) if (e && e.message) errors.push(String(e.message).slice(0, 160));
    walk(j && j.data, (o) => {
      if (o.itemContent || o.content?.itemContent) {
        const ic = o.itemContent || o.content.itemContent;
        const tr = ic.tweet_results && ic.tweet_results.result;
        if (tr) {
          const r = postFrom(tr);
          if (r) {
            putUser(r.user);
            // the authors of what it quotes or reposts
            walk(tr, (x) => { if (x.__typename !== "User") return false; const u = userFrom(x); if (u && u.handle.toLowerCase() !== r.user.handle.toLowerCase()) putUser(u); return true; });
            if (!seen.has(r.post.id)) { seen.add(r.post.id); if (String(o.entryId || "").startsWith("pinned") || ic.socialContext?.contextType === "Pin") r.post.pinned = true; posts.push(r.post); }
          }
          return true;
        }
        const ur = ic.user_results && ic.user_results.result;
        if (ur) { const u = userFrom(ur); if (u) { putUser(u); if (!people.includes(u.handle.toLowerCase())) people.push(u.handle.toLowerCase()); } return true; }
      }
      // a profile timeline sits INSIDE its user (data.user.result.timeline): keep the user and look inside
      if (o.__typename === "User") { const u = userFrom(o); if (u) putUser(u); return false; }
      return false;
    });
  }
  return { users, posts, people, errors };
}

export interface XAbout { handle: string; based_in: string | null; based_in_accurate: boolean | null; source: string | null; username_changes: number | null; last_username_change: string | null; joined: string | null; verified: boolean; verified_since: string | null; affiliate: string | null; fields: Record<string, string | number | boolean> }

/** "About this account" (AboutAccountQuery), as x.com/<handle>/about shows it. Unknown fields are kept in `fields`
 *  (strings, numbers and booleans only), so a new line X adds is not lost. */
export function aboutFrom(handle: string, body: string): XAbout | null {
  let r: any;
  try { r = JSON.parse(body).data.user_result_by_screen_name.result; } catch { return null; }
  if (!r) return null;
  const a = r.about_profile || {};
  const fields: Record<string, string | number | boolean> = {};
  walk(a, (o) => { for (const [k, v] of Object.entries(o)) if (["string", "number", "boolean"].includes(typeof v)) fields[k] = v as any; });
  const vi = r.verification_info || {};
  return {
    handle: (r.core && r.core.screen_name) || handle,
    based_in: str(a.account_based_in), based_in_accurate: typeof a.location_accurate === "boolean" ? a.location_accurate : null,
    source: str(a.source), username_changes: num(a.username_changes && a.username_changes.count),
    last_username_change: iso(a.username_changes && a.username_changes.last_changed_at_msec ? Number(a.username_changes.last_changed_at_msec) : null),
    joined: iso(r.core && r.core.created_at), verified: !!r.is_blue_verified,
    verified_since: iso(vi.reason && vi.reason.verified_since_msec ? Number(vi.reason.verified_since_msec) : null),
    affiliate: str(a.affiliate_username), fields,
  };
}

/** The id a post link or a bare id names; null when it names none. Takes x.com and twitter.com links. */
export function postId(v: unknown): { id: string; handle: string | null } | null {
  const s = String(v ?? "").trim();
  if (/^\d{5,25}$/.test(s)) return { id: s, handle: null };
  const m = s.match(/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15}|i(?:\/web)?)\/status(?:es)?\/(\d{5,25})/);
  if (!m) return null;
  return { id: m[2], handle: /^i(\/web)?$/.test(m[1]) ? null : m[1] };
}

/** A handle from "@name", "name" or a profile link; null when it is not one. */
export function handleOf(v: unknown): string | null {
  let s = String(v ?? "").trim();
  const m = s.match(/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})(?:[/?#]|$)/);
  if (m) s = m[1];
  s = s.replace(/^@/, "");
  if (!/^[A-Za-z0-9_]{1,15}$/.test(s)) return null;
  if (/^(home|explore|search|i|settings|messages|notifications|compose|login|logout|signup|tos|privacy)$/i.test(s)) return null;
  return s;
}

/** The newest answer of one of these operations, and whether X limited it (429). */
export function rateLimited(caps: Captured[]): boolean { return caps.some((c) => c.status === 429); }

/** A short line for a post, for the tool's text answer. */
export function postLine(p: XPost): string {
  const n = (x: number | null, w: string) => (x === null ? "" : x + " " + w);
  const counts = [n(p.views, "views"), n(p.likes, "likes"), n(p.reposts, "reposts"), n(p.replies, "replies")].filter(Boolean).join(", ");
  const media = p.media.length ? " [" + p.media.map((m) => m.type).join(", ") + "]" : "";
  const body = p.repost_of ? "reposted @" + p.repost_of.handle + ": " + p.repost_of.text : p.text;
  return `${p.url} (${p.created_at ? p.created_at.slice(0, 10) : "?"}; ${counts})${media}${p.pinned ? " [pinned]" : ""}\n  ${body.replace(/\s+/g, " ").slice(0, 280)}`;
}

export function userLine(u: XUser): string {
  return `@${u.handle} (${u.name}): ${u.followers ?? "?"} followers, ${u.posts ?? "?"} posts${u.verified ? ", verified" : ""}${u.location ? ", " + u.location : ""}${u.you_follow ? ", you follow" : ""}\n  ${u.bio.replace(/\s+/g, " ").slice(0, 200)}`;
}
