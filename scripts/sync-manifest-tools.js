// Keeps the tool list in connector/manifest.json (shown in Claude's install screen) in step with the code.
const fs = require("fs");
const path = require("path");
const file = path.join(__dirname, "..", "connector", "manifest.json");
const m = JSON.parse(fs.readFileSync(file, "utf8"));
const { PREMIERE_TOOLS } = require("../connector/src/tools.js");
const first = (s) => s.split(/(?<=\.)\s/)[0];
const local = {
  look_at_frames: "See still frames of the edit as images.",
  get_style_guide: "Read the style guide (how she edits).",
  get_style_report: "Numbers and examples from her edit log.",
  save_style_guide: "Save a new version of the style guide.",
  record_feedback: "Write down what she says about an edit.",
  get_recent_edits: "Recent edits on the timeline, hers and Claude's.",
  recorder: "Pause or resume learning from her edits.",
};
m.tools = [...Object.entries(PREMIERE_TOOLS).map(([name, d]) => ({ name, description: first(d.description) })), ...Object.entries(local).map(([name, description]) => ({ name, description }))];
fs.writeFileSync(file, JSON.stringify(m, null, 2) + "\n");
console.log(`${m.tools.length} tools in the manifest`);
