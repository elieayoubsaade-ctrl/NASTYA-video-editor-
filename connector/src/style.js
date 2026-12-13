// Style learning. Two parts:
//  1. styleReport(): numbers and examples from the edit log (how long her shots are, how she trims, which
//     transitions and effects she uses, what she changes after Claude's rough cuts, what she said).
//  2. The style guide: a short Markdown file in plain words ("how she edits") that Claude writes from the report
//     with her, and reads before every edit. Old versions are kept in style-guide-history.
const fs = require("fs");
const path = require("path");
const paths = require("./paths");
const { EditLog } = require("./editlog");
const { key } = require("./diff");

const median = (xs) => {
  const a = xs.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return Math.round((a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2) * 1000) / 1000;
};
const count = (xs) => {
  const m = {};
  for (const x of xs) if (x !== undefined && x !== null) m[x] = (m[x] || 0) + 1;
  return Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]));
};
const top = (obj, n = 10) => Object.fromEntries(Object.entries(obj).slice(0, n));

// What one finished timeline looks like.
function timelineStats(snap) {
  const tracks = snap.tracks || [];
  const video = tracks.filter((t) => t.id[0] === "V");
  const audio = tracks.filter((t) => t.id[0] === "A");
  const main = video.reduce((best, t) => ((t.clips || []).length > ((best && best.clips) || []).length ? t : best), null);
  const shots = main ? main.clips.filter((c) => !c.disabled).map((c) => c.end - c.start) : [];
  const dur = snap.sequence?.duration || (main && main.clips.length ? Math.max(...main.clips.map((c) => c.end)) : 0);
  // J and L cuts: the audio of a clip starts before / ends after its picture.
  let jCuts = 0;
  let lCuts = 0;
  for (const v of video.flatMap((t) => t.clips || [])) {
    const a = audio.flatMap((t) => t.clips || []).find((x) => key(x) === key(v) && Math.min(x.end, v.end) - Math.max(x.start, v.start) > 0.2);
    if (!a) continue;
    if (v.start - a.start > 0.04) jCuts++;
    if (a.end - v.end > 0.04) lCuts++;
  }
  const transitions = video.flatMap((t) => t.transitions || []);
  return {
    name: snap.sequence?.name,
    project: snap.project?.name,
    size: snap.sequence?.width ? `${snap.sequence.width}x${snap.sequence.height}` : undefined,
    fps: snap.sequence?.fps,
    lengthSec: Math.round(dur * 100) / 100,
    shots: shots.length,
    medianShotSec: median(shots),
    shortestShotSec: shots.length ? Math.round(Math.min(...shots) * 100) / 100 : null,
    longestShotSec: shots.length ? Math.round(Math.max(...shots) * 100) / 100 : null,
    cutsPerMinute: dur > 0 ? Math.round((Math.max(shots.length - 1, 0) / dur) * 600) / 10 : null,
    videoTracksUsed: video.filter((t) => (t.clips || []).length).length,
    audioTracksUsed: audio.filter((t) => (t.clips || []).length).length,
    jCuts,
    lCuts,
    transitions: count(transitions.map((t) => t.name || "transition")),
    medianTransitionSec: median(transitions.map((t) => t.end - t.start)),
    effects: count(video.flatMap((t) => (t.clips || []).flatMap((c) => c.effects || []))),
    adjustmentLayers: video.flatMap((t) => t.clips || []).filter((c) => c.adjustment).length,
    speedChanges: video.flatMap((t) => t.clips || []).filter((c) => c.speed && c.speed !== 1).map((c) => c.speed),
    markers: (snap.markers || []).length,
  };
}

