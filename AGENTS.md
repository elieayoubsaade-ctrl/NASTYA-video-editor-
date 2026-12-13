# Notes for AI agents working in this repository

Read README.md and docs/HOW-IT-WORKS.md first.

- The owner is Elie (non-technical). Write to Elie in plain, short sentences, lead with the outcome.
- This is a personal tool for one editor (Nastya), separate from FATKID's systems. Do not connect it to FATKID's
  database, apps or clients.
- The panel (`plugin/`) runs inside Premiere: plain CommonJS, no build step, no npm packages. Only `premierepro`,
  `uxp`, `fs`, `os` and `WebSocket` are available. Every timeline change must go through `execute()` in
  `plugin/src/ppro.js` (one named undo step).
- The connector (`connector/`) is CommonJS Node 18+. stdout belongs to MCP: log with stderr only.
- Keep versions equal in package.json, plugin/manifest.json, plugin/src/version.js, connector/package.json,
  connector/manifest.json (the build checks).
- Add a test for every change: `plugin/test` (simulated Premiere) or `connector/test`. Run `npm test`.
- Things only provable on real Premiere are listed in docs/FIRST-LIVE-TEST.md. Update it when one is confirmed.
- Never write secrets anywhere. There are none today; keep it that way.
