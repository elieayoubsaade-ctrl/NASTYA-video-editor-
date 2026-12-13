# Later: adapting this for a team

This was built for one editor first. These are the parts that carry over and what would change.

## Reusable as is

- **The edit log format** (`change`, `snapshot`, `claude_action`, `feedback`, `export` events) is not Premiere-specific.
  Any editor that can describe its timeline as tracks of clips (start, end, source in/out, media, effects) can feed it.
- **The diff** (`connector/src/diff.js`) turns two timeline states into editor words (trim, cut, ripple, slip...).
  It only needs that same timeline shape.
- **The style report and style guide** work per editor. For a team: one guide per editor and one per brand (the brand
  rules win over personal taste).

## Per editing app

| App | How to plug in | Notes |
|---|---|---|
| Premiere Pro | This panel as is | Events + snapshots; full edit API |
| DaVinci Resolve Studio | Python scripting API; poll the timeline every few seconds and send the same snapshot shape | Free Resolve blocks outside scripting |
| CapCut | No plugin or scripting API. Read its project file (draft JSON) after saves, or export the timeline | Learning only, Claude cannot drive it |
| Any app that exports OTIO / FCPXML / XML | Convert the exported timeline to the snapshot shape at each export | Learning from finished edits only |

`export_timeline_file` (OTIO) is a good bridge: it gives a standard timeline file other tools understand.

## What a team version adds

- Logs sent to a shared store (e.g. the team's database) instead of only a local folder, with the editor's consent.
- Brand rules and client feedback feeding the guide.
- An "edit task" link: which post / brief a timeline belongs to.
- Signed install files (Adobe marketplace listing, Apple/Windows code signing) so installs show no warnings.
