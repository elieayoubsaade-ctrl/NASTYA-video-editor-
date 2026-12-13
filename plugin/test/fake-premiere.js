// A small in-memory stand-in for Premiere's UXP API (require("premierepro")), with the same method names and the
// same "create an action, run it in a transaction" pattern. It lets the panel's code run in Node tests.
// It is NOT Premiere: it only checks that the panel calls the API the way the docs describe and that the edit
// logic (trim, move, split, ripple...) does the right thing on a simple model of a timeline.

const TPS = 254016000000;
const r6 = (n) => Math.round(n * 1e6) / 1e6;

class TickTime {
  constructor(s) {
    this.seconds = r6(s);
    this.ticksNumber = Math.round(s * TPS);
    this.ticks = String(this.ticksNumber);
  }
  static createWithSeconds(s) {
    return new TickTime(Number(s));
  }
  static createWithTicks(t) {
    return new TickTime(Number(t) / TPS);
  }
  add(o) {
    return new TickTime(this.seconds + o.seconds);
  }
  subtract(o) {
    return new TickTime(this.seconds - o.seconds);
  }
  multiply(f) {
    return new TickTime(this.seconds * f);
  }
  alignToNearestFrame() {
    return this;
  }
}
TickTime.TIME_ZERO = new TickTime(0);

const transactions = [];
let inLock = false;
const act = (label, fn) => ({ __action: true, label, run: fn });

class Param {
  constructor(name, value) {
    this.displayName = name;
    this.value = value;
    this.keys = [];
    this.varying = false;
  }
  createKeyframe(v) {
    return { value: { value: v }, position: TickTime.TIME_ZERO };
  }
  createSetValueAction(k) {
    return act("setValue", () => (this.value = k.value.value));
  }
  createSetTimeVaryingAction(v) {
    return act("timeVarying", () => (this.varying = v));
  }
  createAddKeyframeAction(k) {
    return act("addKeyframe", () => this.keys.push(k));
  }
  async isTimeVarying() {
    return this.varying;
  }
  async getStartValue() {
    return { value: { value: this.value } };
  }
  async getKeyframeListAsTickTimes() {
    return this.keys.map((k) => k.position);
  }
}

class Component {
  constructor(matchName, displayName, params = {}) {
    this.matchName = matchName;
    this.displayName = displayName || matchName;
    this.params = Object.entries(params).map(([k, v]) => new Param(k, v));
  }
  async getMatchName() {
    return this.matchName;
  }
  async getDisplayName() {
    return this.displayName;
  }
  getParamCount() {
    return this.params.length;
  }
  getParam(i) {
    return this.params[i];
  }
}

class Chain {
  constructor(list) {
    this.list = list;
  }
  getComponentCount() {
    return this.list.length;
  }
  getComponentAtIndex(i) {
    return this.list[i];
  }
  createAppendComponentAction(c) {
    return act("append", () => this.list.push(c));
  }
  createRemoveComponentAction(c) {
    return act("remove", () => (this.list = this.list.filter((x) => x !== c)));
  }
}

let projItemSeq = 0;
class ProjectItem {
  constructor(name, media, durationSec) {
    this.name = name;
    this.media = media;
    this.duration = durationSec;
    this.id = `pi-${++projItemSeq}`;
    this.inPoint = null;
    this.outPoint = null;
    this.parent = null;
    this.labels = 0;
  }
  async getId() {
    return this.id;
  }
  async getMediaFilePath() {
    return this.media;
  }
  async isSequence() {
    return false;
  }
  async isOffline() {
    return false;
  }
  async getInPoint() {
    return this.inPoint || new TickTime(0);
  }
  async getOutPoint() {
    return this.outPoint || new TickTime(this.duration);
  }
  async getParentBin() {
    return this.parent;
  }
  createSetInOutPointsAction(i, o) {
    return act("inout", () => {
      this.inPoint = i;
      this.outPoint = o;
    });
  }
  createClearInOutPointsAction() {
    return act("clearinout", () => {
      this.inPoint = null;
      this.outPoint = null;
    });
  }
  createSetNameAction(n) {
    return act("name", () => (this.name = n));
  }
  createSetColorLabelAction(i) {
    return act("label", () => (this.labels = i));
  }
}

