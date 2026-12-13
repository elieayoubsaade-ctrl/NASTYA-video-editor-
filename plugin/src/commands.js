// Every action Claude can ask Premiere to do. The connector (on the same computer) sends {action, args}; the
// function with that name runs here, inside Premiere, and its return value goes back to Claude.
//
// Each change is ONE undo step in Premiere, named "Claude: ..." so the editor can see it in Edit > Undo and the
// History panel and undo it like her own edits.
//
// Times are in seconds on the sequence timeline unless a name says otherwise ("in"/"out" = source media time).

const h = require("./ppro.js");
const { ppro, secOf, T, execute } = h;
const { snapshot, readComponents, paramValue } = require("./snapshot.js");
const uxp = require("uxp");

const C = ppro.Constants;

// ---------- small shared pieces ----------

async function timeline(seq) {
  return snapshot(seq, { params: false });
}

async function done(seq, message, extra) {
  return { done: message, ...(extra || {}), timeline: await timeline(seq) };
}

// The audio clips that belong to a video clip (same media, same place on the timeline): Premiere's "linked" audio.
async function linkedAudio(seq, videoItem) {
  const out = [];
  const pi = await videoItem.getProjectItem();
  const id = pi ? await h.itemId(pi) : null;
  if (!id) return out;
  const s = secOf(await videoItem.getStartTime());
  const e = secOf(await videoItem.getEndTime());
  const n = await seq.getAudioTrackCount();
  for (let t = 0; t < n; t++) {
    const clips = await h.clipsOn(await seq.getAudioTrack(t));
    for (const c of clips) {
      const cpi = await c.getProjectItem();
      if (!cpi || (await h.itemId(cpi)) !== id) continue;
      const cs = secOf(await c.getStartTime());
      const ce = secOf(await c.getEndTime());
      if (Math.abs(cs - s) < 0.02 && Math.abs(ce - e) < 0.02) out.push({ item: c, track0: t });
    }
  }
  return out;
}

async function withLinked(seq, resolved, includeLinked) {
  const all = resolved.map((r) => r.item);
  if (includeLinked === false) return all;
  for (const r of resolved) if (r.kind === "V") for (const a of await linkedAudio(seq, r.item)) if (!all.includes(a.item)) all.push(a.item);
  return all;
}

// Calls fn(selection) with a TrackItemSelection holding `items`. Must stay synchronous (Premiere's rule).
function withSelection(items, fn) {
  const TIS = ppro.TrackItemSelection;
  if (TIS && typeof TIS.createWithTrackItems === "function") return fn(TIS.createWithTrackItems(items));
  let result;
  TIS.createEmptySelection((sel) => {
    for (const it of items) sel.addItem(it, true);
    result = fn(sel);
  });
  return result;
}

async function componentByName(item, nameOrMatch) {
  const chain = await item.getComponentChain();
  const n = chain.getComponentCount();
  const want = String(nameOrMatch).toLowerCase();
  for (let i = 0; i < n; i++) {
    const c = chain.getComponentAtIndex(i);
    const mn = String(await c.getMatchName());
    let dn = "";
    try {
      dn = String(await c.getDisplayName());
    } catch {
      /* ignore */
    }
    if (mn.toLowerCase() === want || dn.toLowerCase() === want) return { chain, component: c, index: i, matchName: mn };
  }
  return { chain, component: null };
}

function paramByName(component, name) {
  const n = component.getParamCount();
  const want = String(name).toLowerCase();
  for (let j = 0; j < n; j++) {
    const p = component.getParam(j);
    if (String(p.displayName).toLowerCase() === want) return p;
  }
  const names = [];
  for (let j = 0; j < n; j++) names.push(component.getParam(j).displayName);
  throw new Error(`No setting "${name}". This effect has: ${names.join(", ")}`);
}

function toParamValue(v) {
  if (Array.isArray(v) && v.length === 2) return new ppro.PointF(Number(v[0]), Number(v[1]));
  if (v && typeof v === "object" && "r" in v) return new ppro.Color(Number(v.r), Number(v.g), Number(v.b), v.a === undefined ? 1 : Number(v.a));
  return v;
}

async function filterFactoryFor(kind) {
  return kind === "A" ? ppro.AudioFilterFactory : ppro.VideoFilterFactory;
}

function trackIndexArg(v, name) {
  const m = /^([VA])?(\d+)$/i.exec(String(v));
  if (!m) throw new Error(`${name} must be a track like V1 or A2.`);
  return Number(m[2]) - 1;
}

// ---------- read ----------

async function status() {
  const out = { premiere: uxp.host && uxp.host.version, plugin: require("./version.js").version };
  try {
    const p = await ppro.Project.getActiveProject();
    if (p) {
      out.project = { name: p.name, path: p.path };
      const s = await p.getActiveSequence();
      if (s) out.activeSequence = { id: s.guid.toString(), name: s.name };
    }
  } catch {
    /* no project */
  }
  return out;
}

