# Duo MCP browser extension

The browser half of [Duo MCP](https://duomcp.com): an MV3 extension that runs MCP tool calls on real sites, **in your own
signed-in browser**. Your agent (Claude, ChatGPT, any remote-MCP client) calls a tool; this code does it in the page.
No headless browser, no CDP, no cookies leaving your machine.

**Paper:** [HTML](https://duomcp.com/paper) · [PDF](https://duomcp.com/paper.pdf) &nbsp;|&nbsp;
[How it works](https://duomcp.com/how-it-works) &nbsp;|&nbsp;
Tools: [Etsy](https://duomcp.com/etsy-mcp), [Midjourney](https://duomcp.com/midjourney-mcp), [Google Search Console](https://duomcp.com/gsc-mcp), [X](https://duomcp.com/x-mcp), [ChatGPT plugin directory](https://duomcp.com/chatgpt-mcp) &nbsp;|&nbsp;
[Latest release](https://github.com/Instafill/duomcp-extension/releases/latest)

## Architecture

![Architecture: agent, server, job queue, push service, and the extension in your browser](docs/architecture.svg)

The server can't reach your machine and holds no sockets, so calls wait in a queue and a push wakes the worker. A
1-minute alarm covers lost pushes.

![One tool call, from the agent's request to the read-back](docs/tool-call.svg)

More in the paper: [design](https://duomcp.com/paper#s4), [safety](https://duomcp.com/paper#s5), [measurements](https://duomcp.com/paper#s8), [limitations](https://duomcp.com/paper#s9).

## Packs

A site is a pack, [`packs/<site>/pack.json`](packs): domains, limits, JSON Schemas and steps. MV3 bans remote code, so a
pack is **data**. The server can send a newer one, but it can't add code or widen the domains.

```json
{ "id": "etsy_reply_review", "kind": "write",
  "steps": [
    { "id": "open",  "op": "navigate", "url": "https://www.etsy.com/your/shops/me/dashboard/activity" },
    { "id": "reply", "op": "native",   "fn": "etsy.reviews.reply", "args": { "input": "{{input}}" } }
  ] }
```

A slow tool can also carry `follow`: give it `deliver_to` and the browser polls and POSTs the files and the result to
your link itself: file `n` to `<link>/<n>`, then the outcome as JSON. See [`follow.ts`](packages/extension/src/follow.ts).

Steps that run today: `navigate`, `read`, `click`, `fill`, `native`. Most of the work is in `native` functions compiled
into the extension, so a new site needs a release.

## Guarantees

| what | where to check |
|---|---|
| Only the listed sites | static `host_permissions` in [`manifest.json`](packages/extension/manifest.json), URL check in [`recipe`](packages/recipe/src/index.ts) |
| Paced, with daily caps (Etsy: 1 page load / 30 s) | [`limits.ts`](packages/extension/src/limits.ts); [`pacer.ts`](packages/extension/src/pacer.ts) blocks early loads with a `declarativeNetRequest` rule on its own tab only |
| Stops until midnight on a restriction or captcha page, never solves one | [`limits.ts`](packages/extension/src/limits.ts), [`watch.ts`](packages/extension/src/content/watch.ts) |
| Works in its own tab, or a window it opens to send a Midjourney job | [`tab.ts`](packages/extension/src/tab.ts) |
| Etsy writes are dry runs unless the call sets `save`, `post` or `send` | [`packs/etsy/pack.json`](packs/etsy/pack.json) |
| No cookie access | no `cookies` permission in [`manifest.json`](packages/extension/manifest.json) |

Many sites restrict automation, and the account risk is yours. Midjourney's terms forbid it, so that pack is off until
you turn it on.

## Install

Unzip `duomcp-extension.zip` from the [latest release](https://github.com/Instafill/duomcp-extension/releases/latest),
open `chrome://extensions` or `edge://extensions`, turn on **Developer mode**, press **Load unpacked** and pick the
folder. Then open https://duomcp.com/connect to link it.

## Build

```sh
corepack enable && pnpm install
pnpm build    # -> packages/extension/dist, load it unpacked
pnpm test
```

Start reading at [`conn.ts`](packages/extension/src/conn.ts) (push, poll, results), then
[`interp.ts`](packages/extension/src/interp.ts) (step runner) and [`src/native/`](packages/extension/src/native) (site code).

Published from a private repository with each extension release; the server isn't included. Issues and PRs are welcome.
To cite the paper, use [`CITATION.cff`](CITATION.cff). [MIT](LICENSE).