class Folder {
  constructor(name) {
    this.name = name;
    this.items = [];
    this.isBin = true;
    this.type = "BIN";
  }
  async getItems() {
    return this.items;
  }
  async getId() {
    return `bin-${this.name}`;
  }
  createBinAction(name) {
    return act("bin", () => {
      const f = new Folder(name);
      f.parent = this;
      this.items.push(f);
    });
  }
  createMoveItemAction(item, to) {
    return act("move", () => {
      this.items = this.items.filter((x) => x !== item);
      to.items.push(item);
      item.parent = to;
    });
  }
}

class TrackItem {
  constructor(track, projItem, start, end, inP) {
    this.track = track;
    this.projItem = projItem;
    this.start = r6(start);
    this.end = r6(end);
    this.inP = r6(inP);
    this.outP = r6(inP + (end - start));
    this.disabled = false;
    this.name = projItem.name;
    this.speed = 1;
    const video = track.kind === "V";
    this.chain = new Chain(video ? [new Component("AE.ADBE Opacity", "Opacity", { Opacity: 100 }), new Component("AE.ADBE Motion", "Motion", { Scale: 100, Position: { x: 540, y: 960 } })] : [new Component("audio.ADBE Audio Volume", "Volume", { Level: 0 })]);
    this.transitions = {};
  }
  async getStartTime() {
    return new TickTime(this.start);
  }
  async getEndTime() {
    return new TickTime(this.end);
  }
  async getInPoint() {
    return new TickTime(this.inP);
  }
  async getOutPoint() {
    return new TickTime(this.outP);
  }
  async getDuration() {
    return new TickTime(this.end - this.start);
  }
  async getName() {
    return this.name;
  }
  async getProjectItem() {
    return this.projItem;
  }
  async getSpeed() {
    return this.speed;
  }
  async isSpeedReversed() {
    return false;
  }
  async isDisabled() {
    return this.disabled;
  }
  async isAdjustmentLayer() {
    return false;
  }
  async getComponentChain() {
    return this.chain;
  }
  async getMatchName() {
    return "clip";
  }
  createSetStartAction(t) {
    return act("setStart", () => {
      this.inP = r6(this.inP + (t.seconds - this.start));
      this.start = t.seconds;
    });
  }
  createSetEndAction(t) {
    return act("setEnd", () => {
      this.outP = r6(this.outP + (t.seconds - this.end));
      this.end = t.seconds;
    });
  }
  createSetInPointAction(t) {
    return act("setIn", () => (this.inP = t.seconds));
  }
  createSetOutPointAction(t) {
    return act("setOut", () => (this.outP = t.seconds));
  }
  createMoveAction(t) {
    return act("move", () => {
      this.start = r6(this.start + t.seconds);
      this.end = r6(this.end + t.seconds);
    });
  }
  createSetDisabledAction(v) {
    return act("disable", () => (this.disabled = v));
  }
  createSetNameAction(n) {
    return act("name", () => (this.name = n));
  }
  createAddVideoTransitionAction(tr, opts) {
    return act("transition", () => (this.transitions[opts && opts.start ? "start" : "end"] = { name: tr.name, dur: opts && opts.duration ? opts.duration.seconds : 1 }));
  }
  createRemoveVideoTransitionAction(pos) {
    return act("rmtransition", () => delete this.transitions[pos === 0 ? "start" : "end"]);
  }
}

