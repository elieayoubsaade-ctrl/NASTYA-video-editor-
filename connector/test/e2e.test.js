// End to end without Premiere: starts the real connector like Claude does (stdio), connects a fake Premiere panel
// to it over the local link, and calls tools as Claude would.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const WebSocket = require("ws");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
const { clip, snap } = require("./helpers");

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(50);
  }
  throw new Error("timed out");
}

function fakePanel(bridgeFile, { token } = {}) {
  const b = JSON.parse(fs.readFileSync(bridgeFile, "utf8"));
  const ws = new WebSocket(`ws://127.0.0.1:${b.port}`);
  let state = snap({ V1: [clip("V1", 0, 4, { item: "a", in: 10, name: "beach.mp4" }), clip("V1", 4, 7, { item: "b", in: 0, name: "smile.mp4" })], A1: [clip("A1", 0, 4, { item: "a", in: 10, name: "beach.mp4" })] });
  const calls = [];
  const panel = { ws, calls, welcomed: false, closedCode: null, get state() { return state; }, set state(s) { state = s; } };
  const send = (m) => ws.send(JSON.stringify(m));
  panel.sendSnapshot = (source, s = state) => send({ type: "snapshot", source, reason: "test", at: new Date().toISOString(), snapshot: s });
  ws.on("open", () => send({ type: "hello", token: token || b.token, plugin: "0.1.0", premiere: "27.0.0" }));
  ws.on("close", (code) => (panel.closedCode = code));
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    if (m.type === "welcome") panel.welcomed = true;
    if (m.type !== "call") return;
    calls.push(m);
    const reply = (data) => send({ type: "result", id: m.id, ok: true, data });
    if (m.action === "status") return reply({ premiere: "27.0.0", project: { name: "Test" } });
    if (m.action === "get_timeline") return reply(state);
    if (m.action === "trim_clip") {
      state = structuredClone(state);
      const c = state.tracks.find((t) => t.id === "V1").clips[0];
      c.end -= m.args.trimTail;
      c.out -= m.args.trimTail;
      const a = state.tracks.find((t) => t.id === "A1").clips[0];
      a.end -= m.args.trimTail;
      a.out -= m.args.trimTail;
      panel.sendSnapshot("agent");
      return reply({ done: "Trimmed V1.1", timeline: state });
    }
    if (m.action === "export_frame") {
      // Premiere adds the extension again ("x.png.png"); the connector must still find it.
      fs.writeFileSync(path.join(m.args.folder, m.args.fileName + ".png"), PNG);
      return reply({ file: path.join(m.args.folder, m.args.fileName), at: m.args.at ?? 0 });
    }
    send({ type: "result", id: m.id, ok: false, error: `fake panel has no ${m.action}` });
  });
  return panel;
}

