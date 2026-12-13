// Runs the panel's real code (snapshot, actions, recorder) against the fake Premiere in fake-premiere.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");
const { api, makeProject } = require("./fake-premiere");

const uxpFake = { host: { version: "27.0.0" }, entrypoints: { setup() {} }, storage: {} };
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === "premierepro") return api;
  if (req === "uxp") return uxpFake;
  return origLoad.call(this, req, ...rest);
};
const cmd = require("../src/commands.js");
const { snapshot } = require("../src/snapshot.js");
const { createRecorder } = require("../src/recorder.js");

const clipsOf = (tl, id) => tl.tracks.find((t) => t.id === id).clips.map((c) => [c.name, c.start, c.end, c.in, c.out]);

test("timeline snapshot reads tracks, clips, media, effects and selected clip settings", async () => {
  const { seq } = makeProject();
  seq.selection = [seq.v[0].items[0]];
  const tl = await cmd.get_timeline({});
  assert.equal(tl.sequence.name, "Post 4");
  assert.equal(tl.sequence.fps, 25);
  assert.deepEqual(clipsOf(tl, "V1"), [
    ["beach.mp4", 0, 4, 10, 14],
    ["smile.mp4", 4, 7, 0, 3],
  ]);
  const c = tl.tracks[0].clips[0];
  assert.equal(c.id, "V1.1");
  assert.equal(c.media, "/media/beach.mp4");
  assert.deepEqual(c.effects, []);
  assert.equal(c.selected, true);
  assert.equal(c.settings["AE.ADBE Motion"].Scale, 100);
  assert.equal(tl.tracks[0].clips[1].settings, undefined);
});

test("trim the tail with linked audio, as one undo step named for Claude", async () => {
  makeProject();
  const r = await cmd.trim_clip({ clipId: "V1.1", trimTail: 1 });
  assert.deepEqual(clipsOf(r.timeline, "V1")[0], ["beach.mp4", 0, 3, 10, 13]);
  assert.deepEqual(clipsOf(r.timeline, "A1")[0], ["beach.mp4", 0, 3, 10, 13]);
  const tx = api.__transactions.at(-1);
  assert.equal(tx.label, "Claude: trim V1.1");
  assert.equal(tx.actions.length, 2);
});

test("ripple trim of the head pulls everything after it left", async () => {
  makeProject();
  const r = await cmd.trim_clip({ clipId: "V1.1", trimHead: 1, ripple: true });
  assert.deepEqual(clipsOf(r.timeline, "V1"), [
    ["beach.mp4", 0, 3, 11, 14],
    ["smile.mp4", 3, 6, 0, 3],
  ]);
  assert.deepEqual(clipsOf(r.timeline, "A1")[1], ["smile.mp4", 3, 6, 0, 3]);
});

test("split cuts video and linked audio at the right source frame, keeps effects", async () => {
  const { beach } = makeProject();
  await cmd.add_effect({ clipIds: "V1.1", effect: "AE.ADBE Gaussian Blur 2", settings: { Blurriness: 12 } });
  const r = await cmd.split_clip({ clipId: "V1.1", at: 1.5 });
  assert.deepEqual(clipsOf(r.timeline, "V1"), [
    ["beach.mp4", 0, 1.5, 10, 11.5],
    ["beach.mp4", 1.5, 4, 11.5, 14],
    ["smile.mp4", 4, 7, 0, 3],
  ]);
  assert.deepEqual(clipsOf(r.timeline, "A1").slice(0, 2), [
    ["beach.mp4", 0, 1.5, 10, 11.5],
    ["beach.mp4", 1.5, 4, 11.5, 14],
  ]);
  assert.deepEqual(r.timeline.tracks[0].clips[1].effects, ["AE.ADBE Gaussian Blur 2"]);
  assert.deepEqual([beach.inPoint.seconds, beach.outPoint.seconds], [0, 60], "the project item's in/out are put back");
  const second = await cmd.get_clip({ clipId: "V1.2" });
  const blur = second.components.find((c) => c.matchName === "AE.ADBE Gaussian Blur 2");
  assert.equal(blur.params.Blurriness, 12);
});

test("split refuses a time outside the clip", async () => {
  makeProject();
  await assert.rejects(cmd.split_clip({ clipId: "V1.1", at: 5 }), /not inside V1.1/);
});

test("ripple delete removes the clip and its audio, and closes the gap", async () => {
  makeProject();
  const r = await cmd.remove_clips({ clipIds: ["V1.1"], ripple: true });
  assert.deepEqual(clipsOf(r.timeline, "V1"), [["smile.mp4", 0, 3, 0, 3]]);
  assert.deepEqual(clipsOf(r.timeline, "A1"), [["smile.mp4", 0, 3, 0, 3]]);
});

