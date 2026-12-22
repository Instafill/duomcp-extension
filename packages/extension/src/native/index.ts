// Functions compiled into the extension that a pack's `native` step may call by name. Packs cannot add to this list.
import type { PackManifest } from "@duomcp/recipe";
import * as etsy from "./etsy/editor";
import * as etsyReviews from "./etsy/reviews";
import * as etsyMessages from "./etsy/messages";

export interface NativeCall { pack: PackManifest; tabId: number; args: Record<string, unknown>; progress: (t: string) => void }
export type NativeFn = (c: NativeCall) => Promise<{ text: string; data?: unknown }>;

export const NATIVE: Record<string, NativeFn> = {
  "etsy.editor.run": etsy.run,
  "etsy.editor.read": etsy.read,
  "etsy.reviews.list": etsyReviews.list,
  "etsy.reviews.reply": etsyReviews.reply,
  "etsy.messages.list": etsyMessages.list,
  "etsy.messages.read": etsyMessages.read,
  "etsy.messages.send": etsyMessages.send,
};