async function get_project(args = {}) {
  const proj = await h.project();
  const active = await proj.getActiveSequence();
  const sequences = [];
  for (const s of (await proj.getSequences()) || []) sequences.push({ id: s.guid.toString(), name: s.name, active: !!active && active.guid.toString() === s.guid.toString() });
  const items = [];
  const max = Number(args.limit || 500);
  await h.walkProject(proj, async (it, binPath, folder) => {
    if (items.length >= max) return;
    const row = { name: it.name, bin: binPath || "/", id: await h.itemId(it) };
    if (folder) row.kind = "bin";
    else {
      try {
        const clip = ppro.ClipProjectItem.cast(it);
        if (clip) {
          row.kind = (await clip.isSequence()) ? "sequence" : "clip";
          const p = await clip.getMediaFilePath();
          if (p) row.media = p;
          if (await clip.isOffline()) row.offline = true;
        }
      } catch {
        row.kind = "item";
      }
    }
    items.push(row);
  });
  return { project: { name: proj.name, path: proj.path }, sequences, items, truncated: items.length >= max };
}

async function get_timeline(args = {}) {
  const seq = await h.sequence(args.sequenceId);
  return snapshot(seq, { params: args.withSettings ? "all" : true });
}

async function get_clip(args) {
  const seq = await h.sequence(args.sequenceId);
  const { item, kind } = await h.resolveClip(seq, args.clipId);
  const comps = await readComponents(item, true);
  return {
    clipId: args.clipId,
    name: await item.getName(),
    start: secOf(await item.getStartTime()),
    end: secOf(await item.getEndTime()),
    in: secOf(await item.getInPoint()),
    out: secOf(await item.getOutPoint()),
    kind: kind === "V" ? "video" : "audio",
    components: comps,
  };
}

async function list_available(args = {}) {
  const what = args.what || "video_effects";
  if (what === "video_effects") {
    const names = await ppro.VideoFilterFactory.getMatchNames();
    let display = [];
    try {
      display = await ppro.VideoFilterFactory.getDisplayNames();
    } catch {
      /* ignore */
    }
    return { effects: names.map((m, i) => ({ matchName: m, name: display[i] })) };
  }
  if (what === "audio_effects") {
    let names = [];
    try {
      names = await ppro.AudioFilterFactory.getDisplayNames();
    } catch {
      /* ignore */
    }
    return { effects: names.map((n) => ({ name: n })) };
  }
  if (what === "transitions") return { transitions: await ppro.TransitionFactory.getVideoTransitionMatchNames() };
  if (what === "mogrts") return { folder: await ppro.SequenceEditor.getInstalledMogrtPath() };
  throw new Error("what must be video_effects, audio_effects, transitions or mogrts.");
}

// ---------- project and sequences ----------

async function open_sequence(args) {
  const seq = await h.sequence(args.sequenceId);
  const proj = await h.project();
  await proj.openSequence(seq);
  await proj.setActiveSequence(seq);
  return done(seq, `Opened ${seq.name}`);
}

async function create_sequence(args) {
  const proj = await h.project();
  let seq;
  if (args.fromItems && args.fromItems.length) {
    const items = [];
    for (const ref of args.fromItems) items.push(await h.findProjectItem(proj, ref));
    const bin = args.bin ? await h.findBin(proj, args.bin, true) : await proj.getRootItem();
    seq = await proj.createSequenceFromMedia(args.name, items, bin);
  } else if (args.presetPath) seq = await proj.createSequenceWithPresetPath(args.name, args.presetPath);
  else seq = await proj.createSequence(args.name);
  if (!seq) throw new Error("Premiere did not create the sequence.");
  await proj.setActiveSequence(seq);
  return done(seq, `Created sequence ${seq.name}`, { sequenceId: seq.guid.toString() });
}

async function import_media(args) {
  const proj = await h.project();
  const bin = await h.findBin(proj, args.bin, true);
  const before = new Set();
  for (const it of (await bin.getItems()) || []) before.add(it.name);
  const ok = await proj.importFiles([].concat(args.paths), true, bin, !!args.asImageSequence);
  const added = [];
  for (const it of (await bin.getItems()) || []) if (!before.has(it.name)) added.push({ name: it.name, id: await h.itemId(it) });
  if (!ok && !added.length) throw new Error("Premiere could not import those files. Check the paths.");
  return { done: `Imported ${added.length} item(s) into ${args.bin || "the project root"}`, added };
}

async function organize_project(args) {
  const proj = await h.project();
  const op = args.op;
  if (op === "create_bin") {
    await h.findBin(proj, args.bin, true);
    return { done: `Bin ${args.bin} is ready` };
  }
  if (op === "move") {
    const bin = await h.findBin(proj, args.bin, true);
    const root = await proj.getRootItem();
    const items = [];
    for (const ref of [].concat(args.items || [])) items.push(await h.findProjectItem(proj, ref));
    const parents = [];
    for (const it of items) {
      let parent = root;
      try {
        parent = (await it.getParentBin()) || root;
      } catch {
        /* ignore */
      }
      parents.push(ppro.FolderItem.cast(parent) || root);
    }
    execute(proj, `move ${items.length} item(s) to ${args.bin}`, () => items.map((it, i) => parents[i].createMoveItemAction(it, bin)));
    return { done: `Moved ${items.length} item(s) to ${args.bin}` };
  }
  if (op === "rename") {
    const it = await h.findProjectItem(proj, args.item);
    execute(proj, `rename ${it.name}`, () => [it.createSetNameAction(args.name)]);
    return { done: `Renamed to ${args.name}` };
  }
  if (op === "label") {
    const it = await h.findProjectItem(proj, args.item);
    execute(proj, `label ${it.name}`, () => [it.createSetColorLabelAction(Number(args.colorIndex))]);
    return { done: `Labelled ${it.name}` };
  }
  throw new Error("op must be create_bin, move, rename or label.");
}