class Track {
  constructor(seq, kind, index) {
    this.seq = seq;
    this.kind = kind;
    this.index = index;
    this.items = [];
    this.muted = false;
    this.name = `${kind === "V" ? "Video" : "Audio"} ${index + 1}`;
  }
  async getTrackItems(type) {
    if (type === 1) return this.items.slice();
    if (type === 2) {
      const out = [];
      for (const it of this.items)
        for (const [pos, t] of Object.entries(it.transitions)) {
          const s = pos === "end" ? it.end - t.dur / 2 : it.start - t.dur / 2;
          out.push({ getStartTime: async () => new TickTime(s), getEndTime: async () => new TickTime(s + t.dur), getMatchName: async () => t.name });
        }
      return out;
    }
    return [];
  }
  async isMuted() {
    return this.muted;
  }
  async setMute(v) {
    this.muted = v;
    return true;
  }
  createSetNameAction(n) {
    return act("trackname", () => (this.name = n));
  }
  // Overwrite: clear [s,e) on this track (trimming or splitting what is there), then place.
  clear(s, e, except) {
    const next = [];
    for (const it of this.items) {
      if (it === except || it.end <= s + 1e-9 || it.start >= e - 1e-9) {
        next.push(it);
        continue;
      }
      if (it.start < s && it.end > e) {
        const tail = new TrackItem(this, it.projItem, e, it.end, it.inP + (e - it.start));
        it.outP = r6(it.inP + (s - it.start));
        it.end = s;
        next.push(it, tail);
      } else if (it.start < s) {
        it.outP = r6(it.inP + (s - it.start));
        it.end = s;
        next.push(it);
      } else if (it.end > e) {
        it.inP = r6(it.inP + (e - it.start));
        it.start = e;
        next.push(it);
      }
    }
    this.items = next;
  }
}

class Markers {
  constructor() {
    this.list = [];
  }
  static async getMarkers(owner) {
    return owner.markers;
  }
  async getMarkers() {
    return this.list;
  }
  createAddMarkerAction(name, type, start, dur, comments) {
    return act("marker", () =>
      this.list.push({
        name,
        type,
        start,
        dur,
        comments,
        color: 0,
        getStart: async function () {
          return this.start;
        },
        getDuration: async function () {
          return this.dur;
        },
        getName: async function () {
          return this.name;
        },
        getComments: async function () {
          return this.comments;
        },
        getColorIndex: async function () {
          return this.color;
        },
        getType: async function () {
          return this.type;
        },
        createSetColorByIndexAction(i) {
          return act("mcolor", () => (this.color = i));
        },
      })
    );
  }
  createRemoveMarkerAction(m) {
    return act("rmmarker", () => (this.list = this.list.filter((x) => x !== m)));
  }
}

class Sequence {
  constructor(name, v = 3, a = 3) {
    this.name = name;
    this.guid = { toString: () => `guid-${name}` };
    this.v = Array.from({ length: v }, (_, i) => new Track(this, "V", i));
    this.a = Array.from({ length: a }, (_, i) => new Track(this, "A", i));
    this.player = 0;
    this.markers = new Markers();
    this.selection = [];
    this.inP = 0;
    this.outP = 0;
  }
  async getVideoTrackCount() {
    return this.v.length;
  }
  async getAudioTrackCount() {
    return this.a.length;
  }
  async getVideoTrack(i) {
    return this.v[i];
  }
  async getAudioTrack(i) {
    return this.a[i];
  }
  async getFrameSize() {
    return { width: 1080, height: 1920 };
  }
  async getTimebase() {
    return String(TPS / 25);
  }
  async getEndTime() {
    return new TickTime(Math.max(0, ...[...this.v, ...this.a].flatMap((t) => t.items.map((i) => i.end))));
  }
  async getPlayerPosition() {
    return new TickTime(this.player);
  }
  async setPlayerPosition(t) {
    this.player = t.seconds;
    return true;
  }
  async getInPoint() {
    return new TickTime(this.inP);
  }
  async getOutPoint() {
    return new TickTime(this.outP);
  }
  createSetInPointAction(t) {
    return act("seqIn", () => (this.inP = t.seconds));
  }
  createSetOutPointAction(t) {
    return act("seqOut", () => (this.outP = t.seconds));
  }
  async getSelection() {
    const sel = new TrackItemSelection();
    sel.items = this.selection.slice();
    return sel;
  }
  setSelection(sel) {
    this.selection = sel.items.slice();
    return true;
  }
  async clearSelection() {
    this.selection = [];
    return true;
  }
  async getSettings() {
    return { getVideoFrameRate: () => ({ value: 25 }) };
  }
  allTracks() {
    return [...this.v, ...this.a];
  }
}

