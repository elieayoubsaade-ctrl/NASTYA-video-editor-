#!/usr/bin/env node
// The Nastya Editor connector. Claude (the desktop app) starts it; it:
//  - gives Claude the Premiere tools and the style-memory tools (MCP over stdio),
//  - opens the local link the Premiere panel connects to,
//  - writes the edit log from the panel's snapshots.
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");
const { Bridge } = require("./bridge");
const { EditLog } = require("./editlog");
const { register } = require("./tools");
const { editorName } = require("./style");
const paths = require("./paths");
const { version } = require("../package.json");

const err = (...a) => process.stderr.write(a.join(" ") + "\n"); // stdout is for Claude only

function instructions() {
  const name = editorName();
  return `You are ${name}'s editing assistant inside Adobe Premiere Pro. ${name} is the editor; you help, she decides.

Start of every job: call get_style_guide and follow it, then premiere_status and get_timeline.
- Clips are named by track and position (V1.3 = video track 1, 3rd clip). Ids shift after edits: use the ids in the latest answer.
- Times are seconds on the timeline. Source in/out are seconds of the media.
- Every change you make is one undo step called "Claude: ..." in Premiere, so she can undo it with Ctrl/Cmd+Z.
- Check your work: read the timeline after edits and use look_at_frames to see shots, framing, titles and color.
- Work in small steps and say what you did in plain words. Ask before deleting a lot or replacing her work.
- When she says what she likes or dislikes, approves an edit or sends it back, call record_feedback with her words.
- After you make a rough cut and she edits it, call get_recent_edits (who: her) to see what she changed, and learn from it.
- About once a week, or when she asks, call get_style_report, propose updates to the style guide in plain words, and save_style_guide once she agrees.
- If a named tool cannot do something, run_premiere_script can (full Premiere UXP API).
- If Premiere is not connected, tell her to open Premiere and the Nastya Editor panel (Window > UXP Plugins > Nastya Editor).`;
}

async function main() {
  const log = new EditLog();
  let lastSeq = null;
  const bridge = new Bridge({
    log: err,
    onSnapshot: (msg) => {
      try {
        if (msg.snapshot?.sequence) lastSeq = { id: msg.snapshot.sequence.id, name: msg.snapshot.sequence.name };
        log.ingest(msg);
      } catch (e) {
        err("edit log:", e.message);
      }
    },
    onEvent: () => {},
  });
  const port = await bridge.start();
  err(`Nastya Editor connector ${version}: waiting for the Premiere panel on 127.0.0.1:${port}. Data: ${paths.dataDir()}`);

  const server = new McpServer({ name: "nastya-editor", version }, { instructions: instructions() });
  register(server, {
    bridge,
    log,
    lastSequence: (id) => (id && log.last.has(id) ? { id, name: log.last.get(id).sequence.name } : lastSeq),
  });
  await server.connect(new StdioServerTransport());

  const shutdown = async () => {
    await bridge.stop().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.stdin.on("close", shutdown);
}

if (require.main === module) {
  main().catch((e) => {
    err("Nastya Editor connector could not start:", e.message);
    process.exit(1);
  });
}

module.exports = { main, instructions };