async function save_project() {
  const proj = await h.project();
  await proj.save();
  return { done: `Saved ${proj.name}` };
}

// ---------- timeline edits ----------

async function add_clip(args) {
  const seq = await h.sequence(args.sequenceId);
  const proj = await h.project();
  const item = await h.findProjectItem(proj, args.item);
  const v = args.videoTrack ? trackIndexArg(args.videoTrack, "videoTrack") : 0;
  const a = args.audioTrack ? trackIndexArg(args.audioTrack, "audioTrack") : 0;
  const at = T(args.at || 0);
  const editor = ppro.SequenceEditor.getEditor(seq);
  const clip = ppro.ClipProjectItem.cast(item);
  // Use only part of the source: set the source in/out on the project item, place it, then put them back.
  let restore = null;
  if (clip && (args.sourceIn !== undefined || args.sourceOut !== undefined)) {
    let prevIn = null;
    let prevOut = null;
    try {
      prevIn = await clip.getInPoint(C.MediaType.VIDEO);
      prevOut = await clip.getOutPoint(C.MediaType.VIDEO);
    } catch {
      /* ignore */
    }
    const sIn = T(args.sourceIn || 0);
    const sOut = args.sourceOut !== undefined ? T(args.sourceOut) : prevOut;
    execute(proj, "set source range", () => [clip.createSetInOutPointsAction(sIn, sOut)]);
    restore = () => execute(proj, "restore source range", () => [prevIn && prevOut ? clip.createSetInOutPointsAction(prevIn, prevOut) : clip.createClearInOutPointsAction()]);
  }
  try {
    const mode = args.mode === "insert" ? "insert" : "overwrite";
    execute(proj, `${mode} ${item.name}`, () => [
      mode === "insert" ? editor.createInsertProjectItemAction(item, at, v, a, false) : editor.createOverwriteItemAction(item, at, v, a),
    ]);
  } finally {
    if (restore) restore();
  }
  return done(seq, `Placed ${item.name} at ${Number(args.at || 0)}s on V${v + 1}/A${a + 1}`);
}

async function move_clips(args) {
  const seq = await h.sequence(args.sequenceId);
  const proj = await h.project();
  const resolved = await h.resolveClips(seq, args.clipIds);
  let by = args.by;
  if (by === undefined) {
    if (args.to === undefined) throw new Error("Give either `to` (new start time in seconds) or `by` (seconds to shift, negative = left).");
    by = Number(args.to) - secOf(await resolved[0].item.getStartTime());
  }
  const items = await withLinked(seq, resolved, args.withLinkedAudio);
  if (args.toTrack) {
    // Move to another track: copy there, then remove the original.
    const editor = ppro.SequenceEditor.getEditor(seq);
    const target = trackIndexArg(args.toTrack, "toTrack");
    const r = resolved[0];
    const vOff = r.kind === "V" ? target - r.track0 : 0;
    const aOff = r.kind === "A" ? target - r.track0 : 0;
    execute(proj, `move ${args.clipIds} to ${args.toTrack}`, () => {
      const acts = resolved.map((x) => editor.createCloneTrackItemAction(x.item, T(by), vOff, aOff, true, false));
      withSelection(
        resolved.map((x) => x.item),
        (sel) => acts.push(editor.createRemoveItemsAction(sel, false, C.MediaType.ANY, false))
      );
      return acts;
    });
  } else {
    execute(proj, `move ${[].concat(args.clipIds).join(", ")}`, () => items.map((it) => it.createMoveAction(T(by))));
  }
  return done(seq, `Moved ${[].concat(args.clipIds).join(", ")} by ${Math.round(by * 1000) / 1000}s`);
}