class TrackItemSelection {
  constructor() {
    this.items = [];
  }
  static createEmptySelection(cb) {
    const s = new TrackItemSelection();
    cb(s);
    return true;
  }
  addItem(it) {
    this.items.push(it);
    return true;
  }
  async getTrackItems() {
    return this.items;
  }
}

class SequenceEditor {
  constructor(seq) {
    this.seq = seq;
  }
  static getEditor(seq) {
    return new SequenceEditor(seq);
  }
  place(projItem, at, v, a, insert) {
    const s = at.seconds;
    const inP = projItem.inPoint ? projItem.inPoint.seconds : 0;
    const outP = projItem.outPoint ? projItem.outPoint.seconds : projItem.duration;
    const len = outP - inP;
    for (const [tracks, idx] of [
      [this.seq.v, v],
      [this.seq.a, a],
    ]) {
      const trk = tracks[idx];
      if (insert) {
        if (trk === this.seq.v[v]) for (const t of this.seq.allTracks()) for (const it of t.items) if (it.start >= s - 1e-9) { it.start += len; it.end += len; }
      } else trk.clear(s, s + len);
      trk.items.push(new TrackItem(trk, projItem, s, s + len, inP));
    }
  }
  createOverwriteItemAction(projItem, at, v, a) {
    return act("overwrite", () => this.place(projItem, at, v, a, false));
  }
  createInsertProjectItemAction(projItem, at, v, a) {
    return act("insert", () => this.place(projItem, at, v, a, true));
  }
  createRemoveItemsAction(sel, ripple) {
    return act("remove", () => {
      for (const it of sel.items) {
        const t = it.track;
        t.items = t.items.filter((x) => x !== it);
        if (ripple) for (const o of t.items) if (o.start >= it.end - 1e-9) { o.start = r6(o.start - (it.end - it.start)); o.end = r6(o.end - (it.end - it.start)); }
      }
    });
  }
  createCloneTrackItemAction(it, offset, vOff, aOff) {
    return act("clone", () => {
      const tracks = it.track.kind === "V" ? this.seq.v : this.seq.a;
      const trk = tracks[it.track.index + (it.track.kind === "V" ? vOff : aOff)];
      const s = it.start + offset.seconds;
      trk.clear(s, s + (it.end - it.start));
      const c = new TrackItem(trk, it.projItem, s, s + (it.end - it.start), it.inP);
      trk.items.push(c);
    });
  }
}

class Project {
  constructor() {
    this.name = "Test Project";
    this.path = "/tmp/Test.prproj";
    this.guid = { toString: () => "project-1" };
    this.root = new Folder("root");
    this.root.type = "ROOT";
    this.sequences = [];
    this.active = null;
    this.saved = 0;
  }
  static async getActiveProject() {
    return api.__project;
  }
  async getRootItem() {
    return this.root;
  }
  async getActiveSequence() {
    return this.active;
  }
  async setActiveSequence(s) {
    this.active = s;
    return true;
  }
  async openSequence() {
    return true;
  }
  async getSequences() {
    return this.sequences;
  }
  async getSequence(guid) {
    return this.sequences.find((s) => s.guid.toString() === guid.toString()) || null;
  }
  async createSequence(name) {
    const s = new Sequence(name);
    this.sequences.push(s);
    return s;
  }
  async importFiles(paths, _ui, bin) {
    for (const p of paths) bin.items.push(new ProjectItem(p.split("/").pop(), p, 30));
    return true;
  }
  async save() {
    this.saved++;
    return true;
  }
  lockedAccess(fn) {
    inLock = true;
    try {
      fn();
    } finally {
      inLock = false;
    }
  }
  executeTransaction(fn, label) {
    if (!inLock) throw new Error("executeTransaction outside lockedAccess");
    const actions = [];
    fn({ addAction: (a) => (a && a.__action ? actions.push(a) : (() => { throw new Error("not an action"); })()) });
    for (const a of actions) a.run();
    transactions.push({ label, actions: actions.map((a) => a.label) });
    return true;
  }
}

