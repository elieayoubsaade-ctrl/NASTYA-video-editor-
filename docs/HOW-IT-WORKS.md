# How it works

## The three parts

```
 Claude desktop app  ──talks to──►  Nastya Editor connector  ◄──local link──►  Nastya Editor panel in Premiere
 (she types or speaks)              (runs on her computer,                      (runs the edits, watches the
                                     keeps the log + style guide)                timeline for changes)
```

- **The panel** lives inside Premiere. It does what Claude asks (cut, trim, move, effects...) using Adobe's official
  plugin API (UXP), and it watches the timeline so every change gets recorded.
- **The connector** is started by the Claude app. It gives Claude about 40 tools, links to the panel over this
  computer only (127.0.0.1, with a secret that changes every time), and writes the edit log.
- **The style guide** is a short text file, "How Nastya edits", that Claude reads before every job.

## A normal session

She says: *"Make a 30-second vertical cut from the clips in the 'Beach' bin. Fast hook, slow in the middle."*

Claude:
1. reads the style guide, then the project and the timeline,
2. builds a rough cut (places clips, trims, cuts, adds her usual transitions and look),
3. looks at frames to check framing and titles,
4. tells her in plain words what it did.

She then edits by hand as usual, or asks for more: *"tighten the first 3 seconds"*, *"swap shot 4 and 5"*,
*"add a 2-frame dissolve between every shot"*, *"export a review copy to my Desktop"*.

Every change Claude makes is **one undo step** named "Claude: ..." in Premiere's Edit menu and History panel, so she can
undo Claude exactly like her own edits.

## What Claude can do in Premiere

| Area | Tools |
|---|---|
| See | `premiere_status`, `get_project`, `get_timeline`, `get_clip_details`, `look_at_frames` (Claude sees frames as images), `list_available` |
| Project | `import_media`, `organize_project` (bins, move, rename, labels), `create_sequence`, `open_sequence`, `save_project` |
| Cut | `add_clip` (insert / overwrite, part of a source), `trim_clip` (incl. ripple), `slip_clip`, `split_clip` (razor), `move_clips` (incl. to another track), `remove_clips` (incl. ripple delete), `close_gaps`, `change_clips` (enable, rename, speed), `select_clips`, `detect_scene_cuts` |
| Look | `add_effect`, `remove_effect`, `set_effect` (any setting incl. Motion, Opacity, Volume, Lumetri; keyframes), `add_transition`, `remove_transition`, `add_title` (Motion Graphics templates) |
| Organise | `markers`, `playhead_and_in_out`, `set_track` (mute, name) |
| Deliver | `export_video` (preset, Premiere or Media Encoder queue), `export_timeline_file` (OTIO, FCPXML, AAF) |
| Anything else | `run_premiere_script`: runs code inside Premiere with the whole Adobe API |
| Learn | `get_style_guide`, `get_style_report`, `save_style_guide`, `record_feedback`, `get_recent_edits`, `recorder` |

## How Claude learns her style

1. **The recorder** (in the panel) notices every timeline change and the connector writes what changed into the edit
   log, with who did it: **her** or **Claude**. A trim is a trim, a razor cut is a cut, a ripple delete is one ripple,
   linked audio is folded into its video. Example lines:
   - `She in "Post 4": trimmed "beach.mp4" (V1) tail in 0.5s (now 2.5s)`
   - `Claude in "Post 4": added transition AE.ADBE Cross Dissolve New on V1 at 3.75s (0.5s)`
2. **Her words**: when she says "I love that", "never do X", "approved", "send it back", Claude writes it down
   (`record_feedback`).
3. **The report** (`get_style_report`) turns the log into numbers: her typical shot length and cuts per minute in
   finished edits, how much she trims and where, her usual transitions, effects and settings, J and L cuts, and
   **what she changes after Claude's rough cuts** (the most useful part: those are Claude's mistakes).
4. **The style guide**: about once a week (or when she asks), Claude reads the report, proposes changes to the guide
   in plain words, and saves them when she agrees. Old versions are kept in `style-guide-history`.
5. Claude reads the guide before every job, so its rough cuts get closer to her taste over time.

## Where things are kept

All on her computer, in `Documents/Nastya Editor`:

| Path | What |
|---|---|
| `style-guide.md` | The guide. She can open and edit it herself in any text editor. |
| `style-guide-history/` | Every earlier version. |
| `edit-log/YYYY-MM-DD.jsonl` | One file per day of edits, feedback and Claude's actions. |
| `edit-log/timelines/` | The latest version of each sequence (used for "what her finished edits look like"). |
| `frames/` | Frames Claude looked at. Safe to delete. |

No account and no cloud storage are needed. What Claude sees in a chat (timeline details, frames she lets it look
at) goes to Claude like anything else in a conversation; the log and the guide stay on the computer.

## Speed

The recorder only reads the timeline after something changes, waits until she pauses (about 1 second), reads effect
settings only for the clips she has selected, and checks less often on very long timelines. If Premiere ever feels
slower, untick **Learn from my edits** in the panel: Claude can still edit, it just stops learning.