async function trim_clip(args) {
  const seq = await h.sequence(args.sequenceId);
  const proj = await h.project();
  const r = await h.resolveClip(seq, args.clipId);
  const oldStart = secOf(await r.item.getStartTime());
  const oldEnd = secOf(await r.item.getEndTime());
  const linked = args.withLinkedAudio === false || r.kind !== "V" ? [] : (await linkedAudio(seq, r.item)).map((x) => x.item);
  const targets = [r.item, ...linked];
  const acts = [];
  let newStart = oldStart;
  let newEnd = oldEnd;
  if (args.start !== undefined) newStart = Number(args.start);
  if (args.end !== undefined) newEnd = Number(args.end);
  if (args.trimHead !== undefined) newStart = oldStart + Number(args.trimHead);
  if (args.trimTail !== undefined) newEnd = oldEnd - Number(args.trimTail);
  if (newEnd - newStart <= 0) throw new Error("That trim would leave nothing of the clip.");
  // Later clips to pull left (ripple) when the clip gets shorter.
  let rippleItems = [];
  const rippleBy = args.ripple ? newEnd - newStart - (oldEnd - oldStart) : 0;
  if (args.ripple && rippleBy !== 0) {
    for (const kind of ["V", "A"]) {
      const n = await h.trackCount(seq, kind);
      for (let t = 0; t < n; t++) for (const c of await h.clipsOn(await h.track(seq, kind, t))) if (!targets.includes(c) && secOf(await c.getStartTime()) >= oldEnd - 0.001) rippleItems.push(c);
    }
  }
  execute(proj, `trim ${args.clipId}`, () => {
    for (const it of targets) {
      if (newStart !== oldStart) acts.push(it.createSetStartAction(T(newStart)));
      if (newEnd !== oldEnd) acts.push(it.createSetEndAction(T(newEnd)));
    }
    if (args.ripple) {
      // Close the gap the trim left: shift this clip back to where it started (head trim) and pull later clips left.
      if (newStart !== oldStart) for (const it of targets) acts.push(it.createMoveAction(T(oldStart - newStart)));
      for (const it of rippleItems) acts.push(it.createMoveAction(T(rippleBy)));
    }
    return acts;
  });
  return done(seq, `Trimmed ${args.clipId} to ${Math.round((newEnd - newStart) * 1000) / 1000}s${args.ripple ? " (ripple)" : ""}`);
}

async function set_source_range(args) {
  // Slip: keep the clip where it is on the timeline but show a different part of the source.
  const seq = await h.sequence(args.sequenceId);
  const proj = await h.project();
  const r = await h.resolveClip(seq, args.clipId);
  const targets = [r.item, ...(args.withLinkedAudio === false || r.kind !== "V" ? [] : (await linkedAudio(seq, r.item)).map((x) => x.item))];
  const inP = secOf(await r.item.getInPoint());
  const outP = secOf(await r.item.getOutPoint());
  const by = args.slipBy !== undefined ? Number(args.slipBy) : args.in !== undefined ? Number(args.in) - inP : 0;
  const newIn = args.in !== undefined ? Number(args.in) : inP + by;
  const newOut = args.out !== undefined ? Number(args.out) : outP + by;
  execute(proj, `slip ${args.clipId}`, () => targets.flatMap((it) => [it.createSetInPointAction(T(newIn)), it.createSetOutPointAction(T(newOut))]));
  return done(seq, `Now showing ${newIn}s to ${newOut}s of the source in ${args.clipId}`);
}

// Cuts a clip in two at `at` (timeline seconds). Premiere's scripting has no razor, so: the second half is placed
// with an overwrite edit at the cut point (which ends the first half there), its exact source range is set, and the
// first half's effects are copied onto it.
async function split_clip(args) {
  const seq = await h.sequence(args.sequenceId);
  const proj = await h.project();
  const r = await h.resolveClip(seq, args.clipId);
  const at = Number(args.at);
  const s = secOf(await r.item.getStartTime());
  const e = secOf(await r.item.getEndTime());
  if (!(at > s + 0.001 && at < e - 0.001)) throw new Error(`The cut point ${at}s is not inside ${args.clipId} (${s}s to ${e}s).`);
  try {
    const sp = await r.item.getSpeed();
    if (sp !== 1) throw new Error("This clip has a speed change; split it by hand (C key) or with run_script.");
  } catch (err) {
    if (String(err).includes("speed change")) throw err;
  }
  const inP = secOf(await r.item.getInPoint());
  const outP = secOf(await r.item.getOutPoint());
  const cutSrc = inP + (at - s);
  const projItem = await r.item.getProjectItem();
  const clip = ppro.ClipProjectItem.cast(projItem);
  if (!clip) throw new Error("This clip cannot be split by script (it is not a media clip). Use the razor (C) instead.");
  const linked = r.kind === "V" ? await linkedAudio(seq, r.item) : [];
  const vTrack = r.kind === "V" ? r.track0 : 0;
  const aTrack = r.kind === "A" ? r.track0 : linked.length ? linked[0].track0 : 0;
  const firstComps = await readComponents(r.item, true);

  let prevIn = null;
  let prevOut = null;
  try {
    prevIn = await clip.getInPoint(C.MediaType.VIDEO);
    prevOut = await clip.getOutPoint(C.MediaType.VIDEO);
  } catch {
    /* ignore */
  }
  const editor = ppro.SequenceEditor.getEditor(seq);
  execute(proj, "set source range for split", () => [clip.createSetInOutPointsAction(T(cutSrc), T(outP))]);
  try {
    execute(proj, `split ${args.clipId} at ${at}s`, () => [editor.createOverwriteItemAction(projItem, T(at), vTrack, aTrack)]);
  } finally {
    execute(proj, "restore source range", () => [prevIn && prevOut ? clip.createSetInOutPointsAction(prevIn, prevOut) : clip.createClearInOutPointsAction()]);
  }

  // Find the new second half(s) and make their source range exact (whatever the project item's in/out meant).
  const fix = [];
  const findAt = async (kind, t0) => {
    for (const c of await h.clipsOn(await h.track(seq, kind, t0))) if (Math.abs(secOf(await c.getStartTime()) - at) < 0.02) return c;
    return null;
  };
  const second = await findAt(r.kind, r.track0);
  if (!second) throw new Error("The split did not produce a second half. Undo (Ctrl/Cmd+Z) and split by hand.");
  fix.push(second);
  for (const l of linked) {
    const a2 = await findAt("A", l.track0);
    if (a2) fix.push(a2);
  }
  execute(proj, "set split range", () => fix.flatMap((c) => [c.createSetInPointAction(T(cutSrc)), c.createSetOutPointAction(T(outP))]));
  if (secOf(await second.getEndTime()) - e > 0.02) execute(proj, "set split end", () => fix.map((c) => c.createSetEndAction(T(e))));

  // Copy the effects of the first half onto the second half (overwrite edits start clean).
  const copied = await copyEffects(proj, firstComps, second, r.kind);
  return done(seq, `Split ${args.clipId} at ${at}s${copied ? `, copied ${copied} effect(s) to the second half` : ""}`);
}

