const test = require("node:test");
const assert = require("node:assert/strict");
const { diffSnapshots, describe } = require("../src/diff");
const { clip, snap } = require("./helpers");

const types = (r) => r.changes.map((c) => c.type).sort();

test("first snapshot of a sequence has no changes", () => {
  assert.deepEqual(diffSnapshots(null, snap({})), { changes: [], first: true });
});

test("nothing changed", () => {
  const a = snap({ V1: [clip("V1", 0, 2)] });
  assert.deepEqual(diffSnapshots(a, structuredClone(a)).changes, []);
});

test("clip added and removed", () => {
  const a = snap({ V1: [clip("V1", 0, 2, { item: "a" })] });
  const b = snap({ V1: [clip("V1", 2, 5, { item: "b" })] });
  assert.deepEqual(types(diffSnapshots(a, b)), ["clip_added", "clip_removed"]);
});

test("tail trim and head trim", () => {
  const a = snap({ V1: [clip("V1", 0, 4, { in: 10 })] });
  const tail = snap({ V1: [clip("V1", 0, 3.5, { in: 10 })] });
  const r = diffSnapshots(a, tail).changes[0];
  assert.equal(r.type, "clip_trimmed");
  assert.equal(r.tail, 0.5);
  assert.equal(r.head, undefined);
  assert.equal(r.lengthChange, -0.5);
  const head = snap({ V1: [clip("V1", 0.4, 4, { in: 10.4 })] });
  const h = diffSnapshots(a, head).changes[0];
  assert.equal(h.type, "clip_trimmed");
  assert.equal(h.head, 0.4);
  assert.match(describe(h), /head in 0.4s/);
});

test("slip keeps place, changes source", () => {
  const a = snap({ V1: [clip("V1", 0, 4, { in: 10 })] });
  const b = snap({ V1: [clip("V1", 0, 4, { in: 11 })] });
  const r = diffSnapshots(a, b).changes;
  assert.equal(r[0].type, "clip_slipped");
  assert.equal(r[0].by, 1);
});

test("move along the track and to another track", () => {
  const a = snap({ V1: [clip("V1", 0, 2, { in: 5 })] });
  const b = snap({ V1: [clip("V1", 3, 5, { in: 5 })] });
  const r = diffSnapshots(a, b).changes;
  assert.equal(r[0].type, "clip_moved");
  assert.equal(r[0].by, 3);
  const c = snap({ V2: [clip("V2", 0, 2, { in: 5 })] });
  const r2 = diffSnapshots(a, c).changes;
  assert.equal(r2[0].type, "clip_moved");
  assert.equal(r2[0].fromTrack, "V1");
});

test("razor cut is one split, not a trim plus an add", () => {
  const a = snap({ V1: [clip("V1", 0, 6, { in: 20 })] });
  const b = snap({ V1: [clip("V1", 0, 2.5, { in: 20 }), clip("V1", 2.5, 6, { in: 22.5 })] });
  const r = diffSnapshots(a, b).changes;
  assert.equal(r.length, 1);
  assert.equal(r[0].type, "clip_split");
  assert.deepEqual(r[0].at, [2.5]);
});

test("ripple delete folds the shifted clips into one ripple change", () => {
  const a = snap({ V1: [clip("V1", 0, 2, { item: "a" }), clip("V1", 2, 4, { item: "b" }), clip("V1", 4, 6, { item: "c" }), clip("V1", 6, 8, { item: "d" })] });
  const b = snap({ V1: [clip("V1", 0, 2, { item: "a" }), clip("V1", 2, 4, { item: "c", in: 4 }), clip("V1", 4, 6, { item: "d", in: 6 })] });
  const r = diffSnapshots(a, b).changes;
  assert.deepEqual(r.map((c) => c.type).sort(), ["clip_removed", "ripple"]);
  const rip = r.find((c) => c.type === "ripple");
  assert.equal(rip.by, -2);
  assert.equal(rip.clips, 2);
});

test("linked audio that follows its video is folded in", () => {
  const a = snap({ V1: [clip("V1", 0, 4, { in: 10 })], A1: [clip("A1", 0, 4, { in: 10 })] });
  const b = snap({ V1: [clip("V1", 0, 3, { in: 10 })], A1: [clip("A1", 0, 3, { in: 10 })] });
  const r = diffSnapshots(a, b).changes;
  assert.equal(r.length, 1);
  assert.equal(r[0].withAudio, true);
});

test("J cut: only the audio moves its head, so it is reported on its own", () => {
  const a = snap({ V1: [clip("V1", 2, 4, { in: 10 })], A1: [clip("A1", 2, 4, { in: 10 })] });
  const b = snap({ V1: [clip("V1", 2, 4, { in: 10 })], A1: [clip("A1", 1.5, 4, { in: 9.5 })] });
  const r = diffSnapshots(a, b).changes;
  assert.equal(r.length, 1);
  assert.equal(r[0].clip.track, "A1");
  assert.equal(r[0].head, -0.5);
});

test("effects, settings, transitions, markers, track mute", () => {
  const a = snap(
    { V1: [clip("V1", 0, 4, { extra: { settings: { "AE.ADBE Motion": { Scale: 100 } } } })] },
    { markers: [{ start: 1, name: "a", comments: "" }] }
  );
  const b = snap(
    { V1: [clip("V1", 0, 4, { effects: ["AE.ADBE Lumetri"], extra: { settings: { "AE.ADBE Motion": { Scale: 112 } } } })] },
    { markers: [{ start: 1, name: "a", comments: "tighten" }, { start: 3, name: "b" }], transitions: { V1: [{ start: 3.5, end: 4, name: "AE.ADBE Cross Dissolve New" }] }, muted: ["A2"] }
  );
  const t = types(diffSnapshots(a, b));
  assert.deepEqual(t, ["effect_added", "marker_added", "marker_changed", "setting_changed", "track_muted", "transition_added"]);
  const s = diffSnapshots(a, b).changes.find((c) => c.type === "setting_changed");
  assert.equal(s.from, 100);
  assert.equal(s.to, 112);
});

test("different sequences are not compared", () => {
  const a = snap({ V1: [clip("V1", 0, 2)] });
  const b = structuredClone(a);
  b.sequence.id = "seq-2";
  assert.equal(diffSnapshots(a, b).first, true);
});
