// Small helpers around Premiere Pro's UXP API (require("premierepro")).
// Everything that touches Premiere goes through here, so the rest of the panel stays readable.
//
// Clip ids: a clip is named by its track and position, the way an editor reads the timeline:
//   "V1.3" = video track 1, 3rd clip from the left.  "A2.1" = audio track 2, first clip.
// Positions are 1-based and counted left to right, so they can shift after an edit. Every tool that changes the
// timeline returns the fresh timeline, and Claude uses the new ids from there.

const ppro = require("premierepro");

const TICKS_PER_SECOND = 254016000000;

const round = (n, d = 4) => (typeof n === "number" && Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : n);
const secOf = (t) => (t == null ? null : round(typeof t.seconds === "number" ? t.seconds : Number(t.ticks || t.ticksNumber || 0) / TICKS_PER_SECOND));
const T = (seconds) => ppro.TickTime.createWithSeconds(Number(seconds));

async function project() {
  const p = await ppro.Project.getActiveProject();
  if (!p) throw new Error("No project is open in Premiere. Open a project first.");
  return p;
}

async function sequence(sequenceId) {
  const p = await project();
  if (sequenceId) {
    const s = await p.getSequence(ppro.Guid.fromString(String(sequenceId)));
    if (!s) throw new Error(`No sequence with id ${sequenceId}. Call get_project to see the sequences.`);
    return s;
  }
  const s = await p.getActiveSequence();
  if (!s) throw new Error("No sequence is open. Open one in the timeline, or call open_sequence.");
  return s;
}

// Runs Premiere actions as ONE undo step. `label` is what the editor sees in Edit > Undo and the History panel.
// build() must create the actions synchronously and return them (null/undefined entries are skipped).
function execute(proj, label, build) {
  let ok = false;
  let inner;
  proj.lockedAccess(() => {
    ok = proj.executeTransaction((compound) => {
      try {
        const actions = [].concat(build() || []);
        for (const a of actions) if (a) compound.addAction(a);
      } catch (e) {
        inner = e;
        throw e;
      }
    }, `Claude: ${label}`);
  });
  if (inner) throw inner;
  if (ok === false) throw new Error(`Premiere refused the change "${label}".`);
  return true;
}

async function trackCount(seq, kind) {
  return kind === "V" ? seq.getVideoTrackCount() : seq.getAudioTrackCount();
}

async function track(seq, kind, index0) {
  const n = await trackCount(seq, kind);
  if (index0 < 0 || index0 >= n) throw new Error(`There is no ${kind}${index0 + 1} track (this sequence has ${n} ${kind === "V" ? "video" : "audio"} tracks).`);
  return kind === "V" ? seq.getVideoTrack(index0) : seq.getAudioTrack(index0);
}

// Clips on a track, sorted left to right (the order clip ids use).
async function clipsOn(trk) {
  const items = (await trk.getTrackItems(ppro.Constants.TrackItemType.CLIP, false)) || [];
  const withStart = [];
  for (const it of items) withStart.push({ it, start: secOf(await it.getStartTime()) });
  withStart.sort((a, b) => a.start - b.start);
  return withStart.map((x) => x.it);
}

async function transitionsOn(trk) {
  try {
    return (await trk.getTrackItems(ppro.Constants.TrackItemType.TRANSITION, false)) || [];
  } catch {
    return [];
  }
}

function parseClipId(id) {
  const m = /^([VA])(\d+)\.(\d+)$/i.exec(String(id || "").trim());
  if (!m) throw new Error(`"${id}" is not a clip id. Clip ids look like V1.3 (video track 1, 3rd clip) or A2.1.`);
  return { kind: m[1].toUpperCase(), track0: Number(m[2]) - 1, pos0: Number(m[3]) - 1 };
}

const clipIdOf = (kind, track0, pos0) => `${kind}${track0 + 1}.${pos0 + 1}`;

async function resolveClip(seq, id) {
  const { kind, track0, pos0 } = parseClipId(id);
  const trk = await track(seq, kind, track0);
  const clips = await clipsOn(trk);
  const item = clips[pos0];
  if (!item) throw new Error(`There is no clip ${id} (track ${kind}${track0 + 1} has ${clips.length} clips). Call get_timeline for fresh ids.`);
  return { item, kind, track0, pos0, trk };
}

async function resolveClips(seq, ids) {
  const out = [];
  for (const id of [].concat(ids || [])) out.push(await resolveClip(seq, id));
  if (!out.length) throw new Error("Name at least one clip id, like V1.3.");
  return out;
}

// Walks every project item (bins included). Calls visit(item, binPath, folderOrNull).
async function walkProject(proj, visit) {
  const root = await proj.getRootItem();
  const go = async (folder, binPath) => {
    const items = (await folder.getItems()) || [];
    for (const it of items) {
      const sub = ppro.FolderItem.cast(it);
      const isBin = !!sub && isFolder(it);
      await visit(it, binPath, isBin ? sub : null);
      if (isBin) await go(sub, binPath ? `${binPath}/${it.name}` : it.name);
    }
  };
  await go(root, "");
}

function isFolder(item) {
  const types = ppro.Constants.ProjectItemType || {};
  if (item.type !== undefined && types.BIN !== undefined) return item.type === types.BIN || item.type === types.ROOT;
  // Older Premiere (before 27): a ClipProjectItem cast fails on bins.
  try {
    return !ppro.ClipProjectItem.cast(item);
  } catch {
    return true;
  }
}

async function itemId(item) {
  try {
    return String(await item.getId());
  } catch {
    return null;
  }
}

// Finds a project item by id, by name, or by "Bin/Sub/Name" path.
async function findProjectItem(proj, ref) {
  if (!ref) throw new Error("Name the project item (its id, name or bin path).");
  let found = null;
  const want = String(ref);
  await walkProject(proj, async (it, binPath, folder) => {
    if (found) return;
    const path = binPath ? `${binPath}/${it.name}` : it.name;
    if (it.name === want || path === want || (await itemId(it)) === want) found = folder || it;
  });
  if (!found) throw new Error(`No project item called "${ref}". Call get_project to see the bins and items.`);
  return found;
}

async function findBin(proj, binPath, create) {
  const root = await proj.getRootItem();
  if (!binPath) return root;
  let cur = root;
  for (const part of String(binPath).split("/").filter(Boolean)) {
    const items = (await cur.getItems()) || [];
    let next = null;
    for (const it of items) if (it.name === part && isFolder(it)) next = ppro.FolderItem.cast(it);
    if (!next) {
      if (!create) throw new Error(`No bin called "${binPath}".`);
      const p = proj;
      const parent = cur;
      execute(p, `create bin ${part}`, () => [parent.createBinAction(part, true)]);
      for (const it of (await cur.getItems()) || []) if (it.name === part && isFolder(it)) next = ppro.FolderItem.cast(it);
      if (!next) throw new Error(`Could not create the bin "${part}".`);
    }
    cur = next;
  }
  return cur;
}

module.exports = {
  ppro,
  TICKS_PER_SECOND,
  round,
  secOf,
  T,
  project,
  sequence,
  execute,
  track,
  trackCount,
  clipsOn,
  transitionsOn,
  parseClipId,
  clipIdOf,
  resolveClip,
  resolveClips,
  walkProject,
  isFolder,
  itemId,
  findProjectItem,
  findBin,
};
