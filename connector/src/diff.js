// Compares two snapshots of the same sequence and says what changed, in an editor's words:
// clip added / removed / moved / trimmed / slipped / split, ripple (later clips pulled together), effect added /
// removed / settings changed, transition added / removed, marker added / removed / changed, track muted / renamed.
//
// Premiere gives no ids for clips on the timeline, so clips are matched by what they are: the same media (project
// item) and the same part of it (source in/out), then by overlap. Linked audio that just follows its video clip is
// folded into the video change ("withAudio": true) so the log reads like the edit she made.

const EPS = 0.02; // seconds; about half a frame at 25 fps

const near = (a, b, eps = EPS) => Math.abs((a ?? 0) - (b ?? 0)) <= eps;
const r3 = (n) => Math.round(n * 1000) / 1000;

function flatten(snap) {
  const out = [];
  for (const t of snap.tracks || []) for (const c of t.clips || []) out.push({ ...c, track: t.id, kind: t.id[0] });
  return out;
}

const key = (c) => c.item || c.media || c.itemName || c.name;
const brief = (c) => ({ id: c.id, name: c.name, track: c.track, start: c.start, end: c.end, in: c.in, out: c.out, item: c.item || undefined });

function matchClips(prev, next) {
  const P = flatten(prev);
  const N = flatten(next);
  const usedP = new Set();
  const usedN = new Set();
  const pairs = [];
  const pair = (i, j, kind) => {
    usedP.add(i);
    usedN.add(j);
    pairs.push({ p: P[i], n: N[j], kind });
  };
  // 1. unchanged position and content
  P.forEach((p, i) => {
    const j = N.findIndex((n, j2) => !usedN.has(j2) && n.track === p.track && key(n) === key(p) && near(n.start, p.start) && near(n.end, p.end) && near(n.in, p.in) && near(n.out, p.out));
    if (j >= 0) pair(i, j, "same");
  });
  // 2. moved (same media and range, different place or track); nearest first
  P.forEach((p, i) => {
    if (usedP.has(i)) return;
    let best = -1;
    let bestD = Infinity;
    N.forEach((n, j) => {
      if (usedN.has(j) || n.kind !== p.kind || key(n) !== key(p) || !near(n.in, p.in) || !near(n.out, p.out)) return;
      const d = Math.abs(n.start - p.start) + (n.track === p.track ? 0 : 1000);
      if (d < bestD) {
        bestD = d;
        best = j;
      }
    });
    if (best >= 0) pair(i, best, "moved");
  });
  // 3. split: one clip became 2+ contiguous pieces of the same media
  const splits = [];
  P.forEach((p, i) => {
    if (usedP.has(i)) return;
    const pieces = N.map((n, j) => ({ n, j }))
      .filter(({ n, j }) => !usedN.has(j) && n.track === p.track && key(n) === key(p) && n.start >= p.start - EPS && n.end <= p.end + EPS && near(n.in - p.in, n.start - p.start, 0.05))
      .sort((a, b) => a.n.start - b.n.start);
    if (pieces.length < 2) return;
    let ok = near(pieces[0].n.start, p.start) && near(pieces[pieces.length - 1].n.end, p.end);
    for (let k = 1; ok && k < pieces.length; k++) ok = near(pieces[k].n.start, pieces[k - 1].n.end);
    if (!ok) return;
    usedP.add(i);
    pieces.forEach(({ j }) => usedN.add(j));
    splits.push({ p, pieces: pieces.map((x) => x.n) });
  });
  // 4. trimmed / slipped: same media on the same track, overlapping in time or source
  P.forEach((p, i) => {
    if (usedP.has(i)) return;
    let best = -1;
    let bestOverlap = 0;
    N.forEach((n, j) => {
      if (usedN.has(j) || n.track !== p.track || key(n) !== key(p)) return;
      const tOverlap = Math.min(p.end, n.end) - Math.max(p.start, n.start);
      const sOverlap = Math.min(p.out, n.out) - Math.max(p.in, n.in);
      const o = Math.max(tOverlap, sOverlap);
      if (o > bestOverlap) {
        bestOverlap = o;
        best = j;
      }
    });
    if (best >= 0) pair(i, best, "reshaped");
  });
  return {
    pairs,
    splits,
    added: N.filter((_, j) => !usedN.has(j)),
    removed: P.filter((_, i) => !usedP.has(i)),
  };
}