const api = {
  __project: null,
  __transactions: transactions,
  TickTime,
  Project,
  Sequence,
  SequenceEditor,
  TrackItemSelection,
  Markers,
  Marker: { MARKER_TYPE_COMMENT: "Comment", MARKER_TYPE_CHAPTER: "Chapter" },
  Guid: { fromString: (s) => ({ toString: () => s }) },
  FolderItem: { cast: (x) => (x && x.isBin ? x : null) },
  ClipProjectItem: { cast: (x) => (x && !x.isBin ? x : null) },
  Constants: {
    TrackItemType: { EMPTY: 0, CLIP: 1, TRANSITION: 2 },
    MediaType: { ANY: 0, VIDEO: 1, AUDIO: 2 },
    TransitionPosition: { START: 0, END: 1 },
    ExportType: { IMMEDIATELY: 0, QUEUE_TO_AME: 1, QUEUE_TO_APP: 2 },
    ProjectItemType: { ROOT: "ROOT", BIN: "BIN", CLIP: "CLIP" },
    SequenceEvent: { ACTIVATED: "seqActivated", SELECTION_CHANGED: "selection" },
    ProjectEvent: { DIRTY: "dirty" },
    VideoTrackEvent: { TRACK_CHANGED: "vtrack" },
    AudioTrackEvent: { TRACK_CHANGED: "atrack" },
    OperationCompleteEvent: {},
  },
  EventManager: { listeners: [], addEventListener(t, n, f) { this.listeners.push({ t, n, f }); }, addGlobalEventListener(n, f) { this.listeners.push({ n, f }); } },
  VideoFilterFactory: {
    async createComponent(m) {
      return new Component(m, m.replace(/^AE\.ADBE /, ""), m.includes("Blur") ? { Blurriness: 0 } : {});
    },
    async getMatchNames() {
      return ["AE.ADBE Gaussian Blur 2", "AE.ADBE Lumetri"];
    },
    async getDisplayNames() {
      return ["Gaussian Blur", "Lumetri Color"];
    },
  },
  TransitionFactory: {
    async createVideoTransition(name) {
      return { name };
    },
    async getVideoTransitionMatchNames() {
      return ["AE.ADBE Cross Dissolve New"];
    },
  },
  AddTransitionOptions: class {
    setApplyToStart(v) {
      this.start = v;
    }
    setDuration(t) {
      this.duration = t;
    }
    setTransitionAlignment(a) {
      this.alignment = a;
    }
  },
  Exporter: {
    async exportSequenceFrame(seq, t, name, folder) {
      api.__lastFrame = { at: t.seconds, name, folder };
      return true;
    },
  },
  PointF: class {
    constructor(x, y) {
      this.x = x;
      this.y = y;
    }
  },
  Color: class {},
};

function makeProject() {
  const p = new Project();
  const beach = new ProjectItem("beach.mp4", "/media/beach.mp4", 60);
  const smile = new ProjectItem("smile.mp4", "/media/smile.mp4", 30);
  const footage = new Folder("Footage");
  footage.items.push(beach, smile);
  beach.parent = footage;
  smile.parent = footage;
  p.root.items.push(footage);
  const seq = new Sequence("Post 4");
  p.sequences.push(seq);
  p.active = seq;
  // V1: beach 0-4 (src 10-14), smile 4-7 (src 0-3); A1 linked audio for both.
  for (const [item, s, e, i] of [
    [beach, 0, 4, 10],
    [smile, 4, 7, 0],
  ]) {
    seq.v[0].items.push(new TrackItem(seq.v[0], item, s, e, i));
    seq.a[0].items.push(new TrackItem(seq.a[0], item, s, e, i));
  }
  api.__project = p;
  transactions.length = 0;
  return { project: p, seq, beach, smile };
}

module.exports = { api, makeProject, TickTime };
