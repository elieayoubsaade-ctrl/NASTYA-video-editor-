// Where things are kept on her computer.
//   ~/Documents/Nastya Editor/       her edit log, style guide and exported frames (she can open, copy or back up)
//   ~/.nastya-editor/bridge.json     the port and secret the Premiere panel uses to connect (private, rewritten
//                                    each time Claude starts)
const os = require("os");
const path = require("path");
const fs = require("fs");

function dataDir() {
  const d = process.env.NASTYA_DATA_DIR && process.env.NASTYA_DATA_DIR.trim() ? process.env.NASTYA_DATA_DIR.trim() : path.join(os.homedir(), "Documents", "Nastya Editor");
  return d.replace(/^~(?=$|[\\/])/, os.homedir());
}

function bridgeDir() {
  return process.env.NASTYA_BRIDGE_DIR || path.join(os.homedir(), ".nastya-editor");
}

function ensure(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

module.exports = {
  dataDir,
  bridgeDir,
  bridgeFile: () => path.join(bridgeDir(), "bridge.json"),
  logsDir: () => ensure(path.join(dataDir(), "edit-log")),
  timelinesDir: () => ensure(path.join(dataDir(), "edit-log", "timelines")),
  framesDir: () => ensure(path.join(dataDir(), "frames")),
  guideFile: () => path.join(ensure(dataDir()), "style-guide.md"),
  guideHistoryDir: () => ensure(path.join(dataDir(), "style-guide-history")),
  ensure,
};
