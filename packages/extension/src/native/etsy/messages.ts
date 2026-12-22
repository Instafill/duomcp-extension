// etsy.messages.list / .read / .send: the shop's conversations with buyers (Etsy has no messages API for sellers).
// Studied 2026-12-21 on /messages/<folder> and /messages/<conversation id>:
// - the list: one row per conversation with a checkbox labelled "Select this conversation with <name> from <when>", an
//   h3 with the name, a snippet line, flags ("Help request", "You have replied to this message") and a link
//   /messages/<10-digit id>;
// - a thread: each message is a "Message:" label inside a block justified flex-end (the shop) or flex-start (the
//   buyer), then the text and its time; "Date:" blocks separate days; the reply box is a textarea "Type your reply" with
//   a "Send" button (type=button); the side panel shows the order (number, item, digital or physical) and the buyer's
//   email address, which these tools never return.
import type { NativeCall } from "../index";
import * as Tab from "../../tab";
import { ToolError, signInText } from "../../errors";

export interface ConvoRow { n: number; conversation_id: string; buyer: string; snippet: string; when: string; unread: boolean; replied: boolean; help_request: boolean }
export interface Msg { from: "buyer" | "shop"; text: string; time: string; day: string }

/** In the page: the conversation rows of the current folder. Self-contained (runs in the page). */
async function readList(limit: number): Promise<{ ok: boolean; why?: string; rows?: ConvoRow[] }> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  if (/\/signin/.test(location.pathname)) return { ok: false, why: "signin" };
  let app: Element | null = null;
  for (let i = 0; i < 40 && !app; i++) { app = document.querySelector(".conversations-subapp"); if (!app) await sleep(300); }
  if (!app) return { ok: false, why: "the Messages page did not load" };
  await sleep(1200);
  const out: ConvoRow[] = [];
  const seen = new Set<string>();
  for (const a of [...app.querySelectorAll("a[href]")]) {
    const id = ((a.getAttribute("href") || "").match(/\/messages\/(\d{6,})/) || [])[1];
    if (!id || seen.has(id)) continue;
    let row: Element = a;
    for (let i = 0; i < 8 && row.parentElement; i++) { if (row.querySelector("h3")) break; row = row.parentElement; }
    const h3 = row.querySelector("h3");
    if (!h3) continue;
    seen.add(id);
    const text = (row as HTMLElement).innerText || "";
    const lines = text.split("\n").map((s) => s.trim()).filter(Boolean).filter((s) => !/^(read message|unread message|Select this conversation.*)$/i.test(s));
    const buyer = (h3 as HTMLElement).innerText.trim();
    const after = lines.slice(lines.indexOf(buyer) + 1);
    const when = after.find((s) => /\bago$|^(yesterday|today)$|^[A-Z][a-z]{2} \d{1,2}(, \d{4})?$|^\d{1,2}:\d{2}\s?[AP]M$/i.test(s)) || "";
    const snippet = after.filter((s) => s !== when && !/^(Help request|You have replied to this message|Order help request)$/i.test(s)).join(" ").slice(0, 300);
    out.push({ n: out.length + 1, conversation_id: id, buyer, snippet, when, unread: /\bunread message\b/i.test(text), replied: /You have replied to this message/i.test(text), help_request: /Help request/i.test(text) });
    if (out.length >= limit) break;
  }
  return { ok: true, rows: out };
}