function contentChanges(p, n) {
  const out = [];
  const pe = p.effects || [];
  const ne = n.effects || [];
  const added = ne.filter((e) => !pe.includes(e));
  const removed = pe.filter((e) => !ne.includes(e));
  for (const e of added) out.push({ type: "effect_added", effect: e });
  for (const e of removed) out.push({ type: "effect_removed", effect: e });
  if (!!p.disabled !== !!n.disabled) out.push({ type: n.disabled ? "clip_disabled" : "clip_enabled" });
  if ((p.speed || 1) !== (n.speed || 1)) out.push({ type: "speed_changed", from: p.speed || 1, to: n.speed || 1 });
  if (p.name !== n.name && key(p) === key(n) && p.itemName === n.itemName && n.name !== n.itemName) out.push({ type: "clip_renamed", from: p.name, to: n.name });
  // Settings are only read for selected clips, so compare only what both snapshots have.
  if (p.settings && n.settings) {
    for (const [fx, params] of Object.entries(n.settings)) {
      const before = p.settings[fx];
      if (!before) continue;
      for (const [name, val] of Object.entries(params)) {
        if (!(name in before)) continue;
        if (JSON.stringify(before[name]) !== JSON.stringify(val)) out.push({ type: "setting_changed", effect: fx, setting: name, from: before[name], to: val });
      }
    }
  }
  return out;
}

function diffSnapshots(prev, next) {
  if (!prev || !next || prev.sequence?.id !== next.sequence?.id) return { changes: [], first: true };
  const { pairs, splits, added, removed } = matchClips(prev, next);
  let changes = [];

  for (const { p, n, kind } of pairs) {
    const where = { clip: brief(n) };
    if (kind === "moved") {
      const c = { type: "clip_moved", ...where, by: r3(n.start - p.start) };
      if (n.track !== p.track) c.fromTrack = p.track;
      changes.push(c);
    } else if (kind === "reshaped") {
      const dStart = r3(n.start - p.start);
      const dEnd = r3(n.end - p.end);
      const dIn = r3(n.in - p.in);
      const dOut = r3(n.out - p.out);
      if (near(dStart, 0) && near(dEnd, 0)) changes.push({ type: "clip_slipped", ...where, by: dIn });
      else {
        const c = { type: "clip_trimmed", ...where, before: brief(p), lengthChange: r3(n.end - n.start - (p.end - p.start)) };
        if (!near(dIn, 0)) c.head = dIn; // + = head trimmed in (shorter), - = extended
        if (!near(dOut, 0)) c.tail = -dOut; // + = tail trimmed in (shorter)
        if (!near(dStart, dIn) && !near(dIn, 0)) c.alsoMovedBy = r3(dStart - dIn);
        else if (near(dIn, 0) && !near(dStart, 0)) c.alsoMovedBy = dStart;
        changes.push(c);
      }
    }
    for (const cc of contentChanges(p, n)) changes.push({ ...cc, ...where });
  }
  for (const { p, pieces } of splits) {
    changes.push({ type: "clip_split", clip: brief(p), at: pieces.slice(1).map((x) => x.start), pieces: pieces.map(brief) });
    for (const piece of pieces) for (const cc of contentChanges(p, piece)) changes.push({ ...cc, clip: brief(piece) });
  }
  for (const n of added) changes.push({ type: "clip_added", clip: brief(n), effects: n.effects?.length ? n.effects : undefined });
  for (const p of removed) changes.push({ type: "clip_removed", clip: brief(p) });

  changes = foldRipples(changes);
  changes = foldLinkedAudio(changes);
  changes.push(...diffTransitions(prev, next), ...diffMarkers(prev, next), ...diffTracks(prev, next));
  if (!near(prev.sequence?.duration, next.sequence?.duration, 0.001) && changes.length) {
    changes.push({ type: "sequence_length", from: prev.sequence?.duration, to: next.sequence?.duration });
  }
  return { changes };
}

