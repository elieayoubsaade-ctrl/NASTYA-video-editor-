// Builds snapshots like the Premiere panel sends, for tests.
let n = 0;
function clip(track, start, end, opts = {}) {
  const item = opts.item || "item-a";
  const inP = opts.in ?? start;
  return { id: opts.id || `${track}.${++n}`, name: opts.name || `${item}.mp4`, itemName: opts.name || `${item}.mp4`, start, end, in: inP, out: opts.out ?? inP + (end - start), item, effects: opts.effects || [], ...(opts.extra || {}) };
}
function snap(tracks, extra = {}) {
  const ids = new Set(Object.keys(tracks));
  for (const t of ["V1", "V2", "A1", "A2"]) ids.add(t);
  return {
    project: { name: "Test", path: "/x/Test.prproj" },
    sequence: { id: "seq-1", name: "Post 4", width: 1080, height: 1920, fps: 25, duration: extra.duration ?? 30 },
    playhead: 0,
    tracks: [...ids].sort((a, b) => (a[0] === b[0] ? a.localeCompare(b) : a[0] === "V" ? -1 : 1)).map((id) => ({ id, clips: tracks[id] || [], ...(extra.transitions && extra.transitions[id] ? { transitions: extra.transitions[id] } : {}), ...(extra.muted && extra.muted.includes(id) ? { muted: true } : {}) })),
    markers: extra.markers || [],
  };
}
module.exports = { clip, snap };
