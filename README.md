# Nastya Editor: Claude inside Adobe Premiere Pro

Nastya talks to Claude (the desktop app), and Claude edits with her in Premiere Pro: it reads the timeline, cuts,
trims, moves, adds effects, transitions, titles and markers, looks at frames, and exports. A recorder notes every
change she and Claude make, and Claude turns that into a style guide ("How Nastya edits") that it follows, so its
work gets closer to her taste over time.

- **Set it up:** [docs/SETUP.md](docs/SETUP.md) (10 minutes, Mac or Windows)
- **How it works and how it learns:** [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md)
- **First test on real Premiere:** [docs/FIRST-LIVE-TEST.md](docs/FIRST-LIVE-TEST.md)
- **Later, for a team:** [docs/FOR-THE-TEAM.md](docs/FOR-THE-TEAM.md)

## What is in here

```
plugin/      The panel inside Premiere (Adobe UXP plugin, plain JavaScript)
  src/commands.js   every action Claude can do in Premiere (one undo step each)
  src/snapshot.js   reads a sequence into plain data
  src/recorder.js   notices timeline changes and sends snapshots
  src/main.js       the panel and its local link to the connector
  test/             tests against a simulated Premiere (fake-premiere.js)
connector/   The Claude side (MCP server, Node.js), installed into Claude as a .mcpb file
  src/tools.js      the ~40 tools Claude sees
  src/bridge.js     the local link (127.0.0.1 + a secret) to the panel
  src/diff.js       turns two timeline states into editor words (trim, cut, ripple...)
  src/editlog.js    the edit log on disk
  src/style.js      style report and style guide
  test/             unit tests and an end-to-end test with a fake panel
scripts/build.js  builds dist/Nastya-Editor-Premiere-Panel.ccx and dist/Nastya-Editor-for-Claude.mcpb
```

## For developers

```
npm install && (cd connector && npm install)
npm test          # 24 tests: panel against a simulated Premiere, connector end to end
npm run build     # makes the two install files in dist/
```

Requires Premiere Pro 25.6+ (UXP API) and Node 18+ to build. No accounts, keys or cloud services.
Adobe API reference: https://developer.adobe.com/premiere-pro/uxp/ . Design inspired by mikechambers/adb-mcp (MIT).