test("move by seconds, close gaps, add from the project with a source range", async () => {
  makeProject();
  let r = await cmd.move_clips({ clipIds: "V1.2", by: 2 });
  assert.deepEqual(clipsOf(r.timeline, "V1")[1], ["smile.mp4", 6, 9, 0, 3]);
  assert.deepEqual(clipsOf(r.timeline, "A1")[1], ["smile.mp4", 6, 9, 0, 3]);
  r = await cmd.close_gaps({ track: "V1" });
  assert.deepEqual(clipsOf(r.timeline, "V1")[1], ["smile.mp4", 4, 7, 0, 3]);
  r = await cmd.add_clip({ item: "Footage/smile.mp4", at: 7, sourceIn: 20, sourceOut: 22.5 });
  assert.deepEqual(clipsOf(r.timeline, "V1")[2], ["smile.mp4", 7, 9.5, 20, 22.5]);
});

test("effects settings and keyframes, transitions, markers, track mute, frame export", async () => {
  const { seq } = makeProject();
  await cmd.set_effect({ clipIds: "V1.1", effect: "Motion", settings: { Scale: 115, Position: [500, 900] } });
  let c = await cmd.get_clip({ clipId: "V1.1" });
  assert.equal(c.components.find((x) => x.matchName === "AE.ADBE Motion").params.Scale, 115);
  await cmd.set_effect({ clipIds: "V1.1", effect: "Opacity", keyframes: [{ at: 1, settings: { Opacity: 0 } }, { at: 2, settings: { Opacity: 100 } }] });
  c = await cmd.get_clip({ clipId: "V1.1" });
  assert.deepEqual(c.components.find((x) => x.matchName === "AE.ADBE Opacity").params.Opacity, { keyframed: true, start: 100, keyframes: 2 });
  await assert.rejects(cmd.set_effect({ clipIds: "V1.1", effect: "Motion", settings: { Zoom: 1 } }), /has: Scale, Position/);
  let r = await cmd.add_transition({ clipIds: "V1.1", duration: 0.5 });
  assert.equal(r.timeline.tracks[0].transitions[0].name, "AE.ADBE Cross Dissolve New");
  await cmd.markers({ op: "add", at: 2, name: "tighten", comments: "too slow" });
  assert.equal((await snapshot(seq)).markers[0].comments, "too slow");
  await cmd.set_track({ track: "A1", muted: true });
  assert.equal((await snapshot(seq)).tracks.find((t) => t.id === "A1").muted, true);
  const f = await cmd.export_frame({ at: 1.5, folder: "/tmp/frames", fileName: "x.png" });
  assert.equal(f.at, 1.5);
  assert.equal(api.__lastFrame.folder, "/tmp/frames/");
});

test("project: list items, create bin, move, import, run_script", async () => {
  makeProject();
  const p = await cmd.get_project({});
  assert.deepEqual(p.items.map((i) => `${i.bin}|${i.name}|${i.kind}`), ["/|Footage|bin", "Footage|beach.mp4|clip", "Footage|smile.mp4|clip"]);
  await cmd.organize_project({ op: "move", items: ["beach.mp4"], bin: "Selects" });
  const p2 = await cmd.get_project({});
  assert.ok(p2.items.some((i) => i.bin === "Selects" && i.name === "beach.mp4"));
  const imp = await cmd.import_media({ paths: ["/media/new.mov"], bin: "Footage/Day 2" });
  assert.equal(imp.added[0].name, "new.mov");
  const out = await cmd.run_script({ code: "const p = await ppro.Project.getActiveProject(); return (await p.getSequences()).map(s => s.name);" });
  assert.deepEqual(out.result, ["Post 4"]);
});

test("clip ids that do not exist give a clear message", async () => {
  makeProject();
  await assert.rejects(cmd.trim_clip({ clipId: "V1.9", trimTail: 1 }), /no clip V1.9/);
  await assert.rejects(cmd.trim_clip({ clipId: "clip 3", trimTail: 1 }), /not a clip id/);
});

test("recorder: her changes are 'editor', changes inside a Claude command are 'agent'", async () => {
  const { seq } = makeProject();
  const sent = [];
  const rec = createRecorder({ send: (m) => sent.push(m) });
  await rec.aroundAgent(async () => {});
  assert.equal(sent.length, 1, "first snapshot");
  assert.equal(sent[0].source, "editor");
  // She trims by hand.
  seq.v[0].items[1].end = 6.5;
  seq.v[0].items[1].outP = 2.5;
  await rec.aroundAgent(() => cmd.trim_clip({ clipId: "V1.1", trimTail: 1 }));
  assert.deepEqual(sent.map((m) => m.source), ["editor", "editor", "agent"]);
  assert.equal(sent[2].snapshot.tracks[0].clips[0].end, 3);
  // Nothing changed: nothing sent.
  await rec.aroundAgent(async () => {});
  assert.equal(sent.length, 3);
  rec.stop();
});
