// Reads a sequence into plain data ("a snapshot"). Used two ways:
//  1. get_timeline: Claude sees the whole timeline (clips, effects, transitions, markers, playhead).
//  2. The edit recorder: snapshots are taken after each change and compared in the connector, so we know what the
//     editor (or Claude) did: added, removed, moved, trimmed, split clips, effects, transitions, markers.
//
// Speed matters: this runs while she edits. Effect settings (params) are only read for the clips she has selected
// (the ones she is working on) unless `opts.params === "all"`.

const h = require("./ppro.js");
const { ppro, secOf, round } = h;

const pathCache = new Map(); // project item id -> media file path

async function mediaPath(projItem, id) {
  if (id && pathCache.has(id)) return pathCache.get(id);
  let p = null;
  try {
    const clip = ppro.ClipProjectItem.cast(projItem);
    if (clip) p = await clip.getMediaFilePath();
  } catch {
    p = null;
  }
  if (id) pathCache.set(id, p || null);
  return p || null;
}

function paramValue(v) {
  if (v == null) return null;
  const x = v.value !== undefined ? v.value : v;
  const inner = x && typeof x === "object" && "value" in x ? x.value : x;
  if (inner && typeof inner === "object") {
    if ("x" in inner && "y" in inner) return [round(inner.x), round(inner.y)];
    if ("red" in inner) return { r: round(inner.red), g: round(inner.green), b: round(inner.blue), a: round(inner.alpha) };
    try {
      return JSON.parse(JSON.stringify(inner));
    } catch {
      return String(inner);
    }
  }
  return typeof inner === "number" ? round(inner) : inner;
}

async function readComponents(item, withParams) {
  const out = [];
  let chain;
  try {
    chain = await item.getComponentChain();
  } catch {
    return out;
  }
  if (!chain) return out;
  const n = chain.getComponentCount();
  for (let i = 0; i < n; i++) {
    const c = chain.getComponentAtIndex(i);
    const comp = { matchName: await c.getMatchName() };
    try {
      comp.name = await c.getDisplayName();
    } catch {
      /* older builds */
    }
    if (withParams) {
      comp.params = {};
      const pc = c.getParamCount();
      for (let j = 0; j < pc; j++) {
        const p = c.getParam(j);
        const key = p.displayName || `param${j}`;
        try {
          const keyed = await p.isTimeVarying();
          const start = await p.getStartValue();
          comp.params[key] = keyed ? { keyframed: true, start: paramValue(start), keyframes: ((await p.getKeyframeListAsTickTimes()) || []).length } : paramValue(start);
        } catch {
          /* some params (e.g. MOGRT groups) cannot be read */
        }
      }
    }
    out.push(comp);
  }
  return out;
}

async function readClip(item, kind, track0, pos0, selected, withParams) {
  const projItem = await item.getProjectItem();
  const id = projItem ? await h.itemId(projItem) : null;
  const clip = {
    id: h.clipIdOf(kind, track0, pos0),
    name: await item.getName(),
    start: secOf(await item.getStartTime()),
    end: secOf(await item.getEndTime()),
    in: secOf(await item.getInPoint()),
    out: secOf(await item.getOutPoint()),
    item: id,
    itemName: projItem ? projItem.name : null,
    media: projItem ? await mediaPath(projItem, id) : null,
  };
  try {
    const sp = await item.getSpeed();
    if (sp !== 1) clip.speed = round(sp);
    if (await item.isSpeedReversed()) clip.reversed = true;
  } catch {
    /* audio items on some builds */
  }
  try {
    if (await item.isDisabled()) clip.disabled = true;
  } catch {
    /* ignore */
  }
  try {
    if (kind === "V" && (await item.isAdjustmentLayer())) clip.adjustment = true;
  } catch {
    /* ignore */
  }
  if (selected) clip.selected = true;
  const comps = await readComponents(item, withParams && (selected || withParams === "all"));
  // The first components on every video clip are built in (Motion, Opacity, Time Remapping). Keep them out of the
  // effect list unless their settings were read, so "effects" means what an editor added.
  clip.effects = comps.filter((c) => !BUILT_IN.has(c.matchName)).map((c) => c.matchName);
  if (comps.some((c) => c.params)) clip.settings = Object.fromEntries(comps.filter((c) => c.params).map((c) => [c.matchName, c.params]));
  return clip;
}