test("connector + fake Premiere panel, as Claude would use it", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nastya-"));
  const env = { ...process.env, NASTYA_DATA_DIR: path.join(tmp, "data"), NASTYA_BRIDGE_DIR: path.join(tmp, "bridge"), NASTYA_EDITOR_NAME: "Nastya" };
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(__dirname, "..", "src", "index.js")], env, stderr: "pipe" });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  t.after(async () => {
    await client.close();
  });
  const bridgeFile = path.join(env.NASTYA_BRIDGE_DIR, "bridge.json");
  await waitFor(() => fs.existsSync(bridgeFile));

  // Tools are listed and the instructions tell Claude to read the style guide first.
  const { tools } = await client.listTools();
  const names = tools.map((x) => x.name);
  for (const n of ["get_timeline", "trim_clip", "split_clip", "add_effect", "set_effect", "add_transition", "export_video", "look_at_frames", "run_premiere_script", "get_style_guide", "get_style_report", "save_style_guide", "record_feedback", "get_recent_edits"]) assert.ok(names.includes(n), n);
  assert.match(client.getInstructions(), /get_style_guide/);

  // Before Premiere connects, tools say what to do.
  const early = await client.callTool({ name: "premiere_status", arguments: {} });
  assert.equal(early.isError, true);
  assert.match(early.content[0].text, /Nastya Editor panel/);

  // A panel with the wrong secret is refused.
  const bad = fakePanel(bridgeFile, { token: "nope" });
  await waitFor(() => bad.closedCode);
  assert.equal(bad.closedCode, 4001);

  const panel = fakePanel(bridgeFile);
  await waitFor(() => panel.welcomed);
  const st = await client.callTool({ name: "premiere_status", arguments: {} });
  assert.match(st.content[0].text, /27.0.0/);

  // She opens the sequence (first snapshot), then Claude trims, then she trims again: the log tells who did what.
  panel.sendSnapshot("editor");
  await sleep(150);
  const tr = await client.callTool({ name: "trim_clip", arguments: { clipId: "V1.1", trimTail: 1 } });
  assert.ok(!tr.isError, tr.content[0].text);
  assert.match(tr.content[0].text, /Trimmed V1.1/);
  assert.match(tr.content[0].text, /V1: V1\.\d+ 0\.00-3\.00 "beach.mp4"/);
  await sleep(150);
  const s2 = structuredClone(panel.state);
  s2.tracks.find((x) => x.id === "V1").clips[0].end = 2.5;
  s2.tracks.find((x) => x.id === "V1").clips[0].out = 12.5;
  panel.sendSnapshot("editor", s2);
  await sleep(200);

  const recent = await client.callTool({ name: "get_recent_edits", arguments: { minutes: 10 } });
  const text = recent.content[0].text;
  assert.match(text, /Claude ran trim_clip/);
  assert.match(text, /Claude in "Post 4": trimmed "beach.mp4" \(V1\) tail in 1s/);
  assert.match(text, /She in "Post 4": trimmed "beach.mp4" \(V1\) tail in 0.5s/);

  // Claude looks at a frame and gets an image back.
  const look = await client.callTool({ name: "look_at_frames", arguments: { at: [1.5] } });
  assert.ok(!look.isError, JSON.stringify(look.content));
  const img = look.content.find((c) => c.type === "image");
  assert.equal(img.mimeType, "image/png");
  assert.equal(Buffer.from(img.data, "base64").subarray(1, 4).toString(), "PNG");

  // Style memory: starter guide, feedback, report (sees her correction of Claude's trim), save.
  const guide = await client.callTool({ name: "get_style_guide", arguments: {} });
  assert.match(guide.content[0].text, /# How Nastya edits/);
  await client.callTool({ name: "record_feedback", arguments: { kind: "rule", text: "Never use cross dissolves on beauty shots" } });
  const rep = JSON.parse((await client.callTool({ name: "get_style_report", arguments: { days: 7 } })).content[0].text);
  assert.equal(rep.herEdits, 1);
  assert.equal(rep.claudeEdits, 1);
  assert.equal(rep.changesAfterClaude.total, 1);
  assert.deepEqual(rep.changesAfterClaude.byKind, { "clip_trimmed -> clip_trimmed": 1 });
  assert.equal(rep.trimming.medianTailTrimSec, 0.5);
  assert.equal(rep.herWords[0].text, "Never use cross dissolves on beauty shots");
  assert.equal(rep.finishedEdits.count, 1);
  assert.equal(rep.finishedEdits.perEdit[0].size, "1080x1920");
  const saved = await client.callTool({ name: "save_style_guide", arguments: { text: "# How Nastya edits\n\n## Always / never\n- Never cross dissolves on beauty shots.", why: "first rule" } });
  assert.ok(!saved.isError);
  const g2 = await client.callTool({ name: "get_style_guide", arguments: {} });
  assert.match(g2.content[0].text, /Never cross dissolves/);
  assert.equal(fs.readdirSync(path.join(env.NASTYA_DATA_DIR, "style-guide-history")).length, 1);

  // Errors from Premiere come back as tool errors and are logged.
  const fail = await client.callTool({ name: "split_clip", arguments: { clipId: "V1.1", at: 1 } });
  assert.equal(fail.isError, true);
  const logFile = fs.readdirSync(path.join(env.NASTYA_DATA_DIR, "edit-log")).find((f) => f.endsWith(".jsonl"));
  const lines = fs.readFileSync(path.join(env.NASTYA_DATA_DIR, "edit-log", logFile), "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual([...new Set(lines.map((l) => l.type))].sort(), ["change", "claude_action", "feedback", "snapshot"]);
  assert.ok(lines.some((l) => l.type === "claude_action" && l.tool === "split_clip" && l.ok === false));
  panel.ws.close();
});