async function copyEffects(proj, comps, target, kind) {
  let n = 0;
  const factory = await filterFactoryFor(kind);
  const have = await readComponents(target, false);
  for (const c of comps) {
    if (require("./snapshot.js").BUILT_IN.has(c.matchName)) {
      await applySettings(proj, target, c.matchName, c.params);
      continue;
    }
    if (have.some((x) => x.matchName === c.matchName)) continue;
    try {
      const comp = await factory.createComponent(c.matchName);
      const chain = await target.getComponentChain();
      execute(proj, `copy ${c.name || c.matchName}`, () => [chain.createAppendComponentAction(comp)]);
      await applySettings(proj, target, c.matchName, c.params);
      n++;
    } catch {
      /* effect could not be copied; the timeline still has the split */
    }
  }
  return n;
}

async function applySettings(proj, item, matchName, params) {
  if (!params) return;
  const { component } = await componentByName(item, matchName);
  if (!component) return;
  const acts = [];
  for (const [name, val] of Object.entries(params)) {
    if (val && typeof val === "object" && val.keyframed) continue;
    try {
      const p = paramByName(component, name);
      acts.push(p.createSetValueAction(p.createKeyframe(toParamValue(val)), true));
    } catch {
      /* skip */
    }
  }
  if (acts.length) execute(proj, `settings ${matchName}`, () => acts);
}

async function remove_clips(args) {
  const seq = await h.sequence(args.sequenceId);
  const proj = await h.project();
  const resolved = await h.resolveClips(seq, args.clipIds);
  const items = await withLinked(seq, resolved, args.withLinkedAudio);
  const editor = ppro.SequenceEditor.getEditor(seq);
  execute(proj, `${args.ripple ? "ripple delete" : "delete"} ${[].concat(args.clipIds).join(", ")}`, () =>
    withSelection(items, (sel) => [editor.createRemoveItemsAction(sel, !!args.ripple, C.MediaType.ANY, false)])
  );
  return done(seq, `Removed ${[].concat(args.clipIds).join(", ")}${args.ripple ? " and closed the gap" : ""}`);
}

async function close_gaps(args) {
  const seq = await h.sequence(args.sequenceId);
  const proj = await h.project();
  const id = String(args.track || "V1").toUpperCase();
  const kind = id[0] === "A" ? "A" : "V";
  const t0 = trackIndexArg(id, "track");
  const clips = await h.clipsOn(await h.track(seq, kind, t0));
  let cursor = args.from !== undefined ? Number(args.from) : 0;
  const moves = [];
  for (const c of clips) {
    const s = secOf(await c.getStartTime());
    const e = secOf(await c.getEndTime());
    if (s < cursor - 0.001) {
      cursor = Math.max(cursor, e);
      continue;
    }
    if (s - cursor > 0.001) {
      moves.push([c, cursor - s]);
      if (kind === "V" && args.withLinkedAudio !== false) for (const l of await linkedAudio(seq, c)) moves.push([l.item, cursor - s]);
    }
    cursor += e - s;
  }
  if (!moves.length) return done(seq, `No gaps on ${id}`);
  execute(proj, `close gaps on ${id}`, () => moves.map(([c, by]) => c.createMoveAction(T(by))));
  return done(seq, `Closed gaps on ${id}`);
}

async function set_clip(args) {
  const seq = await h.sequence(args.sequenceId);
  const proj = await h.project();
  const resolved = await h.resolveClips(seq, args.clipIds);
  const items = await withLinked(seq, resolved, args.withLinkedAudio);
  const acts = [];
  const said = [];
  execute(proj, `change ${[].concat(args.clipIds).join(", ")}`, () => {
    for (const it of items) {
      if (args.enabled !== undefined) acts.push(it.createSetDisabledAction(!args.enabled));
      if (args.name !== undefined) acts.push(it.createSetNameAction(String(args.name)));
    }
    return acts;
  });
  if (args.enabled !== undefined) said.push(args.enabled ? "enabled" : "disabled");
  if (args.name !== undefined) said.push(`renamed to ${args.name}`);
  if (args.speed !== undefined) {
    if (!ppro.ClipSpeed || !ppro.ClipSpeedOptions) throw new Error("This Premiere version cannot change clip speed by script. Update Premiere, or change speed by hand (Ctrl/Cmd+R).");
    const settings = await seq.getSettings();
    const fr = settings.getVideoFrameRate();
    const updates = [];
    for (const r of resolved) {
      const cur = await r.item.getSpeed();
      const dur = await r.item.getDuration();
      updates.push({ it: r.item, duration: dur.multiply(cur / Number(args.speed)).alignToNearestFrame(fr) });
    }
    execute(proj, `speed ${args.speed}x`, () =>
      updates.map(({ it, duration }) =>
        ppro.ClipSpeed.createSetClipSpeedAction(
          ppro.TrackItemSelection.createWithTrackItems([it]),
          new ppro.ClipSpeedOptions().setSpeed(Number(args.speed)).setDuration(duration).setReverseSpeed(!!args.reverse).setMaintainAudioPitch(args.keepPitch !== false).setRippleEdit(!!args.ripple)
        )
      )
    );
    said.push(`speed ${args.speed}x`);
  }
  return done(seq, `${[].concat(args.clipIds).join(", ")}: ${said.join(", ") || "no change"}`);
}

