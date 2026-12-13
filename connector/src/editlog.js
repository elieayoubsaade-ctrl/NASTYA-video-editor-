// The edit log: one line of JSON per event, one file per day, in "Documents/Nastya Editor/edit-log".
// Nothing leaves the computer. Events:
//   change         what changed on the timeline, and who did it (source: "editor" = her, "agent" = Claude)
//   snapshot       the whole timeline (first time a sequence is seen in a session, every 40 changes, on export)
//   claude_action  an action Claude asked Premiere to do (tool, arguments, ok or error, time taken)
//   feedback       what she said about an edit (liked, disliked, approved, sent back, a rule, a note)
//   export         a finished export
const fs = require("fs");
const path = require("path");
const paths = require("./paths");
const { diffSnapshots, describe } = require("./diff");

const FULL_EVERY = 40;

class EditLog {
  constructor({ now = () => new Date() } = {}) {
    this.now = now;
    this.last = new Map(); // sequence id -> last snapshot
    this.sinceFull = new Map();
    this.session = `${now().toISOString().replace(/[:.]/g, "-")}-${process.pid}`;
  }

  file(d = this.now()) {
    return path.join(paths.logsDir(), `${d.toISOString().slice(0, 10)}.jsonl`);
  }

  append(event) {
    const e = { at: this.now().toISOString(), session: this.session, ...event };
    fs.appendFileSync(this.file(), JSON.stringify(e) + "\n");
    return e;
  }

  // A snapshot from the panel. Returns the change event written, if anything changed.
  ingest({ source = "editor", reason, snapshot }) {
    if (!snapshot || !snapshot.sequence) return null;
    const id = snapshot.sequence.id;
    const prev = this.last.get(id);
    this.last.set(id, snapshot);
    this.saveLatest(snapshot);
    const seq = { id, name: snapshot.sequence.name, project: snapshot.project?.name };
    if (!prev) {
      this.append({ type: "snapshot", source, reason: reason || "first", sequence: seq, snapshot: lighten(snapshot) });
      this.sinceFull.set(id, 0);
      return null;
    }
    const { changes } = diffSnapshots(prev, snapshot);
    if (!changes.length) return null;
    const ev = this.append({ type: "change", source, reason, sequence: seq, playhead: snapshot.playhead, changes, summary: changes.map(describe) });
    const n = (this.sinceFull.get(id) || 0) + 1;
    if (n >= FULL_EVERY) {
      this.append({ type: "snapshot", source, reason: "periodic", sequence: seq, snapshot: lighten(snapshot) });
      this.sinceFull.set(id, 0);
    } else this.sinceFull.set(id, n);
    return ev;
  }

  // Latest full timeline per sequence, used for "what do her finished edits look like".
  saveLatest(snapshot) {
    try {
      const f = path.join(paths.timelinesDir(), `${snapshot.sequence.id.replace(/[^a-zA-Z0-9-]/g, "_")}.json`);
      fs.writeFileSync(f, JSON.stringify({ savedAt: this.now().toISOString(), snapshot: lighten(snapshot) }));
    } catch {
      /* not fatal */
    }
  }

  claudeAction({ tool, args, ok, error, ms }) {
    return this.append({ type: "claude_action", tool, args: trimArgs(args), ok, error, ms });
  }

  feedback(f) {
    return this.append({ type: "feedback", ...f });
  }

  exported({ sequence, file, preset }) {
    const snap = sequence && this.last.get(sequence.id);
    return this.append({ type: "export", sequence, file, preset, snapshot: snap ? lighten(snap) : undefined });
  }

  // Reads events from the last `days` days (newest last).
  static read({ days = 30, types, now = new Date() } = {}) {
    const out = [];
    let files = [];
    try {
      files = fs.readdirSync(paths.logsDir()).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f));
    } catch {
      return out;
    }
    const from = new Date(now.getTime() - days * 86400000).toISOString().slice(0, 10);
    for (const f of files.sort()) {
      if (f.slice(0, 10) < from) continue;
      for (const line of fs.readFileSync(path.join(paths.logsDir(), f), "utf8").split("\n")) {
        if (!line.trim()) continue;
        try {
          const e = JSON.parse(line);
          if (!types || types.includes(e.type)) out.push(e);
        } catch {
          /* a half-written line; skip */
        }
      }
    }
    return out;
  }

  static latestTimelines({ days = 30, now = new Date() } = {}) {
    const out = [];
    const from = now.getTime() - days * 86400000;
    let files = [];
    try {
      files = fs.readdirSync(paths.timelinesDir());
    } catch {
      return out;
    }
    for (const f of files) {
      try {
        const t = JSON.parse(fs.readFileSync(path.join(paths.timelinesDir(), f), "utf8"));
        if (Date.parse(t.savedAt) >= from) out.push(t);
      } catch {
        /* skip */
      }
    }
    return out;
  }
}

// Drop what is not needed in the log (settings of selected clips stay: they show her look).
function lighten(s) {
  const { tookMs, ...rest } = s;
  return rest;
}

function trimArgs(a) {
  if (!a) return a;
  const s = JSON.stringify(a);
  if (s.length <= 4000) return a;
  return { truncated: s.slice(0, 4000) };
}

module.exports = { EditLog };