/** In the page: the messages of the open thread, oldest first, and the order panel (never the email address). */
async function readThread(): Promise<{ ok: boolean; why?: string; buyer?: string; messages?: Msg[]; order?: string; item?: string; kind?: string }> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  if (/\/signin/.test(location.pathname)) return { ok: false, why: "signin" };
  let box: HTMLTextAreaElement | null = null;
  for (let i = 0; i < 40 && !box; i++) { box = document.querySelector("textarea[placeholder='Type your reply']"); if (!box) await sleep(300); }
  if (!box) return { ok: false, why: "the conversation did not open (is the id right?)" };
  await sleep(800);
  const msgs: Msg[] = [];
  let day = "";
  // in page order: "Message:" / "Date:" labels and the timestamps (class timestamp-color) that follow each message
  const nodes = [...document.querySelectorAll("*")].filter((e) => (e.children.length === 0 && /^(Message:|Date:)$/.test(((e as HTMLElement).innerText || "").trim())) || /\btimestamp-color\b/.test(String(e.className || "")));
  for (const m of nodes) {
    if (/\btimestamp-color\b/.test(String(m.className || ""))) {
      const t = ((m as HTMLElement).innerText || "").trim();
      if (msgs.length && !msgs[msgs.length - 1].time && /^\d{1,2}:\d{2}\s?[AP]M$/i.test(t)) msgs[msgs.length - 1].time = t;
      continue;
    }
    const label = ((m as HTMLElement).innerText || "").trim();
    const block = m.parentElement as HTMLElement;
    const lines = (block.innerText || "").split("\n").map((x) => x.trim()).filter(Boolean).filter((x) => x !== label);
    if (label === "Date:") { day = lines.slice(0, 2).join(" "); continue; }
    let up: Element | null = block;
    let from: "buyer" | "shop" = "buyer";
    for (let i = 0; i < 4 && up; i++) {
      up = up.parentElement;
      const c = up ? String(up.className || "") : "";
      if (/justify-content-flex-end/.test(c)) { from = "shop"; break; }
      if (/justify-content-flex-start/.test(c) && !/align-items/.test(c)) { from = "buyer"; break; }
    }
    msgs.push({ from, text: lines.filter((x) => !/^\d{1,2}:\d{2}\s?[AP]M$/i.test(x)).join("\n").slice(0, 4000), time: "", day });
  }
  const side = document.body.innerText;
  const order = (side.match(/#(\d{9,12})/) || [])[1] || "";
  const kind = /Digital download/i.test(side) ? "digital download" : /Ships? (to|by)|Shipping/i.test(side) ? "physical" : "";
  const itemM = side.match(/\d+ items?\n(.+)/);
  const L = side.split("\n").map((x) => x.trim());
  const bi = L.findIndex((x) => /^(Previous Buyer|Buyer|Repeat Buyer|New Buyer)$/i.test(x));
  const buyer = bi > 0 ? L[bi - 1] : "";
  return { ok: true, buyer, messages: msgs, order, item: itemM ? itemM[1].trim().slice(0, 120) : "", kind };
}

/** In the page: type the reply and (if send) press Send; done when the text shows as the shop's last message. */
async function sendInThread(text: string, send: boolean): Promise<{ ok: boolean; why?: string; sent?: boolean }> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const box = document.querySelector("textarea[placeholder='Type your reply']") as HTMLTextAreaElement | null;
  if (!box) return { ok: false, why: "the reply box is not on the page" };
  if (!send) return { ok: true, sent: false };
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  box.focus();
  box.select();
  let typed = false;
  try { typed = document.execCommand("insertText", false, text); } catch { typed = false; }
  if (!typed || box.value !== text) {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    set.call(box, text);
    box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  }
  await sleep(500);
  if (box.value !== text) return { ok: false, why: "the text did not stick in the reply box (nothing was sent)" };
  let btn: HTMLButtonElement | null = null;
  for (let i = 0; i < 40; i++) {
    btn = [...document.querySelectorAll("button")].find((b) => (b as HTMLElement).offsetParent && (b.innerText || "").trim() === "Send") as HTMLButtonElement || null;
    if (btn && !btn.disabled) break;
    await sleep(250);
  }
  if (!btn || btn.disabled) return { ok: false, why: "the Send button stayed disabled (nothing was sent)" };
  btn.click();
  const want = norm(text).slice(0, 80);
  for (let i = 0; i < 60; i++) {
    await sleep(300);
    const shown = [...document.querySelectorAll("*")].some((e) => e.children.length === 0 && norm((e as HTMLElement).innerText || "").startsWith(want));
    if (shown && box.value === "") return { ok: true, sent: true };
  }
  return { ok: false, why: "no confirmation after pressing Send: open the conversation before trying again" };
}

