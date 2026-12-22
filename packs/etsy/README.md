# Etsy pack

Tools for what a seller does in Etsy's own pages: create, copy, edit and read listings; list and answer reviews; list,
read and answer buyer conversations. `pack.json` holds the tools (inputs, steps), `docs.json` the text of
https://duomcp.com/etsy-mcp. The page code is in `packages/extension/src/native/etsy/`.

Rules: one Etsy page load per 30 s in Duo MCP's own tab, daily caps (200 page loads, 40 runs), stop until midnight on a
restricted or "are you a robot" page. Never buys, never deletes a listing. Listings are saved only with `save: "draft"`
or `"publish"`, publish only when asked; review replies and messages are sent only with `post: true` / `send: true`.