async function select_clips(args) {
  const seq = await h.sequence(args.sequenceId);
  const resolved = args.clipIds && args.clipIds.length ? await h.resolveClips(seq, args.clipIds) : [];
  if (!resolved.length) {
    await seq.clearSelection();
    return { done: "Cleared the selection" };
  }
  withSelection(
    resolved.map((r) => r.item),
    (sel) => seq.setSelection(sel)
  );
  return { done: `Selected ${[].concat(args.clipIds).join(", ")}` };
}

// ---------- effects, transitions, titles ----------

async function add_effect(args) {
  const seq = await h.sequence(args.sequenceId);
  const proj = await h.project();
  const resolved = await h.resolveClips(seq, args.clipIds);
  for (const r of resolved) {
    const factory = await filterFactoryFor(r.kind);
    let comp;
    if (r.kind === "A" && factory.createComponentByDisplayName) comp = await factory.createComponentByDisplayName(args.effect, r.item);
    else comp = await factory.createComponent(args.effect);
    const chain = await r.item.getComponentChain();
    execute(proj, `add ${args.effect} to ${r.kind}${r.track0 + 1}.${r.pos0 + 1}`, () => [chain.createAppendComponentAction(comp)]);
    if (args.settings) await set_effect({ sequenceId: args.sequenceId, clipIds: [`${r.kind}${r.track0 + 1}.${r.pos0 + 1}`], effect: args.effect, settings: args.settings, _noReturn: true });
  }
  return done(seq, `Added ${args.effect} to ${[].concat(args.clipIds).join(", ")}`);
}

async function remove_effect(args) {
  const seq = await h.sequence(args.sequenceId);
  const proj = await h.project();
  for (const r of await h.resolveClips(seq, args.clipIds)) {
    const { chain, component } = await componentByName(r.item, args.effect);
    if (!component) throw new Error(`${args.effect} is not on ${r.kind}${r.track0 + 1}.${r.pos0 + 1}.`);
    execute(proj, `remove ${args.effect}`, () => [chain.createRemoveComponentAction(component)]);
  }
  return done(seq, `Removed ${args.effect} from ${[].concat(args.clipIds).join(", ")}`);
}

// settings: { "Scale": 110, "Position": [960, 540] } on one effect (by match name or display name, e.g. "Motion").
// keyframes: [{ at: 1.5, settings: {...} }] adds keyframes (at = seconds on the timeline).
async function set_effect(args) {
  const seq = await h.sequence(args.sequenceId);
  const proj = await h.project();
  for (const r of await h.resolveClips(seq, args.clipIds)) {
    const { component } = await componentByName(r.item, args.effect);
    if (!component) throw new Error(`${args.effect} is not on ${r.kind}${r.track0 + 1}.${r.pos0 + 1}. Add it first with add_effect.`);
    if (args.settings) {
      const acts = [];
      for (const [name, val] of Object.entries(args.settings)) {
        const p = paramByName(component, name);
        acts.push(p.createSetValueAction(p.createKeyframe(toParamValue(val)), true));
      }
      execute(proj, `set ${args.effect}`, () => acts);
    }
    if (args.keyframes) {
      const clipStart = secOf(await r.item.getStartTime());
      const inP = secOf(await r.item.getInPoint());
      for (const kf of args.keyframes) {
        const acts = [];
        for (const [name, val] of Object.entries(kf.settings || {})) {
          const p = paramByName(component, name);
          if (!(await p.isTimeVarying())) acts.push(p.createSetTimeVaryingAction(true));
          const k = p.createKeyframe(toParamValue(val));
          // Keyframe times are in clip (source) time: timeline time minus clip start plus source in point.
          k.position = T(Number(kf.at) - clipStart + inP);
          acts.push(p.createAddKeyframeAction(k));
        }
        execute(proj, `keyframe ${args.effect} at ${kf.at}s`, () => acts);
      }
    }
  }
  if (args._noReturn) return null;
  return done(seq, `Set ${args.effect} on ${[].concat(args.clipIds).join(", ")}`);
}

