# Maeve

A terminal for running many coding agents side by side, on macOS and Linux.

- **Workspaces** in a sidebar, optionally in coloured, collapsible **groups** (a workspace
  doesn't need a group: drag it to *No group* or use *Remove from Group*).
- **Split panes** and **tabs** in any workspace, with a small **live preview** of each
  workspace in the sidebar.
- **Nothing stops when Maeve does**: terminals live in a small background process, so agents
  carry on when you quit, update or crash Maeve, and are back when it opens. (*Quit and Stop
  Everything* ends them; so does turning off `keep-running`.)
- **Windows**: as many as you like. A workspace moves to another one with its programs
  running, and closing a window hands its workspaces to the next.
- **SSH workspaces**: terminals on a server keep running when the connection drops, and catch
  up when it returns. Pages open there see the server's `localhost`, and dropped or pasted
  pictures are copied over. The server only needs Python 3; nothing is installed.
  (On a server that runs macOS, terminals work, but not its folder, ports, git info and load.)
  Agent status, review, files, worktrees and git info work there too, and *Continue on a
  Server…* / *Bring Back* move a repository with its uncommitted work.
- **Browser pane** beside the terminals: click a listening port to open it. Agents can read
  and drive the page with `maeve browser`. Click with the keyboard, see a page at a phone's
  size, and open your own servers' self-signed certificates.
- **Review pane**: what changed in the repository, live. Click a line to comment, and send
  the comments to the agent. Commit all or some of the files, discard changes, pull, push and
  look through the history.
- **Files pane**: the project's files, an editor, and search in all of them. Ctrl/Cmd+click a
  path in a terminal to open it at the line, here or in your own editor (`open-files-in`).
  Markdown shows as a page, with Mermaid diagrams; pictures, films and PDFs open too.
- **Search everywhere**: the text of every terminal, and past Claude Code and Codex
  conversations, which it opens again.
- **Command marks** (bash, zsh, fish): jump from one command to the next, copy the last one's
  output, or give it to an agent with `maeve read PANE --last`.
- **Notes** for each workspace, which agents can add to with `maeve note`.
- **Agent teams**: `maeve teams` runs Claude Code's teammates as splits.
- **Attach from anywhere**: `maeve attach` shows a terminal in another one, for example over
  ssh from a phone.
- **Git worktrees**: a workspace on a branch in a folder of its own, in one step.
  Closing it offers to remove the folder once everything in it is committed.
- **Archive** a workspace: its programs end, and it comes back from the command palette with its
  layout and agents' conversations.
- **Layouts**: save an arrangement of panes and what runs in them, for you or for a project.
- **Command palette**, with your own commands and each project's.
- **Drop files** on a terminal to type their paths; coding agents attach them.
- **Agent status** in the sidebar: Claude Code shows *Running / Needs input / Ready*
  through hooks Maeve adds automatically; any tool can set its own with `maeve set-status`.
  Codex, OpenCode, Gemini, Cursor, Copilot and others have one too, from their log or screen.
  Each agent's vendor logo shows next to its workspace.
- **Answer from the notifications panel**: it shows what an agent asks, with the choices, and
  takes your reply without leaving the workspace you are in.
- **Notifications** when an agent needs you: a ring around the pane, the bell panel, the
  Dock badge on macOS, and a system notification when Maeve isn't focused. Mute a workspace,
  hear only from agents that need you, or use your own sound.
- **Git branch, PR, listening ports** and the foreground command per workspace.
- **CI status** per workspace, for repos with GitHub Actions: passed, failed (and at which
  step) or what is running now, also when the same commit was pushed to another branch, and when
  the agent works in another folder than it was started in. Click it to open the run. Needs the `gh` CLI, signed in.
- **Jira tickets** that a conversation with an agent is about, as links under its workspace. They
  come from Claude Code's and Codex's logs, the screen of other agents, and the branch's name.
  Where your Jira is, Maeve learns from links you paste or your agent's Jira tools; otherwise
  the first click asks (or set `jira-url`). Nothing is sent to Jira. Right-click one that is wrong.
- **Your look**: a theme or icon for one workspace, see-through windows, the colours of statuses
  and dividers, and *Only the Terminals* to hide everything else.
- **Holidays**: decorations for Halloween, Thanksgiving, Christmas, New Year, Valentine's Day and
  Easter, each around its date. The button at the top of the sidebar, there while they are up, turns them
  off or picks another; so does the `holiday` setting.
- **Failing tests**, in amber, before CI finds out: when tests that you or an agent ran on this
  computer fail, the workspace says so until they pass. A CI failure, in red, goes before it.
  It knows npm, node, pytest, jest, vitest, cargo, go and most others (`show-tests`).
- **System monitor** in the sidebar, after btop, for this computer and each server: CPU, each core and memory, and the GPU
  (`show-gpu`: `always`, `never`, or `auto` for only while a local model is loaded in Ollama,
  llama.cpp, vLLM, LM Studio, MLX and others).
  GPU readings cover NVIDIA and AMD on Linux, and macOS.
- **Usage panel** (bottom of the sidebar): how much you use Claude, Codex and other vendors
  against each other, over 5 hours to 30 days, and plan limits where available.
- **Settings** in the app or in one commented file, `~/.config/maeve/maeve.conf`.
- **Session restore**: layouts, directories and Claude Code conversations come back after a
  restart (reattached if still running in the background, resumed otherwise), with the text
  that was on screen. Codex conversations too.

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
| New tab; next / previous | ⌘⇧O; Ctrl+PageDown / PageUp | Ctrl+Shift+O; Ctrl+PageDown / PageUp |
| Command palette | ⌘⇧P | Ctrl+Shift+P |
| New SSH workspace / worktree | ⌘⇧S / ⌘⇧Y | Ctrl+Shift+S / Y |
| New window | ⌘N | Ctrl+Shift+Alt+N |
| Browser / review changes | ⌘⇧L / ⌘⇧J | Ctrl+Shift+L / J |
| Files / find in files | ⌘⇧E / ⌘⇧F | Ctrl+Shift+Alt+E / F |
| Split right / down | ⌘D / ⌘⇧D | Ctrl+Shift+D / Ctrl+Shift+E |
| Close pane / workspace | ⌘W / ⌘⇧W, or ✕ or middle-click in the sidebar | Ctrl+Shift+W / Ctrl+Shift+Alt+W, or the same |
| Reopen what was closed | ⌘⇧⌥T | Ctrl+Shift+Alt+T |
| Zoom pane; go to one by number | ⌘⇧Enter; ⌘⇧; | Ctrl+Shift+Enter; Ctrl+Shift+; |
| Resize pane | ⌘⇧⌥ arrows | Ctrl+Shift+arrows |
| Select with the keyboard | ⌘⇧Space | Ctrl+Shift+Space |
| Workspace 1–9 (9 = last) | ⌘1–9 | Alt+1–9 |
| Last used workspace | Ctrl+Tab | Ctrl+Tab |
| Next / previous tab, on a touchpad | swipe sideways with two fingers | the same |
| Only the terminals | ⌘⇧⌥Enter | Ctrl+Shift+Alt+Enter |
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
| Search everywhere / notes | ⌘⇧H / ⌘⌥N | Ctrl+Shift+H / Ctrl+Alt+N |
| Previous / next command | ⌘↑ / ⌘↓ | Ctrl+Shift+Alt+↑ / ↓ |
| Click in the browser by letters | ⌘⌥F | Ctrl+Alt+F |
| Copy / paste | ⌘C / ⌘V | Ctrl+Shift+C / V |
| Copy wrapped text as one line | ⌘⇧⌥C | Ctrl+Shift+Alt+C |
| Menu in a terminal | right-click | right-click (with Shift where a program uses the mouse) |
| Text size | ⌘= ⌘- ⌘0 | Ctrl+Shift+= - 0 |

Closing a workspace asks first. *Don't show this again* turns that off, and so does
`confirm-close = never`; `working` asks only while an agent there is busy.

Change any of them with the `shortcuts` setting, e.g. `shortcuts = split-right: Ctrl+Alt+S, find: none`;
`maeve config keys` lists the names. `workspace-keys` and `tab-keys` choose what goes with 1–9. `global-shortcut` shows or hides Maeve from any app; on
Wayland, bind `maeve toggle` in your desktop's settings instead.

Shift+Enter sends a newline to Claude Code, Codex and similar agents. On macOS, Option is Alt; if you
type characters such as @ with it, see `option-key`.

## The `maeve` command

Inside Maeve's terminals:

```
maeve notify [--title T] [BODY]           flag this pane
maeve new [--name N] [--group G] [--cwd DIR] [--background] [CMD...]
maeve ssh [USER@]HOST [CMD...]            a workspace on a server
maeve worktree BRANCH [CMD...]            a workspace on a branch, in its own git worktree
maeve toggle                              show or hide Maeve
maeve open FILE[:LINE]                    in the files pane
maeve attach [PANE]                       use a terminal from here; Ctrl+] leaves it
maeve read PANE --last [--json]           what its last command printed
maeve note [PANE] [TEXT]                  the workspace's notes: read, or add a line
maeve teams [CLAUDE ARGS]                 Claude Code agent teams, with teammates as splits
maeve layout save NAME | open NAME | list, or tiled | main-vertical | ...
maeve zoom | swap | resize | move         arrange panes
maeve workspace [PANE] [--color C] [--about TEXT] [--theme T] [--icon I] [--pin] ...
maeve resume set COMMAND...               what this terminal runs again after a reboot
maeve events                              what happens, as JSON lines
maeve completion bash | zsh | fish        for terminals outside Maeve; its own have it
maeve config import-ghostty               take over font, colours and keys from Ghostty
maeve rename NAME
maeve set-status KEY VALUE [--icon I] [--color C] [--priority N]
maeve clear-status KEY
maeve set-progress 0.0-1.0 [--label L] / maeve clear-progress
maeve log [--level info|progress|success|warning|error] [--source S] MESSAGE
maeve clear-log
maeve theme                               open the theme picker
maeve theme list [--dark|--light]
maeve theme set NAME | --dark NAME --light NAME
maeve theme match on|off                  match the system's dark or light mode
maeve config                              where the settings file is, and what you changed
maeve config edit                         open it in $EDITOR
maeve config list | path | get KEY | set KEY VALUE | reset KEY
```

### Agents running agents

These work on any pane, by the id that `new`, `tab` and `split` print, or by workspace name:

```sh
pane=$(maeve split right claude)              # or: maeve tab CMD
maeve send $pane "Write tests for parser.js"
maeve wait $pane                              # until it's idle (exit code 3: it asks something)
maeve read $pane --lines 50
maeve key $pane down enter                    # answer a menu
maeve list --json                             # every pane, its state and its question
maeve close $pane
```

And a page beside the terminal:

```sh
maeve browser open 3000
maeve browser snapshot                        # the page as text, with refs: button "Save" [e4]
maeve browser click e4                        # or a CSS selector
maeve browser fill e2 "some text"
maeve browser wait "Saved"
maeve browser screenshot page.png
# also: hover, dblclick, scroll, get, is, press, console, network, cookies, dialog, size, eval, cdp
```

### Your own commands

Lines of `Name = command` in `~/.config/maeve/commands`, or in a project's `.maeve/commands`,
show in the command palette and run in a new tab.

### Automations

Lines of `EVENT [text] = command` in `~/.config/maeve/automations` run a command when
something happens:

```
notification = notify-to-phone "$MAEVE_WORKSPACE: $MAEVE_BODY"
status "needs input" = paplay ~/ping.ogg
```

The events are `notification`, `status`, `read`, `pane-opened` and `pane-closed`; with text,
only those that contain it. What happened is in `MAEVE_*` variables (`MAEVE_WORKSPACE`,
`MAEVE_PANE`, `MAEVE_TITLE`, `MAEVE_BODY`, `MAEVE_VALUE`). Agents write some of that text: keep
the quotes around it, and never `eval` it.

### What Maeve adds to Claude Code

In Maeve's terminals `claude` is a small script, first on `PATH`, that starts the real one
with `--settings` for hooks (status, questions, notifications, which conversation is where)
and a status line that passes on plan limits, then runs your own. Your `~/.claude` is not
changed. Start Maeve with `MAEVE_CLAUDE_HOOKS=0` to go without; there is then no status from hooks.

Terminal escape sequences work too: OSC 9;4 progress, OSC 9, OSC 99 and OSC 777 notifications.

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
Phosphor, Amber CRT, Glass, Paper, Firelight and Spectrum. The window and its menus are dark
or light as the theme is. Turn on **Match system** to have a dark and a light theme instead,
switching when the system does. To refresh the Ghostty set, run
`node scripts/ghostty-themes.js [THEMES_DIR]`.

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