const BUILT_IN = new Set([
  "AE.ADBE Motion",
  "AE.ADBE Opacity",
  "AE.ADBE Time Remapping",
  "AE.ADBE Mask",
  "audio.ADBE Audio Volume",
  "audio.ADBE Audio Channel Volume",
  "audio.ADBE Audio Panner",
  "PR.ADBE Volume",
  "PR.ADBE Channel Volume",
  "PR.ADBE Panner",
]);

async function selectedKeys(seq) {
  const keys = new Set();
  try {
    const sel = await seq.getSelection();
    const items = (await sel.getTrackItems()) || [];
    for (const it of items) keys.add(`${secOf(await it.getStartTime())}|${await it.getName()}`);
  } catch {
    /* no selection */
  }
  return keys;
}

async function readMarkers(seq) {
  const out = [];
  try {
    const markers = await ppro.Markers.getMarkers(seq);
    const list = (markers && (await markers.getMarkers())) || [];
    for (const m of list) {
      const mk = { start: secOf(await m.getStart()), duration: secOf(await m.getDuration()), name: await m.getName(), comments: await m.getComments() };
      try {
        mk.color = await m.getColorIndex();
        mk.type = await m.getType();
      } catch {
        /* ignore */
      }
      out.push(mk);
    }
  } catch {
    /* no markers */
  }
  return out.sort((a, b) => a.start - b.start);
}

async function snapshot(seq, opts = {}) {
  const withParams = opts.params === undefined ? true : opts.params; // true = selected clips only, "all", or false
  const t0 = Date.now();
  const proj = await h.project();
  const sel = await selectedKeys(seq);
  const snap = {
    project: { name: proj.name, path: proj.path },
    sequence: { id: seq.guid.toString(), name: seq.name },
    tracks: [],
  };
  try {
    const size = await seq.getFrameSize();
    snap.sequence.width = size.width;
    snap.sequence.height = size.height;
  } catch {
    /* ignore */
  }
  try {
    snap.sequence.fps = round(h.TICKS_PER_SECOND / Number(await seq.getTimebase()), 3);
  } catch {
    /* ignore */
  }
  try {
    snap.sequence.duration = secOf(await seq.getEndTime());
    snap.playhead = secOf(await seq.getPlayerPosition());
    snap.inPoint = secOf(await seq.getInPoint());
    snap.outPoint = secOf(await seq.getOutPoint());
  } catch {
    /* ignore */
  }
  for (const kind of ["V", "A"]) {
    const n = await h.trackCount(seq, kind);
    for (let t = 0; t < n; t++) {
      const trk = kind === "V" ? await seq.getVideoTrack(t) : await seq.getAudioTrack(t);
      const tr = { id: `${kind}${t + 1}`, clips: [], transitions: [] };
      try {
        if (trk.name) tr.name = trk.name;
      } catch {
        /* ignore */
      }
      try {
        if (await trk.isMuted()) tr.muted = true;
      } catch {
        /* ignore */
      }
      const clips = await h.clipsOn(trk);
      for (let i = 0; i < clips.length; i++) {
        const it = clips[i];
        const isSel = sel.has(`${secOf(await it.getStartTime())}|${await it.getName()}`);
        tr.clips.push(await readClip(it, kind, t, i, isSel, withParams));
      }
      if (kind === "V") {
        for (const tx of await h.transitionsOn(trk)) {
          const x = { start: secOf(await tx.getStartTime()), end: secOf(await tx.getEndTime()) };
          try {
            x.name = await tx.getMatchName();
          } catch {
            try {
              x.name = await tx.getName();
            } catch {
              /* ignore */
            }
          }
          tr.transitions.push(x);
        }
      }
      if (!tr.transitions.length) delete tr.transitions;
      snap.tracks.push(tr);
    }
  }
  snap.markers = await readMarkers(seq);
  snap.tookMs = Date.now() - t0;
  return snap;
}

module.exports = { snapshot, readComponents, paramValue, BUILT_IN };
