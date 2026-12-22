# Midjourney pack

Tools for midjourney.com, through the site's own pages in the user's signed-in browser: status, imagine, edit,
upscale, vary, one job, recent jobs, folders, and handing the full-size pictures to an upload link. The page code is in
`packages/extension/src/native/midjourney/`. Which job a click made is read from Midjourney's own answer to that click,
never guessed from a list.

**Midjourney's terms do not allow automated use.** A user who turns this site on keeps that risk to their account.
Duo MCP caps jobs sent at 150 a day, sends one job per call (no --repeat or permutations) and stops until midnight if
Midjourney shows a human check.