async function onMessages(c: NativeCall): Promise<void> {
  const url = await Tab.currentUrl(c.tabId);
  if (/\/signin/.test(url)) throw new ToolError(signInText(c.pack));
  if (!/etsy\.com\/messages/.test(url)) throw new ToolError("Etsy's Messages page did not open");
}

const inputOf = (c: NativeCall) => (c.args.input || {}) as Record<string, any>;

export async function list(c: NativeCall) {
  await onMessages(c);
  const a = inputOf(c);
  const limit = Math.max(1, Math.min(50, Number(a.limit) || 20));
  c.progress("reading conversations");
  const r = await Tab.inPage(c.tabId, readList, [limit]);
  if (!r.ok) throw new ToolError(r.why === "signin" ? signInText(c.pack) : String(r.why));
  const rows = (r.rows || []).filter((x) => !a.unread_only || x.unread);
  const lines = rows.map((x) => x.n + ". " + x.buyer + " (conversation " + x.conversation_id + "), " + x.when + ": \"" + x.snippet.slice(0, 160) + "\"" + (x.unread ? " [unread]" : "") + (x.help_request ? " [help request]" : "") + (x.replied ? " [you replied last]" : ""));
  return { text: (lines.length ? lines.join("\n") : "no conversations in this folder") + "\nRead one with etsy_read_conversation and its conversation id.", data: { conversations: rows } };
}

export async function read(c: NativeCall) {
  await onMessages(c);
  c.progress("reading the conversation");
  const r = await Tab.inPage(c.tabId, readThread, []);
  if (!r.ok) throw new ToolError(r.why === "signin" ? signInText(c.pack) : String(r.why));
  const ms = r.messages || [];
  const head = "Conversation" + (r.buyer ? " with " + r.buyer : "") + (r.order ? ", order #" + r.order : "") + (r.item ? " (" + r.item + (r.kind ? ", " + r.kind : "") + ")" : "") + ", " + ms.length + " messages, oldest first:";
  const lines = ms.map((m) => (m.from === "shop" ? "SHOP" : "BUYER") + (m.day || m.time ? " [" + [m.day, m.time].filter(Boolean).join(" ") + "]" : "") + ": " + m.text);
  return { text: head + "\n" + lines.join("\n"), data: { order: r.order || null, item: r.item || null, kind: r.kind || null, messages: ms } };
}

export async function send(c: NativeCall) {
  await onMessages(c);
  const a = inputOf(c);
  const text = String(a.text || "").trim();
  const doSend = a.send === true;
  if (!text) throw new ToolError("text is required");
  if (text.length > 4000) throw new ToolError("text is " + text.length + " characters; keep a message under 4000");
  c.progress(doSend ? "sending the message" : "checking the conversation");
  // sending: the Duo MCP tab in front for that moment (a background tab gets no animation frames; Etsy's buttons wait for one)
  let back: number | null = null;
  if (doSend) {
    try {
      const me = await chrome.tabs.get(c.tabId);
      const [cur] = await chrome.tabs.query({ active: true, windowId: me.windowId });
      if (cur && cur.id != null && cur.id !== c.tabId) back = cur.id;
      await chrome.tabs.update(c.tabId, { active: true });
      await Tab.sleep(400);
    } catch { /* still try */ }
  }
  let r: Awaited<ReturnType<typeof sendInThread>>;
  try {
    const t = await Tab.inPage(c.tabId, readThread, []);
    if (!t.ok) throw new ToolError(t.why === "signin" ? signInText(c.pack) : String(t.why));
    r = await Tab.inPage(c.tabId, sendInThread, [text, doSend]);
  } finally {
    if (back != null) await chrome.tabs.update(back, { active: true }).catch(() => undefined);
  }
  if (!r.ok) throw new ToolError(String(r.why));
  if (!r.sent) return { text: "CHECK (nothing sent): the conversation is open and would get this message (" + text.length + " characters). Call again with send: true to send it.", data: { sent: false } };
  return { text: "ok sent the message; it shows in the conversation", data: { sent: true } };
}
