// Builds the two install files into dist/:
//   Nastya-Editor-Premiere-Panel.ccx   double-click: Creative Cloud installs the panel into Premiere Pro
//   Nastya-Editor-for-Claude.mcpb      double-click (or drag into Claude): installs the connector in Claude
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const AdmZip = require("adm-zip");

const root = path.join(__dirname, "..");
const dist = path.join(root, "dist");
fs.mkdirSync(dist, { recursive: true });

// Versions must match everywhere.
const v = require("../package.json").version;
const checks = {
  "plugin/manifest.json": JSON.parse(fs.readFileSync(path.join(root, "plugin/manifest.json"))).version,
  "plugin/src/version.js": require("../plugin/src/version.js").version,
  "connector/package.json": require("../connector/package.json").version,
  "connector/manifest.json": JSON.parse(fs.readFileSync(path.join(root, "connector/manifest.json"))).version,
};
for (const [f, fv] of Object.entries(checks)) if (fv !== v) throw new Error(`${f} says ${fv}, package.json says ${v}`);

// 1. Premiere panel (.ccx is a zip of the plugin folder, manifest at the top).
const ccx = new AdmZip();
const addDir = (dir, rel = "") => {
  for (const name of fs.readdirSync(dir)) {
    if (name === "test" || name.startsWith(".")) continue;
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) addDir(full, path.posix.join(rel, name));
    else ccx.addFile(path.posix.join(rel, name), fs.readFileSync(full));
  }
};
addDir(path.join(root, "plugin"));
const ccxFile = path.join(dist, "Nastya-Editor-Premiere-Panel.ccx");
ccx.writeZip(ccxFile);

// 2. Claude connector (.mcpb) with only the runtime packages inside.
const conn = path.join(root, "connector");
execFileSync("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], { cwd: conn, stdio: "inherit", shell: process.platform === "win32" });
execFileSync(process.execPath, ["scripts/sync-manifest-tools.js"], { cwd: root, stdio: "inherit" });
const cli = path.join(root, "node_modules", "@anthropic-ai", "mcpb", "dist", "cli", "cli.js");
const mcpbFile = path.join(dist, "Nastya-Editor-for-Claude.mcpb");
execFileSync(process.execPath, [cli, "pack", conn, mcpbFile], { stdio: "inherit" });

for (const f of [ccxFile, mcpbFile]) console.log(`${path.relative(root, f)}  ${(fs.statSync(f).size / 1024).toFixed(0)} KB`);
