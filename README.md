# Herdr mods

Five mods for Herdr.app (CLI: `herdr-app`), and one layout that shows them.

| Mod | What it does | Key |
|---|---|---|
| `agent-board` | Board of Claude Code agents and subagents | `cmd-shift-b` board panel, `cmd-alt-shift-b` overlay |
| `beads` | Graph of the beads (`bd`) issues of a project | `cmd-alt-b` |
| `project-tree` | Project tree in the sidebar | `cmd-alt-t` (in the layout `main-tree`) |
| `theme-editor` | Edit Herdr themes live | `cmd-shift-t` theme panel |
| `net-badge` | Badge and background image per pane, selected by repo or by machine | `cmd-shift-n` opens the editor |

Other files:

- `layouts/main-tree.json`: the layout with the tree, the board panel, the theme panel and the pane header of `net-badge`.
- `net-badge/.networks.json`: one example profile. It gives each pane inside a repo named `herdr-mods` a badge and the image `net-badge/backgrounds/example-library.png`.

## Requirements

- macOS. `net-badge` uses `route`, `ifconfig`, `scutil` and `sips`.
- Herdr.app with the `herdr-app` CLI. Version 0.1.15 or later.
- `git`.
- `bd` (beads), only for the `beads` mod.
- Claude Code, only for `agent-board` and for the "Claude Code" colors of `theme-editor`.
- Node.js, only to run the tests.

## Install (steps for an agent)

Rules for the agent:

- Do the steps in order.
- Do not replace an existing file, folder or link. If a step prints `EXISTS`, stop and ask the user.
- If a check fails, stop and show the output to the user.
- Do not install `agent-board/route-hook/route-hook.mjs`. See "Route hook" below.

### 1. Check Herdr

```sh
command -v herdr-app && herdr-app --version
```

Expected: a path and a version, 0.1.15 or later. If the command is missing, tell the user to install Herdr.app and stop.

### 2. Get the repo

```sh
REPO="$HOME/dev/herdr-mods"
if [ -d "$REPO/.git" ]; then git -C "$REPO" pull --ff-only; else git clone git@github.com:eluc1a/herdr-mods.git "$REPO"; fi
```

Another folder is fine. Use the same `REPO` value in each step. Do not move the folder later: the mod links point into it.

### 3. Link the five mods

Herdr loads mods from `<app home>/mods/` and follows links.
The app home is `$HERDR_APP_HOME`, else `$XDG_CONFIG_HOME/herdr-app`, else `~/.config/herdr-app`.

```sh
REPO="$HOME/dev/herdr-mods"
APP="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}"
mkdir -p "$APP/mods"
for m in agent-board beads net-badge project-tree theme-editor; do
  if [ -e "$APP/mods/$m" ] || [ -L "$APP/mods/$m" ]; then echo "EXISTS: $APP/mods/$m"
  else ln -s "$REPO/$m" "$APP/mods/$m"; fi
done
ls -l "$APP/mods"
```

Expected: five links that point into `$REPO`, and no `EXISTS` line.

### 4. Copy the layout

```sh
REPO="$HOME/dev/herdr-mods"
APP="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}"
mkdir -p "$APP/layouts"
if [ -e "$APP/layouts/main-tree.json" ]; then echo "EXISTS: $APP/layouts/main-tree.json"
else cp "$REPO/layouts/main-tree.json" "$APP/layouts/main-tree.json"; fi
```

The layout must be a plain copy, not a link. Herdr rewrites this file, and `net-badge` and `theme-editor` do not set the look of a layout file that is a link.

### 5. Add the keys

Edit `<app home>/keys.json`. Herdr creates this file at its first start. If the file is missing, tell the user to start Herdr one time, then continue.

Add these entries. Keep each other entry of the file as it is.

```json
{
  "global": {
    "cmd-shift-l": "layout.switch",
    "cmd-alt-b": "mod.open:beads",
    "cmd-shift-b": "layout.toggle:board-panel",
    "cmd-alt-shift-b": "agent-board.overlay",
    "cmd-shift-t": "layout.toggle:theme-panel",
    "cmd-shift-n": "mod.open:net-badge"
  },
  "layout:main-tree": {
    "cmd-alt-t": "project-tree.toggle"
  }
}
```

- Put the six `global` entries into the existing `global` object.
- Add the section `layout:main-tree` if the file does not have it.
- If a key already has another action, do not change that key. Tell the user which key it is.
- Check that the file is valid JSON: `python3 -m json.tool "$APP/keys.json" > /dev/null && echo OK`.

### 6. Check the mods

```sh
APP="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}"
for m in agent-board beads net-badge project-tree theme-editor; do
  herdr-app check "$APP/mods/$m" || echo "FAILED: $m"
done
herdr-app status
```

Expected: no `FAILED` line, and `herdr-app status` shows `"errors": []`.

### 7. Tell the user to do these steps in the window

