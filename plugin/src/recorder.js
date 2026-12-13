// The edit recorder: notices when the timeline changes and sends a snapshot to the connector, which works out what
// changed (cut, trim, move, effect...) and writes it to the edit log on this computer.
//
// Premiere has no single "timeline edited" event, so we listen to the ones it has (track changed, project dirty,
// selection, effect dropped, sequence switched) and also check every few seconds. Snapshots are skipped when
// nothing could have changed, and the check slows down by itself on very big timelines so editing stays smooth.

const h = require("./ppro.js");
const { ppro } = h;
const { snapshot } = require("./snapshot.js");

const QUIET_MS = 900; // wait this long after the last event before taking a snapshot
const BASE_POLL_MS = 4000;
const MAX_POLL_MS = 30000;

function createRecorder({ send, onStatus }) {
  let enabled = true;
  let timer = null;
  let poll = null;
  let pollMs = BASE_POLL_MS;
  let busy = false;
  let pending = false;
  let agentDepth = 0; // > 0 while Claude's command is running
  let lastJson = "";
  let lastSeqId = null;
  let changes = 0;
  const hooked = new Set();

  const status = (extra) => onStatus && onStatus({ enabled, pollMs, changes, ...extra });

  function schedule(reason) {
    if (!enabled || agentDepth > 0) return;
    pending = reason || pending || "event";
    clearTimeout(timer);
    timer = setTimeout(() => take("editor", pending), QUIET_MS);
  }

  async function take(source, reason) {
    if (busy) {
      pending = reason;
      return;
    }
    busy = true;
    pending = false;
    try {
      const proj = await ppro.Project.getActiveProject();
      const seq = proj && (await proj.getActiveSequence());
      if (!seq) return;
      const id = seq.guid.toString();
      if (id !== lastSeqId) {
        lastSeqId = id;
        await hookSequence(seq);
      }
      const snap = await snapshot(seq, { params: true });
      // Adapt: keep the recorder's share of Premiere's time small on big timelines.
      pollMs = Math.min(MAX_POLL_MS, Math.max(BASE_POLL_MS, snap.tookMs * 20));
      const { tookMs, playhead, ...comparable } = snap;
      const json = JSON.stringify(comparable);
      if (json === lastJson) return;
      lastJson = json;
      changes++;
      send({ type: "snapshot", source, reason, at: new Date().toISOString(), snapshot: snap });
      status({ last: new Date().toLocaleTimeString(), tookMs });
    } catch (e) {
      status({ error: String(e && e.message ? e.message : e) });
    } finally {
      busy = false;
      if (pending) schedule(pending);
    }
  }

  async function hookSequence(seq) {
    const key = seq.guid.toString();
    if (hooked.has(key)) return;
    hooked.add(key);
    const E = ppro.Constants;
    const on = (target, name, why) => {
      try {
        if (name) ppro.EventManager.addEventListener(target, name, () => schedule(why));
      } catch {
        /* event not available in this Premiere version */
      }
    };
    on(seq, E.SequenceEvent && E.SequenceEvent.SELECTION_CHANGED, "selection");
    const vn = await seq.getVideoTrackCount();
    for (let i = 0; i < vn; i++) on(await seq.getVideoTrack(i), E.VideoTrackEvent && E.VideoTrackEvent.TRACK_CHANGED, "track");
    const an = await seq.getAudioTrackCount();
    for (let i = 0; i < an; i++) on(await seq.getAudioTrack(i), E.AudioTrackEvent && E.AudioTrackEvent.TRACK_CHANGED, "track");
  }

  function start() {
    const E = ppro.Constants;
    const g = (name, why) => {
      try {
        if (name) ppro.EventManager.addGlobalEventListener(name, () => schedule(why));
      } catch {
        /* not available */
      }
    };
    g(E.ProjectEvent && E.ProjectEvent.DIRTY, "project");
    g(E.SequenceEvent && E.SequenceEvent.ACTIVATED, "sequence");
    g(E.OperationCompleteEvent && E.OperationCompleteEvent.EFFECT_DROP_COMPLETE, "effect");
    g(E.OperationCompleteEvent && E.OperationCompleteEvent.IMPORT_MEDIA_COMPLETE, "import");
    g(E.OperationCompleteEvent && E.OperationCompleteEvent.EXPORT_MEDIA_COMPLETE, "export");
    const loop = () => {
      poll = setTimeout(async () => {
        if (enabled && agentDepth === 0 && !busy) await take("editor", "check");
        loop();
      }, pollMs);
    };
    loop();
    schedule("start");
  }

  return {
    start,
    setEnabled(v) {
      enabled = !!v;
      status();
      if (enabled) schedule("resume");
    },
    get enabled() {
      return enabled;
    },
    // Wrap a Claude command: changes it makes are recorded as Claude's, not the editor's.
    async aroundAgent(fn) {
      if (enabled && agentDepth === 0) {
        clearTimeout(timer);
        await take("editor", "before-claude"); // anything she did just before stays hers
      }
      agentDepth++;
      try {
        return await fn();
      } finally {
        agentDepth--;
        if (enabled && agentDepth === 0) await take("agent", "claude");
      }
    },
    stop() {
      clearTimeout(timer);
      clearTimeout(poll);
    },
  };
}

module.exports = { createRecorder };
