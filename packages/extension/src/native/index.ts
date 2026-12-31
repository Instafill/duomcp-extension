// Functions compiled into the extension that a pack's `native` step may call by name. Packs cannot add to this list.
import type { PackManifest } from "@duomcp/recipe";
import * as etsy from "./etsy/editor";
import * as etsyReviews from "./etsy/reviews";
import * as etsyMessages from "./etsy/messages";
import * as mj from "./midjourney/index";
import * as gsc from "./gsc/index";
import * as x from "./x/index";
import * as chatgpt from "./chatgpt/index";

export interface NativeCall { pack: PackManifest; tabId: number; args: Record<string, unknown>; progress: (t: string) => void }
export type NativeFn = (c: NativeCall) => Promise<{ text: string; data?: unknown; images?: string[] }>;

export const NATIVE: Record<string, NativeFn> = {
  "etsy.editor.run": etsy.run,
  "etsy.editor.read": etsy.read,
  "etsy.reviews.list": etsyReviews.list,
  "etsy.reviews.reply": etsyReviews.reply,
  "etsy.messages.list": etsyMessages.list,
  "etsy.messages.read": etsyMessages.read,
  "etsy.messages.send": etsyMessages.send,
  "midjourney.status": mj.status,
  "midjourney.imagine": mj.imagine,
  "midjourney.edit": mj.edit,
  "midjourney.upscale": mj.upscale,
  "midjourney.vary": mj.vary,
  "midjourney.job": mj.job,
  "midjourney.recent": mj.recent,
  "midjourney.folder": mj.folder,
  "midjourney.save": mj.save,
  "midjourney.images": mj.images,
  "midjourney.upload": mj.upload,
  "gsc.sites": gsc.sites,
  "gsc.links": gsc.links,
  "gsc.linkDetails": gsc.linkDetails,
  "gsc.indexing": gsc.indexing,
  "gsc.indexingPages": gsc.indexingPages,
  "gsc.validate": gsc.validate,
  "gsc.requestIndexing": gsc.requestIndexing,
  "gsc.performance": gsc.performance,
  "gsc.sitemaps": gsc.sitemaps,
  "x.status": x.status,
  "x.search": x.search,
  "x.profile": x.profile,
  "x.post": x.post,
  "x.about": x.about,
  "x.like": x.like,
  "x.follow": x.follow,
  "x.reply": x.reply,
  "x.createPost": x.createPost,
  "chatgpt.status": chatgpt.status,
  "chatgpt.list": chatgpt.list,
  "chatgpt.details": chatgpt.details,
  "chatgpt.search": chatgpt.search,
};
