# Google Search Console pack

The reports Google's Search Console API does not have: **Links**, **Page indexing** with every reason's pages, and
**Validate fix**. Read through the requests Search Console's own pages make (`batchexecute`), from the user's
signed-in tab. Code: `packages/extension/src/native/gsc` (request codes and answer shapes in `parse.ts`). Ported
2026-12-22 from Builders HQ's GSC Capture extension, which mapped the codes on 2026-12-16/17 by pressing the real page
once and reading its request.

- **Off until turned on** (`optIn`): it works in the user's Google account, and Google's terms do not allow automated
  access in general. The tools page says so.
- **Pace:** one request at a time, 0.7 to 1 s apart; a call makes at most about 30. An HTTP error (a 429, a signed-out
  page) stops the call. No report page is loaded and nothing is clicked; the tab opens Search Console once.
- **Bounded calls:** a whole site's link drilldowns can be hundreds of requests, so `gsc_link_details` takes 30 tables
  a call and `gsc_indexing_pages` 10 reasons; the caller sends the next batch.
- **One write:** `gsc_validate_fix`, a check unless `start: true`; it refuses while a validation is running.
- **If Google changes a code or a shape**, a table comes back empty or refused and the answer's `errors` says which;
  the code then needs mapping again from the page's own requests (DevTools, Network, `batchexecute`).
- The public API covers search performance, URL Inspection and sitemaps; those are not repeated here.
