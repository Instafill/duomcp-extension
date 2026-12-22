# Duo MCP browser extension

The browser half of [Duo MCP](https://duomcp.com): it lets your AI agent (Claude, ChatGPT, or any MCP client) work on
the sites you turn on, **inside your own browser where you are already signed in**, through a fixed set of site tools.
This repository is the full source of the extension that runs in your browser, so you can read exactly what it does
before you give it your shop.

How the pieces fit together: https://duomcp.com/how-it-works. The tools per site, with screenshots:
https://duomcp.com/etsy-mcp.

## What it does and does not do

- It only acts on the sites in `packs/` (today: Etsy, and Midjourney for users who turn it on). The browser only lets it reach those sites
  (`host_permissions` in `packages/extension/manifest.json`) plus duomcp.com, where it picks up your agent's calls.
- It works in **its own tab** (Midjourney: a window it opens while sending a job) and never drives the tabs you are using.
- It is **paced like a person**: one page load every 30 s on Etsy, daily caps, and it stops for the day if the site
  shows a restricted or "are you a robot" page (`src/limits.ts`, `src/pacer.ts`). It never solves captchas.
- Write tools save nothing unless asked: `save: "check"` reports what would change. It has no purchase, payment or
  delete path, and the click step refuses buttons like Buy, Pay or Delete (`src/interp.ts`).
- Your device token stays in `chrome.storage.local` and is only sent to duomcp.com.

## Install

**From a release:** download `duomcp-extension.zip` from
[the latest release](https://github.com/Instafill/duomcp-extension/releases/latest) and unzip it. In Chrome open
`chrome://extensions` (Edge: `edge://extensions`), turn on **Developer mode**, press **Load unpacked** and pick the
folder. Then open https://duomcp.com/connect: the extension links itself to your account.

**From source:**

```sh
corepack enable
pnpm install
pnpm build        # the extension is in packages/extension/dist: load that folder unpacked
pnpm test
```

## Layout

| path | what |
|---|---|
| `packages/extension` | the MV3 extension: connection to duomcp.com (`conn.ts`), the step runner (`interp.ts`), pacing, and the site code in `src/native/<site>/` |
| `packages/recipe` | the pack format and URL checks shared with the server |
| `packs/<site>/pack.json` | a site's tools: their inputs, domains, pacing and steps (data only; packs cannot add code) |
| `packs/<site>/docs.json` | the text of the site's tools page on duomcp.com |

This repository is published from Duo MCP's main (private) repository with every extension release; the server is not
included. Issues and pull requests are welcome here.

## License

MIT, see [LICENSE](LICENSE).