function styleReport({ days = 30, now = new Date() } = {}) {
  const events = EditLog.read({ days, now });
  const changes = events.filter((e) => e.type === "change");
  const mine = changes.filter((e) => e.source !== "agent");
  const claude = changes.filter((e) => e.source === "agent");
  const flat = (list) => list.flatMap((e) => (e.changes || []).map((c) => ({ ...c, _at: e.at, _session: e.session, _seq: e.sequence?.name })));
  const myChanges = flat(mine);

  // Her trims: how much she takes off, head vs tail.
  const trims = myChanges.filter((c) => c.type === "clip_trimmed");
  const heads = trims.filter((c) => c.head).map((c) => c.head);
  const tails = trims.filter((c) => c.tail).map((c) => c.tail);

  // Settings she sets by hand: the value she lands on most for each effect setting.
  const settings = {};
  for (const c of myChanges.filter((x) => x.type === "setting_changed")) {
    const k = `${c.effect} > ${c.setting}`;
    (settings[k] = settings[k] || []).push(c.to);
  }
  const usualSettings = Object.fromEntries(
    Object.entries(settings)
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, 25)
      .map(([k, vals]) => [k, { times: vals.length, usual: vals.every((v) => typeof v === "number") ? median(vals) : Object.keys(count(vals.map((v) => JSON.stringify(v))))[0] }])
  );

  // What she changes after Claude: follow the clips Claude placed or cut, and see what she did to them next.
  const corrections = [];
  const claudeKeys = new Map(); // clip signature -> what Claude did
  const sig = (c) => c && `${c.track}|${c.item || c.name}|${Math.round((c.in || 0) * 10)}|${Math.round((c.out || 0) * 10)}`;
  const ordered = changes.slice().sort((a, b) => (a.at < b.at ? -1 : 1));
  for (const e of ordered) {
    for (const c of e.changes || []) {
      if (e.source === "agent") {
        for (const clip of [c.clip, ...(c.pieces || [])]) if (clip) claudeKeys.set(sig(clip), c.type);
        continue;
      }
      const before = c.before || (c.type === "clip_removed" || c.type === "clip_split" ? c.clip : null) || c.clip;
      const k = sig(before);
      if (k && claudeKeys.has(k)) {
        corrections.push({ at: e.at, sequence: e.sequence?.name, claudeDid: claudeKeys.get(k), sheDid: c.type, detail: e.summary ? e.summary[(e.changes || []).indexOf(c)] : undefined });
        claudeKeys.delete(k);
        if (c.clip && c.type !== "clip_removed") claudeKeys.set(sig(c.clip), "her fix");
      }
    }
  }

  const timelines = EditLog.latestTimelines({ days, now }).map((t) => timelineStats(t.snapshot));
  const finished = events.filter((e) => e.type === "export" && e.snapshot).map((e) => ({ ...timelineStats(e.snapshot), exportedAt: e.at, file: e.file }));
  const basis = finished.length ? finished : timelines;
  const actions = events.filter((e) => e.type === "claude_action");

  return {
    period: { days, from: new Date(now.getTime() - days * 86400000).toISOString().slice(0, 10), to: now.toISOString().slice(0, 10) },
    sessions: new Set(events.map((e) => e.session)).size,
    herEdits: myChanges.length,
    claudeEdits: flat(claude).length,
    claudeActions: { total: actions.length, failed: actions.filter((a) => !a.ok).length, byTool: count(actions.map((a) => a.tool)) },
    herEditMix: count(myChanges.map((c) => c.type)),
    trimming: {
      trims: trims.length,
      medianHeadTrimSec: median(heads),
      medianTailTrimSec: median(tails),
      shortensMoreThanExtends: trims.length ? Math.round((trims.filter((c) => (c.lengthChange || 0) < 0).length / trims.length) * 100) + "%" : null,
    },
    finishedEdits: {
      basedOn: finished.length ? "exports" : "latest timelines",
      count: basis.length,
      medianShotSec: median(basis.map((t) => t.medianShotSec)),
      medianCutsPerMinute: median(basis.map((t) => t.cutsPerMinute)),
      medianLengthSec: median(basis.map((t) => t.lengthSec)),
      sizes: count(basis.map((t) => t.size)),
      jCutsPerEdit: median(basis.map((t) => t.jCuts)),
      lCutsPerEdit: median(basis.map((t) => t.lCuts)),
      transitions: top(sumCounts(basis.map((t) => t.transitions))),
      medianTransitionSec: median(basis.map((t) => t.medianTransitionSec)),
      effects: top(sumCounts(basis.map((t) => t.effects)), 15),
      perEdit: basis.slice(-12),
    },
    usualSettings,
    changesAfterClaude: { total: corrections.length, byKind: count(corrections.map((c) => `${c.claudeDid} -> ${c.sheDid}`)), recent: corrections.slice(-15) },
    herWords: events
      .filter((e) => e.type === "feedback")
      .slice(-40)
      .map((e) => ({ at: e.at, kind: e.kind, text: e.text, sequence: e.sequence, atSec: e.atSec })),
    guide: guideInfo(),
  };
}

function sumCounts(list) {
  const m = {};
  for (const o of list) for (const [k, v] of Object.entries(o || {})) m[k] = (m[k] || 0) + v;
  return Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]));
}

const editorName = () => (process.env.NASTYA_EDITOR_NAME || "Nastya").trim() || "the editor";
const starter = () => `# How ${editorName()} edits

_This guide is new. It fills in as Claude learns from ${editorName()}'s edits and feedback. Claude reads it before every edit._

## Pace and rhythm
- (not learned yet)

## Cuts
- (not learned yet)

## Transitions
- (not learned yet)

## Look (color, effects, titles)
- (not learned yet)

## Sound
- (not learned yet)

## Always / never
- (she has not set any rules yet)

## What she usually changes after Claude
- (nothing yet)
`;

function guideInfo() {
  const f = paths.guideFile();
  try {
    const st = fs.statSync(f);
    return { file: f, updatedAt: st.mtime.toISOString(), ageDays: Math.floor((Date.now() - st.mtimeMs) / 86400000) };
  } catch {
    return { file: f, updatedAt: null };
  }
}

function readGuide() {
  const f = paths.guideFile();
  if (!fs.existsSync(f)) fs.writeFileSync(f, starter());
  return { ...guideInfo(), text: fs.readFileSync(f, "utf8") };
}

function saveGuide(text, why) {
  const f = paths.guideFile();
  if (fs.existsSync(f)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    fs.copyFileSync(f, path.join(paths.guideHistoryDir(), `style-guide-${stamp}.md`));
  }
  fs.writeFileSync(f, String(text).trim() + "\n");
  return { ...guideInfo(), saved: true, why };
}

module.exports = { styleReport, timelineStats, readGuide, saveGuide, starter, editorName };
