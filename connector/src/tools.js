// The tools Claude sees. Premiere tools are passed to the panel inside Premiere; style tools work on the files on
// this computer. Every Premiere tool call is written to the edit log as a "claude_action".
const fs = require("fs");
const path = require("path");
const { z } = require("zod");
const paths = require("./paths");
const { EditLog } = require("./editlog");
const { styleReport, readGuide, saveGuide } = require("./style");

const clipIds = z.union([z.string(), z.array(z.string())]).describe('Clip id(s) from get_timeline, like "V1.3" (video track 1, 3rd clip) or ["V1.2","V1.4"].');
const seqId = z.string().optional().describe("Sequence id from get_project. Leave out for the sequence open in the timeline.");
const sec = (what) => z.number().describe(what);
const linked = z.boolean().optional().describe("Also apply to the clip's linked audio (default true).");

// name -> { description, schema, action (panel action) or run (local), readOnly }
const PREMIERE_TOOLS = {
  premiere_status: { action: "status", readOnly: true, description: "Is Premiere connected? Which project and sequence are open, which Premiere version.", schema: {} },
  get_project: {
    action: "get_project",
    readOnly: true,
    description: "The open project: its sequences (with ids) and every bin and item (clips, media paths, offline media).",
    schema: { limit: z.number().int().optional().describe("Max items to list (default 500).") },
  },
  get_timeline: {
    action: "get_timeline",
    readOnly: true,
    description:
      "The whole timeline of a sequence: every track and clip (id, timeline start/end, source in/out, media, effects, speed, disabled), transitions, markers, playhead, in/out, size and fps. Settings of effects are included for selected clips, or all clips with withSettings. Clip ids change after edits: use the latest ones.",
    schema: { sequenceId: seqId, withSettings: z.boolean().optional().describe("Read effect settings of every clip (slower on long timelines).") },
  },
  get_clip_details: {
    action: "get_clip",
    readOnly: true,
    description: "One clip in full: all its effects (including Motion, Opacity, Volume) with every setting and keyframe count.",
    schema: { sequenceId: seqId, clipId: z.string() },
  },
  list_available: {
    action: "list_available",
    readOnly: true,
    description: "What can be applied: video_effects (match names + names), audio_effects, transitions (match names), or mogrts (the installed Motion Graphics templates folder).",
    schema: { what: z.enum(["video_effects", "audio_effects", "transitions", "mogrts"]) },
  },
  open_sequence: { action: "open_sequence", description: "Open a sequence in the timeline and make it active.", schema: { sequenceId: z.string() } },
  create_sequence: {
    action: "create_sequence",
    description: "Create a sequence: empty, from a .sqpreset file, or from project items (Premiere matches their settings and lays them out).",
    schema: {
      name: z.string(),
      fromItems: z.array(z.string()).optional().describe("Project items (name, id or Bin/Name) to build the sequence from."),
      presetPath: z.string().optional().describe("Full path of a .sqpreset file (e.g. a 9x16 vertical preset)."),
      bin: z.string().optional(),
    },
  },
  import_media: {
    action: "import_media",
    description: "Import files from this computer into the project (into a bin, created if needed).",
    schema: { paths: z.array(z.string()).describe("Full file paths."), bin: z.string().optional().describe('Bin path like "Footage/Day 1".'), asImageSequence: z.boolean().optional() },
  },
  organize_project: {
    action: "organize_project",
    description: "Organize the Project panel: create_bin, move items into a bin, rename an item, or set its colour label.",
    schema: {
      op: z.enum(["create_bin", "move", "rename", "label"]),
      bin: z.string().optional(),
      items: z.array(z.string()).optional(),
      item: z.string().optional(),
      name: z.string().optional(),
      colorIndex: z.number().int().optional(),
    },
  },
  save_project: { action: "save_project", description: "Save the project (Ctrl/Cmd+S).", schema: {} },

  add_clip: {
    action: "add_clip",
    description:
      "Put a project item on the timeline at a time, on a video and audio track. overwrite (default) replaces what is there; insert pushes later clips right. sourceIn/sourceOut use only part of the source (seconds of the media).",
    schema: {
      sequenceId: seqId,
      item: z.string().describe("Project item name, id or Bin/Name."),
      at: sec("Timeline time in seconds.").default(0),
      videoTrack: z.string().optional().describe("V1, V2... (default V1)."),
      audioTrack: z.string().optional().describe("A1, A2... (default A1)."),
      mode: z.enum(["overwrite", "insert"]).optional(),
      sourceIn: z.number().optional(),
      sourceOut: z.number().optional(),
    },
  },
  move_clips: {
    action: "move_clips",
    description: "Move clips along the timeline (to a start time, or by seconds; negative = left), or to another track with toTrack.",
    schema: { sequenceId: seqId, clipIds, to: z.number().optional(), by: z.number().optional(), toTrack: z.string().optional().describe("e.g. V2"), withLinkedAudio: linked },
  },
  trim_clip: {
    action: "trim_clip",
    description:
      "Trim a clip's edges. Either new edges (start/end in timeline seconds) or amounts (trimHead/trimTail in seconds; positive = shorter). ripple: true closes the gap by pulling later clips left (like a ripple trim).",
    schema: {
      sequenceId: seqId,
      clipId: z.string(),
      start: z.number().optional(),
      end: z.number().optional(),
      trimHead: z.number().optional(),
      trimTail: z.number().optional(),
      ripple: z.boolean().optional(),
      withLinkedAudio: linked,
    },
  },
  slip_clip: {
    action: "set_source_range",
    description: "Slip: keep the clip's place and length on the timeline but show a different part of the source. slipBy seconds, or exact source in/out.",
    schema: { sequenceId: seqId, clipId: z.string(), slipBy: z.number().optional(), in: z.number().optional(), out: z.number().optional(), withLinkedAudio: linked },
  },
  split_clip: {
    action: "split_clip",
    description: "Cut a clip in two at a timeline time (like the razor tool). Linked audio is cut too; effects are copied to the second half.",
    schema: { sequenceId: seqId, clipId: z.string(), at: sec("Timeline time of the cut in seconds.") },
  },
  remove_clips: {
    action: "remove_clips",
    description: "Delete clips. ripple: true also closes the gap (ripple delete).",
    schema: { sequenceId: seqId, clipIds, ripple: z.boolean().optional(), withLinkedAudio: linked },
  },
  close_gaps: {
    action: "close_gaps",
    description: "Pull clips on a track left so there are no empty gaps between them (linked audio follows).",
    schema: { sequenceId: seqId, track: z.string().default("V1"), from: z.number().optional().describe("Only close gaps after this time."), withLinkedAudio: linked },
  },
  change_clips: {
    action: "set_clip",
    description: "Change clips: enable/disable, rename, or set speed (e.g. 0.5 slow motion, 2 = double speed; keepPitch for audio; reverse).",
    schema: {
      sequenceId: seqId,
      clipIds,
      enabled: z.boolean().optional(),
      name: z.string().optional(),
      speed: z.number().positive().optional(),
      reverse: z.boolean().optional(),
      keepPitch: z.boolean().optional(),
      ripple: z.boolean().optional(),
      withLinkedAudio: linked,
    },
  },
  select_clips: { action: "select_clips", description: "Select clips in the timeline (empty list clears the selection), e.g. to show her which clips you mean.", schema: { sequenceId: seqId, clipIds: z.array(z.string()).optional() } },

  add_effect: {
    action: "add_effect",
    description:
      "Add an effect to clips, optionally with settings. Video: use the match name from list_available (e.g. 'AE.ADBE Gaussian Blur 2', 'AE.ADBE Lumetri'). Audio: the display name.",
    schema: { sequenceId: seqId, clipIds, effect: z.string(), settings: z.record(z.string(), z.any()).optional() },
  },
  remove_effect: { action: "remove_effect", description: "Remove an effect (by match name or display name) from clips.", schema: { sequenceId: seqId, clipIds, effect: z.string() } },
  set_effect: {
    action: "set_effect",
    description:
      'Change effect settings on clips, including the built-in ones: "Motion" (Scale, Position [x,y], Rotation, Anchor Point), "Opacity" (Opacity, Blend Mode), "Volume" (Level), Lumetri, etc. settings sets a fixed value; keyframes adds animated values at timeline times. Read names with get_clip_details first.',
    schema: {
      sequenceId: seqId,
      clipIds,
      effect: z.string(),
      settings: z.record(z.string(), z.any()).optional().describe('e.g. {"Scale": 115, "Position": [540, 900]}'),
      keyframes: z
        .array(z.object({ at: z.number().describe("Timeline seconds"), settings: z.record(z.string(), z.any()) }))
        .optional(),
    },
  },
  add_transition: {
    action: "add_transition",
    description: "Add a video transition at the start or end of clips (default Cross Dissolve). Match names come from list_available transitions.",
    schema: {
      sequenceId: seqId,
      clipIds,
      transition: z.string().optional(),
      position: z.enum(["start", "end"]).default("end"),
      duration: z.number().optional().describe("Seconds"),
      alignment: z.number().optional().describe("0 = centered on the cut, 1 = start at cut, 2 = end at cut (Premiere's values)."),
    },
  },
  remove_transition: { action: "remove_transition", description: "Remove the transition at the start or end of clips.", schema: { sequenceId: seqId, clipIds, position: z.enum(["start", "end"]).default("end") } },
  add_title: {
    action: "add_title",
    description: "Place a title / lower third from a Motion Graphics template (.mogrt file path, or a Creative Cloud Library element), set its text and length.",
    schema: {
      sequenceId: seqId,
      mogrtPath: z.string().optional(),
      library: z.string().optional(),
      element: z.string().optional(),
      at: z.number().default(0),
      videoTrack: z.string().optional().describe("Default V2"),
      text: z.string().optional(),
      duration: z.number().optional(),
    },
  },
  markers: {
    action: "markers",
    description: "Add or remove sequence markers (comments, chapters, to-dos for her). Existing markers are listed in get_timeline.",
    schema: {
      sequenceId: seqId,
      op: z.enum(["add", "remove"]),
      at: z.number(),
      name: z.string().optional(),
      comments: z.string().optional(),
      duration: z.number().optional(),
      type: z.enum(["comment", "chapter", "segmentation", "weblink"]).optional(),
      colorIndex: z.number().int().optional(),
    },
  },
  playhead_and_in_out: {
    action: "playhead",
    description: "Move the playhead (at) and/or set the sequence in/out points. With no arguments, tells where they are.",
    schema: { sequenceId: seqId, at: z.number().optional(), inPoint: z.number().optional(), outPoint: z.number().optional() },
  },
  set_track: { action: "set_track", description: "Mute/unmute or rename a track (V1, A2...).", schema: { sequenceId: seqId, track: z.string(), muted: z.boolean().optional(), name: z.string().optional() } },
  detect_scene_cuts: {
    action: "detect_scene_cuts",
    description: "Premiere's Scene Edit Detection on clips: cut them at every camera change, or only add markers there.",
    schema: { sequenceId: seqId, clipIds, addMarkersOnly: z.boolean().optional() },
  },
  export_video: {
    action: "export_sequence",
    description:
      "Export the sequence to a video file. presetPath = an export preset (.epr). queue: now (default, in Premiere), media_encoder (queue in Adobe Media Encoder) or premiere_queue. wholeSequence false = only between in/out.",
    schema: {
      sequenceId: seqId,
      outputPath: z.string().describe("Full path of the file to write, e.g. .../exports/post-4-v1.mp4"),
      presetPath: z.string().optional(),
      queue: z.enum(["now", "media_encoder", "premiere_queue"]).optional(),
      wholeSequence: z.boolean().optional(),
    },
    timeoutMs: 60 * 60 * 1000,
  },
  export_timeline_file: {
    action: "export_timeline_file",
    description: "Write the timeline as an interchange file: otio (OpenTimelineIO), fcpxml or aaf. Useful to hand the edit to another tool.",
    schema: { sequenceId: seqId, format: z.enum(["otio", "fcpxml", "aaf"]), outputPath: z.string() },
  },
  run_premiere_script: {
    action: "run_script",
    description:
      "Escape hatch for anything the other tools do not cover: runs JavaScript inside Premiere with the full UXP API. The code is the body of an async function with (ppro = require('premierepro'), uxp, h = helpers, args) in scope; return a JSON value. Wrap changes in h.execute(project, 'label', () => [actions]) so they are one undo step. Prefer the named tools when they fit.",
    schema: { code: z.string(), args: z.record(z.string(), z.any()).optional() },
  },
};

