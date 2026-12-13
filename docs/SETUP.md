# Setting it up on Nastya's computer

About 10 minutes, once. Works on Mac and Windows.

## What you need first

- **Adobe Premiere Pro 25.6 or newer** (any 2026 version is fine). Update it in the Creative Cloud app if needed.
- **The Creative Cloud desktop app** (it comes with Premiere).
- **The Claude desktop app**, signed in to her Claude account: [claude.ai/download](https://claude.ai/download).
  (The Claude website in a browser cannot connect to Premiere. It has to be the desktop app.)

## The two install files

| File | What it does |
|---|---|
| `Nastya-Editor-Premiere-Panel.ccx` | Adds a small "Nastya Editor" panel inside Premiere. That is how Claude reaches Premiere. |
| `Nastya-Editor-for-Claude.mcpb` | Adds the Premiere tools and the style memory to the Claude app. |

Get them from the latest release of this repository (or build them with `npm run build`, they land in `dist/`).

## Step 1: install the panel in Premiere

1. Quit Premiere.
2. Double-click `Nastya-Editor-Premiere-Panel.ccx`.
3. Creative Cloud opens and warns that the plugin is not from the Adobe marketplace. That is expected (it is our own).
   Click **Install**.
4. Open Premiere and a project. In the menu: **Window > UXP Plugins > Nastya Editor**.
5. Dock the panel anywhere (it is small). Premiere remembers it.

If double-clicking does nothing: install Adobe's free **UXP Developer Tool** from Creative Cloud, click **Add Plugin**,
pick `plugin/manifest.json` from this repository, then **Load**. (This is the developer way; use it only if the
first way fails.)

## Step 2: install the connector in Claude

1. Open the Claude desktop app.
2. Double-click `Nastya-Editor-for-Claude.mcpb` (or drag it onto the Claude window, or go to
   **Settings > Extensions > Advanced settings > Install Extension…** and pick the file).
3. Claude shows "Nastya Editor (Premiere Pro)". Click **Install**.
4. Two settings appear. The defaults are fine:
   - **Editor's name**: Nastya
   - **Where to keep the edit log and style guide**: `Documents/Nastya Editor`
5. Make sure the extension is switched **on**.

## Step 3: check it works

1. With Premiere open and the panel showing, look at the panel: the dot turns **green** and says
   **Connected to Claude** within a few seconds.
2. In Claude, start a new chat and type: *"Is Premiere connected? What's in my timeline?"*
3. The first time Claude uses a tool, it asks for permission. Choose **Allow** (or "Always allow" for the read-only
   ones like get_timeline and get_style_guide, so she is not asked every time).

If the dot stays grey: quit and reopen the Claude app (it starts the connector), then wait 5 seconds.

## Updating later

Install the new `.ccx` and `.mcpb` the same way. Her edit log and style guide stay where they are.

## Turning it off

- To stop the learning only: untick **Learn from my edits** in the panel (or tell Claude "pause the recorder").
- To stop Claude reaching Premiere: switch the extension off in Claude's **Settings > Extensions**.
- To remove the panel: Creative Cloud app > **Stock & Marketplace > Plugins > Manage plugins** > Nastya Editor >
  Uninstall.
