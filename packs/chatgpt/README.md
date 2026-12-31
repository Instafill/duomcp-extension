# ChatGPT pack (plugin directory)

Reads ChatGPT's plugin directory (chatgpt.com/plugins) in the user's browser: each category's list in the directory's
own order, whole listings, and what ChatGPT's own plugin search finds. Code: `packages/extension/src/native/chatgpt`
(`page.ts`: what runs in the page; `parse.ts`: ids, paths, list pages; test `test/chatgpt.test.mjs`).

Why a browser at all: OpenAI publishes no API for the directory. The directory page reads it from chatgpt.com's backend
with the browser's own session, behind Cloudflare, and its search endpoint (`/backend-api/ps/plugins/search`) needs the
web app's own auth headers. A request from a server reaches only Cloudflare's "Verify you are human" page, and cookies
never leave the browser (CLAUDE.md rule 3). The owner chose this on 2026-12-30: "if real browser only, extend duo mcp to
support the actions needed for the import" (a daily import of the directory). Ported from Builders HQ's hand crawl of the
directory (page JavaScript run in a signed-in tab, 2026-12-09..30).

| tool | what it does | requests |
|---|---|---|
| `chatgpt_status` | the tab is on chatgpt.com/plugins; signed in or not; search box present; today's counts | none (one page load if the tab is elsewhere) |
| `chatgpt_plugin_list` {category, page_token?, part?} | one page of one category list: `ids` in order, raw `plugins` entries, `next_page_token`; a page over 2.5 MB of entries comes in `parts` (`page_ids` always has the whole page in order) | 1 a page |
| `chatgpt_plugin_details` {ids: up to 30} | per id `{id, found: true, detail}` (the raw listing) or `{id, found: false, status}` | 1 per id |
| `chatgpt_plugin_search` {query} | result `ids` in ChatGPT's order (at most 50) | none of ours: the page's own search runs |

- **Fetching as the page does.** `GET /backend-api/ps/plugin-categories/<slug>/plugins?scope=GLOBAL&limit=50[&pageToken=]`
  (about 650 a page, whatever limit says) and `GET /backend-api/ps/plugins/<id>?useTemplatePresentation=true`, same
  origin, `credentials: "include"`, no header of ours. The page function fetches only paths under `/backend-api/ps/`.
- **Search is typed, never replayed.** The words go into the page's `input[placeholder="Search plugins"]` (native value
  setter + input event); the service worker reads the `a[href*="/plugins/"]` links every 0.3 s and answers once the list
  has moved and stayed the same for 1.2 s (15 s at most; `settled: false` and a `note` otherwise). Links that carry
  `?search=<words>` are taken when the page uses them. No auth header, token or session answer (`/api/auth/session`) is
  read, copied or sent, ever (the test checks the page code for it); same spirit as gsc's reCAPTCHA rule.
- **Pace.** One directory request at a time, 0.5 s + up to 0.3 s apart: about one listing a second with ChatGPT's answer
  time, so `chatgpt_plugin_details` with 30 ids takes about 30 s (inside the 50 s a call answers in; a slower one answers
  RUNNING and `duo_job` picks it up). That makes ~4,000 listings in about 70 minutes of calls, an eighth of the rate of
  the hand crawl (8 at once for 25 minutes on 2026-12-09, no refusal). Page loads: one per 5 to 8 s (only to open
  /plugins), 300 a day. Daily caps: 8,000 directory requests, 600 searches, 2,000 calls. A 429 pauses ChatGPT in Duo MCP
  for 15 minutes (`chatgptCool`).
- **Stops.** A Cloudflare check (on the page or as the answer to a request) stops ChatGPT until midnight (the pack's stop,
  lifted on the options page after a person clears it in the browser); never solved by script. ChatGPT's sign-in page,
  or a 401/403, is an error for a person to fix.
- **Signed out is the default.** All four tools worked signed out on 2026-12-30, in a browser nobody had signed in to, so no ChatGPT account is needed. Every answer says `signed_in` (true, false, or null when the page
  shows neither). If ChatGPT starts refusing signed-out visitors (a 401/403 or its sign-in page: the tool says so), sign
  in with a separate free ChatGPT account, not a person's main one: results may be personalised (an account's own
  listings are marked), and the risk stays off the main account.
- **Answer size.** An answer must pass Vercel's 4.5 MB body limit twice. A category page can be 5 MB (productivity's
  second page, 2026-12-30), so `chatgpt_plugin_list` answers it in parts of at most 2.5 MB of entries (`part` 0, 1, ...;
  the worker keeps the last page, so the next part costs no request unless the worker was stopped). Details stop at
  3.5 MB of listings and hand back the rest as `not_read`.
- **Opt-in** (`optIn`): OpenAI's terms do not allow automated access to ChatGPT; the tools page says so.
- **Logs** (CLAUDE.md rules 8 and 14): counts only (`hub.logLine`, test `chatgptlog_test.go`): never the search words, a
  plugin's name or its text. The activity log's details show the field name `query`, not its value.
- **If ChatGPT changes a shape**, a list comes back "has no plugin list", or search answers `settled: false` with no ids;
  compare with the hand crawl's notes above and the page's own requests.

## Calling from a script

`POST https://duomcp.com/mcp/chatgpt` (MCP Streamable HTTP, JSON answers) with `Authorization: Bearer duo_key_...`, an
API key of the account (dashboard, "Connected AI apps"; it works for a year) and
`Accept: application/json, text/event-stream`. No `initialize` is needed for `tools/call`. Give every call a `reason`.

    {"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"chatgpt_plugin_details",
     "arguments":{"ids":["plugin_asdk_app_6a789d2ee20c8191a7abd7c3736a7c2c"],"reason":"daily directory import"}}}

The answer's `result.structuredContent` is the data; `result.isError` true means the text says why (a stop, a cap, a
sign-in). A call that runs past 50 s answers `RUNNING job <id>`: call `duo_job` {"id"} on the same endpoint until
it is done; do not start the same call again. The browser runs one call at a time, so send calls one after another.
