# X pack

Search, profiles, posts, "About this account", like, follow and reply on x.com, in the user's signed-in browser. Code:
`packages/extension/src/native/x` (`parse.ts`: X's answers to users and posts; `page.ts`: what runs in the page).

Ported 2026-12-30 from the VideoMakers runs on kc-local (2026-11-10..12, account @VideoMakers_io): the crawler
`crawl/x-crawler.js` and the run kits' `likejob.js`, `followjob.js`, `replyjob.js` and `statsjob.js` (VideoMakers'
own scripts, kept in its private repository). Claude in Chrome
drove them then, from a runner that started one headless agent per job. Every action they did is a tool here:

| then | now |
|---|---|
| `__cr.search(q, n, f)` (top, live, user) | `x_search` (tab top, latest, people, media; pages) |
| `__cr.profile(h)` (the /media tab) | `x_profile` (tab posts, replies, media; pages) |
| `__cr.post(path)` | `x_post` (the post, its thread, its replies) |
| `__cr.about(h)` | `x_about` |
| `statsjob.js` (our replies' counts) | `x_post` on each of our posts |
| `likejob.js` | `x_like` |
| `followjob.js` | `x_follow` |
| `replyjob.js` (text and the circled profile picture, from a localhost receiver) | `x_reply` (text and up to 4 pictures through Duo MCP's files: a link, an id from `duo_upload_link`, or a data value) |
| `xb <name> who` | `x_status` |
| (new, 2026-12-30: the round's "creators this week" thread) | `x_create_post` (a post from our account; a thread is `x_reply` under it) |

The receiver window (localhost:4599) and its popup button are gone: answers come back as the tool's result, pictures
through the files layer.

- **Reading records, never replays.** A recorder (`pageHook`) wraps the page's `XMLHttpRequest` and `fetch` and keeps
  X's own answers (GraphQL by operation name, and `/i/api/` REST calls), the newest 80, in the page. The service worker
  puts it in at every page commit in the Duo MCP tab only (`install`, webNavigation.onCommitted, injectImmediately);
  the user's own X tabs never get it. The tab moves inside the app (history + popstate, as X's links do); a full load
  only to open x.com, or when the app answers nothing for a page it had already loaded. Operations read:
  `SearchTimeline`, `UserTweets`, `UserTweetsAndReplies`, `UserMedia`, `UserVideoTimeline`, `UserByScreenName`,
  `TweetDetail` (`TweetResultByRestId`), `AboutAccountQuery`; `CreateTweet` gives a reply's id.
- **Pace.** One page every 9 to 15 s (pack pacing; in-app moves are gated like page loads); 700 a day. X's own limits
  seen in November: ~50 profile loads and ~45-60 searches in 15 minutes, then 429. Any 429 pauses X in Duo MCP for 16
  minutes (`xCool`). Writes: 100 likes, 50 follows, 40 replies a day, any two writes 20 s apart, replies 90 s apart
  (`xWrites`); the November runs posted 25 replies in 3 hours.
- **Stops.** A locked account (`/account/access`, "your account is locked") stops X until midnight (the pack's stop,
  lifted on the options page); a sign-in screen is an error for the person to fix. Never solved by script.
- **Writes press the page's buttons** by `data-testid` and `aria-label`: `like`/`unlike`, "Follow @h" /
  "Following @h" (never "Subscribe to @h"), `tweetTextarea_0` (text pasted as a paste event, which the editor takes),
  `fileInput`, `attachments`, `tweetButtonInline`. `x_reply` is a check unless `send: true`, and refuses a reply box that
  already holds a draft. A reply that X does not confirm is reported, never sent again by the tool.
- **Opt-in.** X's terms do not allow automated use without its consent; the tools page says so.
- **Logs** (CLAUDE.md rule 14): the answers name other people, so the activity log keeps counts and outcomes only
  (`hub.logLine`), and the extension's error lines carry no handle.
- **The page code never waits.** Edge runs a background tab's chained timers about once a minute (seen 2026-12-30: a
  400 ms polling loop in the page stood still 60 s), so each page function is one short step and every wait is the
  service worker's.
- **If X changes a shape**, a read comes back empty or "X answered no ...". Every read answers `answers` (each X answer
  the page received: operation, status, size), and `raw: true` adds X's own answers (cut to 200 KB): compare them with
  `parse.ts` (its test has the shapes). On 2026-12-30 the profile timeline was `UserRepliesTimeline`, inside its user
  object (`data.user.result.timeline`); the operation patterns in `index.ts` take any `User...Timeline`.