async function add_transition(args) {
  const seq = await h.sequence(args.sequenceId);
  const proj = await h.project();
  const name = args.transition || "AE.ADBE Cross Dissolve New";
  for (const r of await h.resolveClips(seq, args.clipIds)) {
    if (r.kind !== "V") throw new Error("Transitions by script work on video clips. For audio, use a crossfade by hand or volume keyframes.");
    const tr = await ppro.TransitionFactory.createVideoTransition(name);
    let opts;
    try {
      opts = new ppro.AddTransitionOptions();
    } catch {
      opts = ppro.AddTransitionOptions();
    }
    opts.setApplyToStart(args.position === "start");
    if (args.duration) opts.setDuration(T(args.duration));
    if (args.alignment !== undefined) opts.setTransitionAlignment(Number(args.alignment));
    execute(proj, `add transition to ${r.kind}${r.track0 + 1}.${r.pos0 + 1}`, () => [r.item.createAddVideoTransitionAction(tr, opts)]);
  }
  return done(seq, `Added ${name} at the ${args.position === "start" ? "start" : "end"} of ${[].concat(args.clipIds).join(", ")}`);
}

async function remove_transition(args) {
  const seq = await h.sequence(args.sequenceId);
  const proj = await h.project();
  for (const r of await h.resolveClips(seq, args.clipIds)) {
    const pos = args.position === "start" ? C.TransitionPosition.START : C.TransitionPosition.END;
    execute(proj, "remove transition", () => [r.item.createRemoveVideoTransitionAction(pos)]);
  }
  return done(seq, `Removed the ${args.position || "end"} transition from ${[].concat(args.clipIds).join(", ")}`);
}

async function add_title(args) {
  const seq = await h.sequence(args.sequenceId);
  const editor = ppro.SequenceEditor.getEditor(seq);
  const v = args.videoTrack ? trackIndexArg(args.videoTrack, "videoTrack") : 1;
  let items;
  if (args.mogrtPath) items = editor.insertMogrtFromPath(args.mogrtPath, T(args.at || 0), v, 0);
  else if (args.library && args.element) items = editor.insertMogrtFromLibrary(args.library, args.element, T(args.at || 0), v, 0);
  else throw new Error("Give mogrtPath (a .mogrt file) or library + element (from a Creative Cloud Library).");
  items = await items;
  const proj = await h.project();
  if (args.text && items && items.length) {
    for (const it of items) {
      try {
        const chain = await it.getComponentChain();
        const n = chain.getComponentCount();
        for (let i = 0; i < n; i++) {
          const c = chain.getComponentAtIndex(i);
          for (let j = 0; j < c.getParamCount(); j++) {
            const p = c.getParam(j);
            const sv = await p.getStartValue();
            if (sv && ppro.MogrtText && sv instanceof ppro.MogrtText) {
              if (typeof sv.setText === "function") sv.setText(String(args.text));
              else sv.text = String(args.text);
              execute(proj, "title text", () => [p.createSetValueAction(sv, true)]);
              i = n;
              break;
            }
          }
        }
      } catch {
        /* text could not be set; title is placed */
      }
    }
  }
  if (args.duration && items && items[0]) execute(proj, "title length", () => [items[0].createSetEndAction(T(Number(args.at || 0) + Number(args.duration)))]);
  return done(seq, `Placed a title at ${args.at || 0}s on V${v + 1}`);
}

// ---------- markers, playhead, tracks ----------

async function markers(args) {
  const seq = await h.sequence(args.sequenceId);
  const proj = await h.project();
  const m = await ppro.Markers.getMarkers(seq);
  if (args.op === "add") {
    const type = (ppro.Marker && ppro.Marker[`MARKER_TYPE_${String(args.type || "comment").toUpperCase()}`]) || "Comment";
    execute(proj, `marker ${args.name || ""}`, () => [m.createAddMarkerAction(String(args.name || ""), type, T(args.at), T(args.duration || 0), String(args.comments || ""))]);
    if (args.colorIndex !== undefined) {
      for (const mk of await m.getMarkers()) if (Math.abs(secOf(await mk.getStart()) - Number(args.at)) < 0.01 && (await mk.getName()) === String(args.name || "")) execute(proj, "marker colour", () => [mk.createSetColorByIndexAction(Number(args.colorIndex))]);
    }
    return { done: `Added marker at ${args.at}s` };
  }
  if (args.op === "remove") {
    const list = await m.getMarkers();
    const gone = [];
    for (const mk of list) {
      const s = secOf(await mk.getStart());
      if (Math.abs(s - Number(args.at)) < 0.05 && (!args.name || (await mk.getName()) === args.name)) gone.push(mk);
    }
    if (!gone.length) throw new Error(`No marker at ${args.at}s.`);
    execute(proj, "remove marker", () => gone.map((mk) => m.createRemoveMarkerAction(mk)));
    return { done: `Removed ${gone.length} marker(s) at ${args.at}s` };
  }
  throw new Error("op must be add or remove. Markers are listed in get_timeline.");
}

