# Maeve

A terminal for running many coding agents side by side, on macOS and Linux.

- **Workspaces** in a sidebar, optionally in coloured, collapsible **groups** (a workspace
  doesn't need a group: drag it to *No group* or use *Remove from Group*).
- **Split panes** in any workspace.
- **Drop files** on a terminal to type their paths; coding agents attach them.
- **Agent status** in the sidebar: Claude Code shows *Running / Needs input / Ready*
  through hooks Maeve adds automatically; any tool can set its own with `maeve set-status`.
  Each agent's vendor logo shows next to its workspace.
- **Notifications** when an agent needs you: a ring around the pane, the bell panel, the
  Dock badge on macOS, and a system notification when Maeve isn't focused.
- **Git branch, PR, listening ports** and the foreground command per workspace.
- **CI status** per workspace, for repos with GitHub Actions: passed, failed (and at which
  step) or what is running now. Click it to open the run. Needs the `gh` CLI, signed in.
- **System monitor** in the sidebar, after btop: CPU, each core and memory, plus the GPU
  while a local model is loaded (Ollama, llama.cpp, vLLM, LM Studio, MLX and others).
  GPU readings cover NVIDIA and AMD on Linux, and macOS.
- **Usage panel** (bottom of the sidebar): how much you use Claude, Codex and other vendors
  against each other, over 5 hours to 30 days, and plan limits where available.
- **Settings** in the app or in one commented file, `~/.config/maeve/maeve.conf`.
- **Session restore**: layouts, directories and Claude Code conversations come back after a
  restart (reattached if still running in the background, resumed otherwise).

## Install

macOS (Apple silicon or Intel) and Linux (x86_64):

```sh
curl -fsSL https://raw.githubusercontent.com/cjfuller0/maeve/main/install.sh | sh
```

Then:

```sh
maeve            # open Maeve
maeve .          # open a workspace here (in a running Maeve, or start it)
maeve update     # install the latest version
maeve uninstall  # remove it (sessions and settings stay)
```

The app goes in `/Applications` on macOS (`~/Applications` if that isn't writable) and in
`~/.local/share/maeve` on Linux, with a menu entry; the `maeve` command goes in `~/.local/bin`.
macOS builds aren't notarized yet; the installer clears the download quarantine so it opens.

## Build from source

```sh
npm install
npm start           # run it
npm run dist        # build the app into release/
```

Releases: push a tag like `v0.3.0` and the Release workflow builds macOS and Linux and
attaches them to a GitHub release, where `install.sh` finds them.

## Shortcuts

| | macOS | Linux |
|---|---|---|
| New workspace | ⌘T | Ctrl+Shift+T |
| Split right / down | ⌘D / ⌘⇧D | Ctrl+Shift+D / Ctrl+Shift+E |
| Close pane | ⌘W | Ctrl+Shift+W |
| Workspace 1–9 (9 = last) | ⌘1–9 | Alt+1–9 |
| Next / previous workspace | ⌘⇧] / ⌘⇧[ | Ctrl+Shift+] / [ |
| Focus pane in a direction | ⌘⌥ arrows | Ctrl+Alt+arrows |
| Jump to latest unread | ⌘⇧U | Ctrl+Shift+U |
| Notifications | ⌘⇧I | Ctrl+Shift+I |
| New group | ⌘⇧G | Ctrl+Shift+G |
| Rename workspace | ⌘⇧R or double-click | Ctrl+Shift+R or double-click |
| Toggle sidebar | ⌘⇧B | Ctrl+Shift+B |
| Themes | ⌘⇧K | Ctrl+Shift+K |
| Settings | ⌘, | Ctrl+Shift+, |
| Find | ⌘F | Ctrl+Shift+F |
| Copy / paste | ⌘C / ⌘V | Ctrl+Shift+C / V |
| Text size | ⌘= ⌘- ⌘0 | Ctrl+Shift+= - 0 |

Shift+Enter sends a newline to Claude Code, Codex and similar agents. On macOS, Option is Meta.

## The `maeve` command

Inside Maeve's terminals:

```
maeve notify [--title T] [BODY]           flag this pane
maeve new [--name N] [--group G] [--cwd DIR] [CMD...]
maeve rename NAME
maeve set-status KEY VALUE [--icon I] [--color C] [--priority N]
maeve clear-status KEY
maeve set-progress 0.0-1.0 [--label L] / maeve clear-progress
maeve log [--level info|progress|success|warning|error] [--source S] MESSAGE
maeve clear-log
maeve theme                               open the theme picker
maeve theme list [--dark|--light]
maeve theme set NAME | --dark NAME --light NAME
maeve theme appearance system|light|dark
maeve config                              where the settings file is, and what you changed
maeve config edit                         open it in $EDITOR
maeve config list | path | get KEY | set KEY VALUE | reset KEY
```

Terminal escape sequences work too: OSC 9;4 progress, OSC 9 and OSC 777 notifications.

## Settings

The settings file is **`~/.config/maeve/maeve.conf`**, on both macOS and Linux. Maeve creates
it on first start with every setting listed, explained and commented out:

```
# In pixels, 6 to 40
font-size = 15
```

Saving the file updates Maeve straight away. The settings window (the sliders button in the
top bar) edits the same file, keeps your comments, and shows the file's path. A mistake in
the file is reported there and by `maeve config`, and only that line is ignored. The file can
be a symlink into a dotfiles repository.

## Themes

The palette button in the top bar (or View → Themes…) opens a picker with live preview:
Ghostty's whole collection of 800+ themes, the set cmux offers, plus Maeve's own. Those
marked ✦ dress the window as well as the terminal: Northern Lights, Neon Sunset,
Phosphor, Amber CRT, Glass, Paper, Firelight and Spectrum. Like cmux, the appearance can
follow the system, with one theme for dark and one for light. To refresh the Ghostty set,
run `node scripts/ghostty-themes.js [THEMES_DIR]`.

## Usage panel: where the numbers come from

The percentages are each vendor's share of all tokens counted in the chosen period. A token
isn't worth the same at each vendor, so read them as activity, not cost.

All local, read-only:

- **Claude Code**: tokens from `~/.claude/projects/**.jsonl` (input + cache writes + output;
  cache reads are left out). Plan limits come from Claude Code's statusline feed, when it
  provides them.
- **Codex**: tokens and plan limits from `~/.codex/sessions/**/rollout-*.jsonl`.
- **Cursor, Gemini, Copilot**: shown as running, no local usage data.

## Development

```sh
npm test              # unit tests
npm run test:e2e      # the real app, headless, driven by Playwright
MAEVE_E2E_CLAUDE_SID=<a session id with a transcript> npm run test:e2e   # + real Claude restore
```

`MAEVE_STATE_DIR`, `MAEVE_RUNTIME_DIR` and `MAEVE_NO_LEGACY=1` run an instance with its own
state, settings file, socket and no import of the old GTK session. `legacy/maeve-gtk` is the previous
Python/GTK version, kept for reference.
