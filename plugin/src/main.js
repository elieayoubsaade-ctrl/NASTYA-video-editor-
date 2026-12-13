// The panel inside Premiere. It connects to the "Nastya Editor" connector that Claude (the desktop app) starts on
// this same computer, runs Claude's actions, and runs the edit recorder.
//
// Nothing here talks to the internet: the connection is to 127.0.0.1 (this computer) only, and it needs the secret
// the connector writes to ~/.nastya-editor/bridge.json, so no other program or website can drive Premiere.

const { entrypoints } = require("uxp");
const fs = require("fs");
const os = require("os");
const commands = require("./commands.js");
const { createRecorder } = require("./recorder.js");
const { version } = require("./version.js");

const SEP = os.platform() === "win32" ? "\\" : "/";
const BRIDGE_FILE = [os.homedir(), ".nastya-editor", "bridge.json"].join(SEP);
const RETRY_MS = 3000;

let ws = null;
let connected = false;
let retry = null;

const $ = (id) => document.getElementById(id);
function ui(state) {
  if (state.connected !== undefined) {
    $("dot").className = state.connected ? "dot on" : "dot";
    $("conn").textContent = state.connected ? "Connected to Claude" : "Waiting for Claude…";
    $("hint").style.display = state.connected ? "none" : "block";
  }
  if (state.enabled !== undefined) $("rec").checked = state.enabled;
  if (state.changes !== undefined) $("count").textContent = String(state.changes);
  if (state.last) $("last").textContent = `Last change saved ${state.last}`;
  if (state.error) $("last").textContent = `Recorder: ${state.error}`;
  if (state.claude) $("claude").textContent = state.claude;
}

function send(msg) {
  if (ws && connected) {
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch {
      /* dropped; the next snapshot carries the full state anyway */
    }
  }
  return false;
}

const recorder = createRecorder({ send, onStatus: ui });

async function readBridge() {
  try {
    const text = await fs.readFile(BRIDGE_FILE, { encoding: "utf-8" });
    const b = JSON.parse(text);
    if (b && b.port && b.token) return b;
  } catch {
    /* Claude is not running yet */
  }
  return null;
}

async function connect() {
  clearTimeout(retry);
  const bridge = await readBridge();
  if (!bridge) {
    retry = setTimeout(connect, RETRY_MS);
    return;
  }
  try {
    ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
  } catch {
    retry = setTimeout(connect, RETRY_MS);
    return;
  }
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: "hello", token: bridge.token, plugin: version, premiere: require("uxp").host.version }));
  };
  ws.onmessage = async (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.type === "welcome") {
      connected = true;
      ui({ connected: true });
      if (msg.recording === false) recorder.setEnabled(false);
      return;
    }
    if (msg.type === "ping") return send({ type: "pong" });
    if (msg.type === "recording") return recorder.setEnabled(msg.enabled);
    if (msg.type === "call") return handleCall(msg);
  };
  ws.onclose = () => {
    connected = false;
    ui({ connected: false });
    retry = setTimeout(connect, RETRY_MS);
  };
  ws.onerror = () => {
    try {
      ws.close();
    } catch {
      /* ignore */
    }
  };
}

let queue = Promise.resolve();
function handleCall(msg) {
  // One Claude action at a time, in order.
  queue = queue.then(async () => {
    const fn = commands[msg.action];
    if (typeof fn !== "function" || msg.action === "READ_ONLY") {
      send({ type: "result", id: msg.id, ok: false, error: `Unknown action ${msg.action}` });
      return;
    }
    ui({ claude: `Claude: ${msg.action.replace(/_/g, " ")}…` });
    try {
      const run = () => fn(msg.args || {});
      const data = commands.READ_ONLY.has(msg.action) ? await run() : await recorder.aroundAgent(run);
      send({ type: "result", id: msg.id, ok: true, data: data === undefined ? null : data });
    } catch (e) {
      send({ type: "result", id: msg.id, ok: false, error: String(e && e.message ? e.message : e) });
    } finally {
      ui({ claude: "" });
    }
  });
}

entrypoints.setup({
  panels: {
    main: {
      show() {},
    },
  },
});

document.addEventListener("DOMContentLoaded", () => {
  $("rec").addEventListener("change", (e) => {
    recorder.setEnabled(e.target.checked);
    send({ type: "recording", enabled: e.target.checked });
  });
  $("ver").textContent = `v${version}`;
});

window.addEventListener("load", () => {
  ui({ connected: false });
  recorder.start();
  connect();
});