async function playhead(args = {}) {
  const seq = await h.sequence(args.sequenceId);
  if (args.at !== undefined) await seq.setPlayerPosition(T(args.at));
  if (args.inPoint !== undefined || args.outPoint !== undefined) {
    const proj = await h.project();
    execute(proj, "set in/out", () => [args.inPoint !== undefined ? seq.createSetInPointAction(T(args.inPoint)) : null, args.outPoint !== undefined ? seq.createSetOutPointAction(T(args.outPoint)) : null]);
  }
  return { playhead: secOf(await seq.getPlayerPosition()), inPoint: secOf(await seq.getInPoint()), outPoint: secOf(await seq.getOutPoint()) };
}

async function set_track(args) {
  const seq = await h.sequence(args.sequenceId);
  const proj = await h.project();
  const id = String(args.track).toUpperCase();
  const trk = await h.track(seq, id[0] === "A" ? "A" : "V", trackIndexArg(id, "track"));
  if (args.muted !== undefined) await trk.setMute(!!args.muted);
  if (args.name) execute(proj, `name track ${id}`, () => [trk.createSetNameAction(String(args.name))]);
  return { done: `Track ${id} updated` };
}

async function detect_scene_cuts(args) {
  const seq = await h.sequence(args.sequenceId);
  const resolved = await h.resolveClips(seq, args.clipIds);
  const op = args.addMarkersOnly ? "CreateMarkers" : "ApplyCuts";
  const ok = await withSelection(
    resolved.map((r) => r.item),
    (sel) => ppro.SequenceUtils.performSceneEditDetectionOnSelection(op, sel)
  );
  if (ok === false) throw new Error("Premiere could not run scene edit detection on those clips.");
  return done(seq, args.addMarkersOnly ? "Marked every scene change" : "Cut the clips at every scene change");
}

// ---------- export ----------

async function export_frame(args) {
  const seq = await h.sequence(args.sequenceId);
  const at = args.at !== undefined ? T(args.at) : await seq.getPlayerPosition();
  const size = await seq.getFrameSize();
  const scale = Math.min(1, Number(args.maxSize || 960) / Math.max(size.width, size.height));
  const w = Math.round(size.width * scale);
  const hgt = Math.round(size.height * scale);
  const sep = args.folder.includes("\\") ? "\\" : "/";
  const folder = args.folder.endsWith(sep) ? args.folder : args.folder + sep;
  const ok = await ppro.Exporter.exportSequenceFrame(seq, at, args.fileName, folder, w, hgt);
  if (!ok) throw new Error("Premiere could not export the frame.");
  return { file: folder + args.fileName, width: w, height: hgt, at: secOf(at) };
}

async function export_sequence(args) {
  const seq = await h.sequence(args.sequenceId);
  const manager = ppro.EncoderManager.getManager();
  const type = args.queue === "media_encoder" ? C.ExportType.QUEUE_TO_AME : args.queue === "premiere_queue" ? C.ExportType.QUEUE_TO_APP : C.ExportType.IMMEDIATELY;
  const ok = await manager.exportSequence(seq, type, args.outputPath, args.presetPath, args.wholeSequence !== false);
  if (!ok) throw new Error("Premiere did not start the export. Check the preset (.epr) and the output folder.");
  return { done: type === C.ExportType.IMMEDIATELY ? `Exported ${seq.name} to ${args.outputPath}` : `Queued ${seq.name} for export`, file: args.outputPath };
}

async function export_timeline_file(args) {
  const seq = await h.sequence(args.sequenceId);
  const conv = ppro.ProjectConverter;
  let ok;
  if (args.format === "otio") ok = await conv.exportAsOpenTimelineIO(seq, args.outputPath);
  else if (args.format === "fcpxml") ok = await conv.exportAsFinalCutProXML(seq, args.outputPath);
  else if (args.format === "aaf") ok = await conv.exportAAF(seq, args.outputPath, new ppro.AAFExportOptions());
  else throw new Error("format must be otio, fcpxml or aaf.");
  if (!ok) throw new Error("Premiere could not write that file.");
  return { done: `Wrote ${args.format} to ${args.outputPath}`, file: args.outputPath };
}

// ---------- escape hatch ----------

// Runs JavaScript inside Premiere with the full UXP API, for anything the named actions do not cover.
// The code is the body of an async function with (ppro, uxp, h, args) in scope; `return` a JSON-able value.
async function run_script(args) {
  // eslint-disable-next-line no-new-func
  const fn = new Function("ppro", "uxp", "h", "args", `return (async () => {\n${args.code}\n})();`);
  const result = await fn(ppro, uxp, h, args.args || {});
  return { result: result === undefined ? null : JSON.parse(JSON.stringify(result)) };
}

module.exports = {
  status,
  get_project,
  get_timeline,
  get_clip,
  list_available,
  open_sequence,
  create_sequence,
  import_media,
  organize_project,
  save_project,
  add_clip,
  move_clips,
  trim_clip,
  set_source_range,
  split_clip,
  remove_clips,
  close_gaps,
  set_clip,
  select_clips,
  add_effect,
  remove_effect,
  set_effect,
  add_transition,
  remove_transition,
  add_title,
  markers,
  playhead,
  set_track,
  detect_scene_cuts,
  export_frame,
  export_sequence,
  export_timeline_file,
  run_script,
  // read-only actions: no "after" snapshot is needed
  READ_ONLY: new Set(["status", "get_project", "get_timeline", "get_clip", "list_available", "export_frame", "playhead", "run_script_readonly"]),
};
