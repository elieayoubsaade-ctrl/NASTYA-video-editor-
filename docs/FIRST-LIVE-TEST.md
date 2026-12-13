# First live test on a real Premiere

Everything was tested against a simulated Premiere (same API names, simple timeline model) and the connector was
tested end to end with Claude's own MCP client. These things can only be confirmed on a real Premiere Pro. Do them
once, in a **copy** of a project, and note what fails. Each line says what to check and what to do if it fails.

| # | Check | If it fails |
|---|---|---|
| 1 | Double-clicking the `.ccx` installs the panel; it shows under Window > UXP Plugins | Load `plugin/manifest.json` with the UXP Developer Tool and read its log |
| 2 | Panel dot turns green ("Connected to Claude") | Premiere may refuse `ws://127.0.0.1:<port>` in the manifest's network list; try `ws://localhost:<port>` too. Check the connector refuses nothing: web-page check in `connector/src/bridge.js` accepts only non-http origins |
| 3 | `get_timeline` lists clips with right times, source in/out, effects | Fix `plugin/src/snapshot.js` |
| 4 | `trim_clip` with trimTail shortens the clip (source out moves too) | If Premiere's setStart/setEnd moves instead of trims, switch `trim_clip` to createSetInPoint/OutPoint + move |
| 5 | `split_clip` gives two halves at the right frame, linked audio cut, effects copied | The second half's range is set exactly after the overwrite; if the overwrite lands on the wrong track, check track indices |
| 6 | `remove_clips` with ripple closes the gap | Check MediaType.ANY and the ripple flag |
| 7 | `add_transition` adds a Cross Dissolve of the asked length | `AddTransitionOptions` may need `new` or not (both are tried) |
| 8 | `set_effect` Motion Scale/Position and Opacity keyframes | Keyframe position is clip-relative (source time); adjust in `set_effect` if keyframes land off |
| 9 | `look_at_frames` returns images | The frame file name may get an extra extension; the connector already looks for any file starting with the name |
| 10 | `add_title` with a .mogrt places it and sets the text | MOGRT text editing needs Premiere 27+; earlier versions place the title without text |
| 11 | `change_clips` speed 0.5 | Needs the newer ClipSpeed API; older versions say so |
| 12 | `export_video` with a preset writes a file | Check the .epr path and the output folder exist |
| 13 | Recorder: edit by hand for 5 minutes, then ask Claude "what did I change?" | Read `Documents/Nastya Editor/edit-log/<today>.jsonl`; wrong matches are fixed in `connector/src/diff.js` (add a test) |
| 14 | Premiere stays smooth on her longest real timeline with the recorder on | Raise `QUIET_MS` / `BASE_POLL_MS` in `plugin/src/recorder.js`, or read settings less often |
| 15 | Undo: each Claude change is one "Claude: ..." step | If not, `execute()` in `plugin/src/ppro.js` is the one place to fix |