1. Quit Herdr and open it again.
2. Press `cmd-shift-l` until the window shows the `main-tree` layout.
3. Open a pane and run `cd ~/dev/herdr-mods`. The pane shows the badge "herdr-mods" and the example image behind the terminal text.
4. Press `cmd-alt-t`. The top of the sidebar changes between "Spaces" and "Project tree".
5. Press `cmd-shift-b`. The board panel on the right hides and shows.

## Update

```sh
git -C ~/dev/herdr-mods pull --ff-only
```

Then quit Herdr and open it again. A running mod does not reload after a change to its files, because the mod folder is a link.

Git tracks `net-badge/.networks.json` and `net-badge/backgrounds/`. Your own profiles and images show in `git status`. Commit or stash them before a pull.

## Remove

1. Remove the five links in `<app home>/mods/` (`agent-board`, `beads`, `net-badge`, `project-tree`, `theme-editor`).
2. Remove the entries of step 5 from `keys.json`.
3. Remove `<app home>/layouts/main-tree.json`.
4. Quit Herdr and open it again.

## The mods

### agent-board

- The board shows the Claude Code sessions in the Herdr terminals of this Mac, with their subagents.
- `cmd-shift-b` shows and hides the board panel of the `main-tree` layout. `cmd-alt-shift-b` opens the board as an overlay.
- The board also shows a route (a star and a reason) for each subagent, if a router wrote one to
  `~/.claude/agent-board/routes/<session>.jsonl`. Without that file, the board works and shows no route.

### beads

- `cmd-alt-b` opens the graph of the `bd` issues of the project of the focused pane.
- The project needs beads data (`bd list --all --json` must work in its folder).

### project-tree

- The top slot of the sidebar in `main-tree` is a stack with two children: `spaces` (shipped with Herdr) and `tree` (this mod).
- `cmd-alt-t` (`project-tree.toggle`) changes between the two children. Herdr keeps the choice per Mac.
- The plus sign of the project tree opens a field that adds a folder as a project: `/path`, `~/path` or `machine:/path`.
- The `spaces` mod is not in this repo. Herdr ships it and replaces it at each start. Do not edit `<app home>/mods/spaces/`.

### theme-editor

- `cmd-shift-t` shows and hides the theme panel of the `main-tree` layout.
- The level "All colors" has a group "Claude Code" for the colors of Claude Code. The mod stores these colors in the
  Herdr theme file under `claude_` keys and mirrors the active theme into `~/.claude/themes/herdr.json`.
  Run `/theme` in Claude Code one time and select Herdr.
- The level "Terminal" sets the look of the shown layout: window blur, text weight, line height, letter spacing and padding.
  Window blur shows only behind colors with alpha: give `canvas` and `chrome` a `#rrggbbaa` value.
- A click on a color box opens a color picker.

### net-badge

- A profile (an entry in `net-badge/.networks.json`) gives a pane its badge and its background. Each pane uses one profile, in this order:
  1. the repo profile of the repo the pane works in,
  2. else the profile of the machine the pane works in: the ssh target of its foreground program, else its herdr-core
     machine (`vps/t1` -> `vps`), else this Mac.
- No profile matches: no badge and no background.
- A machine profile matches an IP address, a CIDR, or a VPN interface (`utun*`). A host name becomes an IP with `ssh -G` and `dscacheutil`.
- A repo profile matches the name of the main repo folder, without regard to case. A repo and all its worktrees have the same name.
- `cmd-shift-n` opens the editor. "Add this Mac" and "Add repo of the focused pane" start a new profile.
  The form is a live preview: each valid change shows in the panes before "Save".
- "Terminal opacity" is one value for all panes of a layout. The background and the badge show only through this opacity.
  The value 1 keeps the terminal solid, so no background shows.
- The editor copies a picked image to `net-badge/backgrounds/`. The editor refuses an image outside that folder.
- The mod changes the layout with `layout.set`, and Herdr then rewrites the layout file. This is why the layout must be a plain copy.

If a background does not show, do these checks in order:

1. The image is there: `ls ~/dev/herdr-mods/net-badge/backgrounds/` lists each image that `.networks.json` names.
2. The mod link is there: `ls -l ~/.config/herdr-app/mods/net-badge` shows a link into the repo.
3. The layout loads the mod: `grep -c net-badge ~/.config/herdr-app/layouts/main-tree.json` prints `2` or more.
4. The window shows the `main-tree` layout. Other layouts have no badge and no background.
5. A profile matches the pane. A machine profile matches one IP, so the profile of one Mac does not match another Mac.
   A repo profile matches on each Mac, but only in a pane inside that repo.
6. Quit Herdr and open it again.
7. `herdr-app status` shows `"errors": []`.

## Route hook

`agent-board/route-hook/route-hook.mjs` is a Claude Code hook that selects a model for each subagent spawn that names none.
It is not installed, and the mods do not need it.

- Each spawn makes one paid OpenRouter call (`OPENROUTER_API_KEY`).
- The header of the file has the `settings.json` line and the full description.
- Install it only if the user asks for it, and never together with a second router: each spawn would get two paid calls.

## Tests

```sh
cd ~/dev/herdr-mods/<mod> && node --test
```

Some tests of `beads` and `agent-board` compare against old sources that are not in this repo. Those tests skip.
