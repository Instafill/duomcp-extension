# Google Search Console pack

The reports Google's Search Console API does not have: **Links**, **Page indexing** with every reason's pages, and
**Validate fix** and **Request indexing**. Read through the requests Search Console's own pages make (`batchexecute`), from the user's
signed-in tab. Code: `packages/extension/src/native/gsc` (request codes and answer shapes in `parse.ts`). Ported
2026-12-22 from Builders HQ's GSC Capture extension, which mapped the codes on 2026-12-16/17 by pressing the real page
once and reading its request.

- **Off until turned on** (`optIn`): it works in the user's Google account, and Google's terms do not allow automated
  access in general. The tools page says so.
- **Pace:** one request at a time, 0.7 to 1 s apart; a call makes at most about 30. An HTTP error (a 429, a signed-out
  page) stops the call. No report page is loaded and nothing is clicked (except Request indexing, below); the tab opens
  Search Console once.
- **Bounded calls:** a whole site's link drilldowns can be hundreds of requests, so `gsc_link_details` takes 30 tables
  a call and `gsc_indexing_pages` 10 reasons; the caller sends the next batch.
- **One write:** `gsc_validate_fix`, a check unless `start: true`; it refuses while a validation is running.
- **Request indexing is pressed on the page, not sent as a request:** the button's last request (`Fj3Owf`) carries a
  reCAPTCHA token (seen 2026-12-24), which no code here makes, reads or replays. `gsc_request_indexing` types the URL
  into the page's "Inspect any URL" box and clicks the real button (owner's decision, 2026-12-24), so Google's own page
  runs the live test and the reCAPTCHA check. A visible challenge stops the call for a person; Google's daily quota
  (about 10 a property) and a rejected live test are reported, never retried. Without `start: true` it only inspects.
  The inspect link cannot be built from the URL (Search Console puts an id of its own in it). Dialog words mapped on the
  real page 2026-12-24: "Testing if live URL can be indexed", "Indexing requested", "Indexing request rejected".
- **If Google changes a code or a shape**, a table comes back empty or refused and the answer's `errors` says which;
  the code then needs mapping again from the page's own requests (DevTools, Network, `batchexecute`).
- **Performance and Sitemaps** (`gsc_performance`, `gsc_sitemaps`, 2026-12-27) were mapped by the recorder (docs/recorder.md):
  a person's tour of Search Console was recorded (`recorded/2026-12-27-tour.trace.json`, values tokenized),
  `scripts/trace-actions.mjs` grouped its requests by action and found where each value came from, and each request was
  replayed on two properties. Performance: `nDAfwb` report 32 (dimension 1 date, 2 query, 3 page, 4 country, 6 search
  type, 7 device: 1 desktop, 2 mobile, 3 tablet, matched to the Devices tab) and `OLiH4d` card 27; Sitemaps: `vyvePb`
  lists, `CyYwI` submits (a plain request, no bot-check token, so it is sent, not clicked). The public API has the same
  reports, but the owner wants the page's numbers, not the API's (CLAUDE.md rule 1).
- URL Inspection alone is `gsc_request_indexing` without `start`.