// Many clips on a track moved by the same amount after something earlier was removed or shortened: that is one
// ripple edit, not many moves.
function foldRipples(changes) {
  const moves = changes.filter((c) => c.type === "clip_moved" && !c.fromTrack);
  const groups = new Map();
  for (const m of moves) {
    const k = `${m.clip.track}|${m.by}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(m);
  }
  const drop = new Set();
  const out = [];
  for (const [k, list] of groups) {
    if (list.length < 2) continue;
    const [track, by] = k.split("|");
    list.forEach((m) => drop.add(m));
    out.push({ type: "ripple", track, by: Number(by), clips: list.length, from: Math.min(...list.map((m) => m.clip.start - m.by)) });
  }
  return changes.filter((c) => !drop.has(c)).concat(out);
}

function sameEdit(v, a) {
  if (v.type !== a.type) return false;
  const vc = v.clip;
  const ac = a.clip;
  if (!vc || !ac || (vc.item && ac.item && vc.item !== ac.item)) return false;
  if (v.type === "ripple") return near(v.by, a.by);
  return near(vc.start, ac.start) && near(vc.end, ac.end);
}

function foldLinkedAudio(changes) {
  const video = changes.filter((c) => (c.clip?.track || c.track || "")[0] === "V");
  const out = [];
  const used = new Set();
  for (const c of changes) {
    const t = (c.clip?.track || c.track || "")[0];
    if (t === "A") {
      const v = video.find((x) => !used.has(x) && (sameEdit(x, c) || (x.type === "ripple" && c.type === "ripple" && near(x.by, c.by))));
      if (v) {
        used.add(v);
        v.withAudio = true;
        continue;
      }
    }
    out.push(c);
  }
  return out;
}

function diffTransitions(prev, next) {
  const out = [];
  const list = (s) => (s.tracks || []).flatMap((t) => (t.transitions || []).map((x) => ({ ...x, track: t.id })));
  const P = list(prev);
  const N = list(next);
  const same = (a, b) => a.track === b.track && near(a.start, b.start) && near(a.end, b.end) && a.name === b.name;
  for (const n of N) if (!P.some((p) => same(p, n))) out.push({ type: "transition_added", track: n.track, name: n.name, start: n.start, duration: r3(n.end - n.start) });
  for (const p of P) if (!N.some((n) => same(p, n))) out.push({ type: "transition_removed", track: p.track, name: p.name, start: p.start });
  return out;
}

function diffMarkers(prev, next) {
  const out = [];
  const P = prev.markers || [];
  const N = next.markers || [];
  for (const n of N) {
    const p = P.find((m) => near(m.start, n.start) && m.name === n.name);
    if (!p) out.push({ type: "marker_added", at: n.start, name: n.name, comments: n.comments || undefined });
    else if ((p.comments || "") !== (n.comments || "")) out.push({ type: "marker_changed", at: n.start, name: n.name, comments: n.comments });
  }
  for (const p of P) if (!N.some((m) => near(m.start, p.start) && m.name === p.name)) out.push({ type: "marker_removed", at: p.start, name: p.name });
  return out;
}

function diffTracks(prev, next) {
  const out = [];
  for (const n of next.tracks || []) {
    const p = (prev.tracks || []).find((t) => t.id === n.id);
    if (!p) {
      out.push({ type: "track_added", track: n.id });
      continue;
    }
    if (!!p.muted !== !!n.muted) out.push({ type: n.muted ? "track_muted" : "track_unmuted", track: n.id });
    if ((p.name || "") !== (n.name || "") && p.name !== undefined) out.push({ type: "track_renamed", track: n.id, to: n.name });
  }
  return out;
}

// One line per change, for people (and for Claude to read quickly).
function describe(c) {
  const nm = c.clip ? `"${c.clip.name}" (${c.clip.track})` : "";
  const s = (n) => `${Math.round(n * 100) / 100}s`;
  switch (c.type) {
    case "clip_added":
      return `added ${nm} at ${s(c.clip.start)}, ${s(c.clip.end - c.clip.start)} long`;
    case "clip_removed":
      return `removed ${nm} from ${s(c.clip.start)}`;
    case "clip_moved":
      return `moved ${nm} by ${s(c.by)}${c.fromTrack ? ` from ${c.fromTrack}` : ""}`;
    case "clip_trimmed":
      return `trimmed ${nm}${c.head ? ` head ${c.head > 0 ? "in" : "out"} ${s(Math.abs(c.head))}` : ""}${c.tail ? ` tail ${c.tail > 0 ? "in" : "out"} ${s(Math.abs(c.tail))}` : ""} (now ${s(c.clip.end - c.clip.start)})`;
    case "clip_slipped":
      return `slipped ${nm} by ${s(c.by)}`;
    case "clip_split":
      return `cut ${nm} at ${c.at.map(s).join(", ")}`;
    case "ripple":
      return `ripple: ${c.clips} clips on ${c.track} shifted ${s(c.by)}`;
    case "effect_added":
      return `added effect ${c.effect} to ${nm}`;
    case "effect_removed":
      return `removed effect ${c.effect} from ${nm}`;
    case "setting_changed":
      return `${c.effect} > ${c.setting}: ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)} on ${nm}`;
    case "transition_added":
      return `added transition ${c.name || ""} on ${c.track} at ${s(c.start)} (${s(c.duration)})`;
    case "transition_removed":
      return `removed transition on ${c.track} at ${s(c.start)}`;
    case "marker_added":
      return `marker at ${s(c.at)}: ${c.name || ""} ${c.comments || ""}`.trim();
    case "marker_removed":
      return `removed marker at ${s(c.at)}`;
    default:
      return c.type.replace(/_/g, " ") + (nm ? ` ${nm}` : c.track ? ` ${c.track}` : "");
  }
}

module.exports = { diffSnapshots, describe, flatten, key };
