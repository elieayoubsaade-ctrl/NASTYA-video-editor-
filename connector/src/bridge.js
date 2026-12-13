// The local link between this connector and the panel inside Premiere.
// The connector listens on 127.0.0.1 (this computer only) and writes {port, token} to ~/.nastya-editor/bridge.json.
// The panel reads that file and must send the token first; anything else is closed. Only one panel at a time.
const crypto = require("crypto");
const fs = require("fs");
const { WebSocketServer } = require("ws");
const paths = require("./paths");

const PORTS = [47653, 47654, 47655, 47656, 47657]; // the panel's manifest allows exactly these

class Bridge {
  constructor({ onSnapshot, onEvent, log = () => {} } = {}) {
    this.onSnapshot = onSnapshot || (() => {});
    this.onEvent = onEvent || (() => {});
    this.log = log;
    this.token = crypto.randomBytes(24).toString("hex");
    this.socket = null;
    this.info = null;
    this.pending = new Map();
    this.nextId = 1;
    this.recording = true;
  }

  async start(ports = PORTS) {
    for (const port of ports) {
      try {
        this.wss = await listen(port);
        this.port = port;
        break;
      } catch (e) {
        if (e.code !== "EADDRINUSE") throw e;
      }
    }
    if (!this.wss) throw new Error(`Ports ${ports.join(", ")} are all busy. Quit other copies of Claude and try again.`);
    this.wss.on("connection", (ws, req) => this.accept(ws, req));
    paths.ensure(paths.bridgeDir());
    fs.writeFileSync(paths.bridgeFile(), JSON.stringify({ port: this.port, token: this.token, pid: process.pid, at: new Date().toISOString() }), { mode: 0o600 });
    this.ping = setInterval(() => this.socket && this.send({ type: "ping" }), 20000);
    this.ping.unref?.();
    return this.port;
  }

  accept(ws, req) {
    // Browsers always send an Origin header; Premiere's panel does not send a web origin. Refuse web pages.
    const origin = req.headers.origin;
    if (origin && /^https?:\/\//i.test(origin)) return ws.close(4003, "web pages may not connect");
    let ok = false;
    const timer = setTimeout(() => !ok && ws.close(4001, "no hello"), 5000);
    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (!ok) {
        if (msg.type !== "hello" || typeof msg.token !== "string" || !safeEqual(msg.token, this.token)) return ws.close(4001, "bad token");
        ok = true;
        clearTimeout(timer);
        if (this.socket && this.socket !== ws) this.socket.close(4000, "replaced by a newer panel");
        this.socket = ws;
        this.info = { plugin: msg.plugin, premiere: msg.premiere, since: new Date().toISOString() };
        ws.send(JSON.stringify({ type: "welcome", recording: this.recording }));
        this.log(`Premiere panel connected (Premiere ${msg.premiere}, panel ${msg.plugin})`);
        return;
      }
      this.handle(msg);
    });
    ws.on("close", () => {
      clearTimeout(timer);
      if (this.socket === ws) {
        this.socket = null;
        this.info = null;
        for (const [, p] of this.pending) p.reject(new Error("Premiere closed the connection (was Premiere closed or the panel reloaded?)."));
        this.pending.clear();
      }
    });
  }

  handle(msg) {
    if (msg.type === "result") {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.data);
      else p.reject(new Error(msg.error || "Premiere reported an error."));
    } else if (msg.type === "snapshot") this.onSnapshot(msg);
    else if (msg.type === "recording") {
      this.recording = !!msg.enabled;
      this.onEvent({ type: "recording", enabled: this.recording });
    } else if (msg.type !== "pong") this.onEvent(msg);
  }

  get connected() {
    return !!this.socket;
  }

  send(msg) {
    if (!this.socket) return false;
    this.socket.send(JSON.stringify(msg));
    return true;
  }

  call(action, args = {}, timeoutMs = 120000) {
    if (!this.socket) {
      return Promise.reject(
        new Error(
          "Premiere is not connected. Ask the editor to open Premiere Pro and the Nastya Editor panel (Window > UXP Plugins > Nastya Editor). The panel connects by itself within a few seconds."
        )
      );
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Premiere did not answer "${action}" within ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ type: "call", id, action, args });
    });
  }

  setRecording(enabled) {
    this.recording = !!enabled;
    this.send({ type: "recording", enabled: this.recording });
  }

  async stop() {
    clearInterval(this.ping);
    try {
      const cur = JSON.parse(fs.readFileSync(paths.bridgeFile(), "utf8"));
      if (cur.token === this.token) fs.unlinkSync(paths.bridgeFile());
    } catch {
      /* ignore */
    }
    if (this.socket) this.socket.close();
    await new Promise((r) => (this.wss ? this.wss.close(() => r()) : r()));
  }
}

function listen(port) {
  return new Promise((resolve, reject) => {
    const wss = new WebSocketServer({ host: "127.0.0.1", port, maxPayload: 32 * 1024 * 1024 });
    wss.once("listening", () => resolve(wss));
    wss.once("error", reject);
  });
}

function safeEqual(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = { Bridge, PORTS };