function asText(data) {
  return typeof data === "string" ? data : JSON.stringify(data, null, 1);
}

// A short, readable timeline for the answers of tools that change it.
function compactTimeline(t) {
  if (!t || !t.tracks) return "";
  const s = (n) => (n == null ? "?" : (Math.round(n * 100) / 100).toFixed(2));
  const lines = [`Sequence "${t.sequence?.name}" (${t.sequence?.width || "?"}x${t.sequence?.height || "?"}, ${t.sequence?.fps || "?"} fps), length ${s(t.sequence?.duration)}s, playhead ${s(t.playhead)}s`];
  for (const tr of t.tracks) {
    if (!tr.clips.length && !(tr.transitions || []).length) continue;
    const clips = tr.clips.map((c) => `${c.id} ${s(c.start)}-${s(c.end)} "${c.name}" [src ${s(c.in)}-${s(c.out)}]${c.speed ? ` x${c.speed}` : ""}${c.disabled ? " (off)" : ""}${c.effects?.length ? ` fx:${c.effects.join("+")}` : ""}`);
    const tx = (tr.transitions || []).map((x) => `transition ${s(x.start)}-${s(x.end)}`);
    lines.push(`${tr.id}${tr.muted ? " (muted)" : ""}: ${[...clips, ...tx].join(" | ")}`);
  }
  if (t.markers?.length) lines.push(`Markers: ${t.markers.map((m) => `${s(m.start)} ${m.name || ""}${m.comments ? ` (${m.comments})` : ""}`).join(" | ")}`);
  return lines.join("\n");
}

function register(server, ctx) {
  const { bridge, log } = ctx;

  for (const [name, def] of Object.entries(PREMIERE_TOOLS)) {
    server.registerTool(
      name,
      { description: def.description, inputSchema: def.schema, annotations: { readOnlyHint: !!def.readOnly, openWorldHint: false } },
      async (args) => {
        const t0 = Date.now();
        try {
          const callArgs = { ...args };
          if (name === "export_video") callArgs.queue = args.queue === "now" ? undefined : args.queue;
          const data = await bridge.call(def.action, callArgs, def.timeoutMs);
          if (!def.readOnly) log.claudeAction({ tool: name, args, ok: true, ms: Date.now() - t0 });
          if (name === "export_video") log.exported({ sequence: ctx.lastSequence(args.sequenceId), file: args.outputPath, preset: args.presetPath });
          if (data && data.timeline) {
            const { timeline, ...rest } = data;
            return { content: [{ type: "text", text: `${asText(rest.done || rest)}\n\n${compactTimeline(timeline)}` }] };
          }
          return { content: [{ type: "text", text: asText(data) }] };
        } catch (e) {
          if (!def.readOnly) log.claudeAction({ tool: name, args, ok: false, error: e.message, ms: Date.now() - t0 });
          return { isError: true, content: [{ type: "text", text: e.message }] };
        }
      }
    );
  }

  server.registerTool(
    "look_at_frames",
    {
      description:
        "See the edit: exports still frames of the sequence at timeline times (or the playhead) and shows them to you as images. Use it to check framing, color, titles and what a shot shows. Up to 8 frames per call.",
      inputSchema: { sequenceId: seqId, at: z.array(z.number()).max(8).optional().describe("Timeline seconds. Leave out for the playhead."), maxSize: z.number().int().optional().describe("Longest side in pixels (default 768).") },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        const folder = paths.framesDir();
        const times = args.at && args.at.length ? args.at : [undefined];
        const content = [];
        for (const at of times) {
          const base = `frame-${Date.now()}-${Math.round((at || 0) * 1000)}.png`;
          const res = await ctx.bridge.call("export_frame", { sequenceId: args.sequenceId, at, folder, fileName: base, maxSize: args.maxSize || 768 });
          const file = await waitForFile(folder, base);
          if (!file) {
            content.push({ type: "text", text: `Frame at ${res.at}s was exported but could not be found in ${folder}.` });
            continue;
          }
          content.push({ type: "text", text: `Frame at ${res.at}s:` });
          content.push({ type: "image", data: fs.readFileSync(file).toString("base64"), mimeType: "image/png" });
        }
        return { content };
      } catch (e) {
        return { isError: true, content: [{ type: "text", text: e.message }] };
      }
    }
  );

  // ----- style memory -----
  server.registerTool(
    "get_style_guide",
    {
      description: "Read the style guide: how she edits (pace, cuts, transitions, look, sound, always/never rules, what she fixes after you). Read it before every editing job and follow it.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const g = readGuide();
      const stale = g.ageDays !== undefined && g.ageDays >= 7 ? `\n\n(Note: this guide was last updated ${g.ageDays} days ago. If there are new edits, offer to refresh it with get_style_report.)` : "";
      return { content: [{ type: "text", text: g.text + stale }] };
    }
  );

  server.registerTool(
    "get_style_report",
    {
      description:
        "Numbers and examples from her edit log for the last N days: shot lengths and pace of finished edits, how she trims, transitions and effects she uses, usual effect settings, J/L cuts, what she changed after your edits, and her own words (feedback). Use it to update the style guide.",
      inputSchema: { days: z.number().int().min(1).max(365).optional() },
      annotations: { readOnlyHint: true },
    },
    async (args) => ({ content: [{ type: "text", text: JSON.stringify(styleReport({ days: args.days || 30 }), null, 1) }] })
  );

  server.registerTool(
    "save_style_guide",
    {
      description:
        "Save a new version of the style guide (the whole Markdown text). Keep it short, concrete and in plain words, with numbers where they help (e.g. 'shots 0.8-1.5s in the hook'). Show her the changes and get her OK before saving. The old version is kept.",
      inputSchema: { text: z.string().min(20), why: z.string().optional().describe("One line: what changed and why.") },
    },
    async (args) => {
      const r = saveGuide(args.text, args.why);
      log.feedback({ kind: "guide_updated", text: args.why || "style guide updated" });
      return { content: [{ type: "text", text: `Saved. ${r.file}` }] };
    }
  );

  server.registerTool(
    "record_feedback",
    {
      description:
        "Write down what she says about the edit so it is learned: liked, disliked, approved (final), sent_back (needs changes), rule (always/never), or note. Use her words. Add the sequence name and timeline second when it is about a moment.",
      inputSchema: {
        kind: z.enum(["liked", "disliked", "approved", "sent_back", "rule", "note"]),
        text: z.string(),
        sequence: z.string().optional(),
        atSec: z.number().optional(),
      },
    },
    async (args) => {
      log.feedback(args);
      return { content: [{ type: "text", text: "Noted." }] };
    }
  );

  server.registerTool(
    "get_recent_edits",
    {
      description:
        "What happened on the timeline recently, from the edit log: her edits and yours, in order, in plain words. Use it after a rough cut to see what she changed, or to pick up where she left off.",
      inputSchema: {
        minutes: z.number().optional().describe("How far back (default 120)."),
        who: z.enum(["her", "claude", "both"]).optional(),
        sequence: z.string().optional().describe("Only this sequence (name)."),
        limit: z.number().int().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      const since = Date.now() - (args.minutes || 120) * 60000;
      const ev = EditLog.read({ days: Math.ceil((args.minutes || 120) / 1440) + 1, types: ["change", "claude_action", "feedback"] })
        .filter((e) => Date.parse(e.at) >= since)
        .filter((e) => !args.sequence || e.sequence?.name === args.sequence || e.type !== "change")
        .filter((e) => {
          if (!args.who || args.who === "both") return true;
          const claude = e.type === "claude_action" || e.source === "agent";
          return args.who === "claude" ? claude : !claude;
        });
      const lines = ev.slice(-(args.limit || 80)).map((e) => {
        const t = new Date(e.at).toLocaleTimeString();
        if (e.type === "claude_action") return `${t} Claude ran ${e.tool}${e.ok ? "" : ` (failed: ${e.error})`}`;
        if (e.type === "feedback") return `${t} She said (${e.kind}): ${e.text}`;
        return `${t} ${e.source === "agent" ? "Claude" : "She"} in "${e.sequence?.name}": ${(e.summary || []).join("; ")}`;
      });
      return { content: [{ type: "text", text: lines.length ? lines.join("\n") : "No edits in that time." }] };
    }
  );

  server.registerTool(
    "recorder",
    {
      description: "Pause or resume learning from her edits (the edit recorder), or see its state. She can also untick 'Learn from my edits' in the panel.",
      inputSchema: { action: z.enum(["pause", "resume", "status"]) },
    },
    async (args) => {
      if (args.action === "pause") bridge.setRecording(false);
      if (args.action === "resume") bridge.setRecording(true);
      return { content: [{ type: "text", text: `Recorder is ${bridge.recording ? "on" : "paused"}. Premiere is ${bridge.connected ? "connected" : "not connected"}. Log folder: ${paths.logsDir()}` }] };
    }
  );
}

async function waitForFile(folder, base, ms = 8000) {
  const end = Date.now() + ms;
  const stem = base.replace(/\.png$/, "");
  while (Date.now() < end) {
    const hit = fs.readdirSync(folder).find((f) => f.startsWith(stem));
    if (hit) {
      const p = path.join(folder, hit);
      const a = fs.statSync(p).size;
      await new Promise((r) => setTimeout(r, 150));
      if (a > 0 && fs.statSync(p).size === a) return p;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return null;
}

module.exports = { register, PREMIERE_TOOLS, compactTimeline };
