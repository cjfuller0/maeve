# Maeve

**Run any mix of coding agents side by side, and know what is safe to merge.**
A terminal for macOS and Linux, for Claude Code, Codex, OpenCode, Gemini and others.

![Two agents start on branches of their own; one asks something and is answered; a CI failure goes back to its agent; another vendor reviews the work; it is merged](docs/demo.gif)

<sub>The real app; the agents, GitHub and usage figures in this recording are samples.</sub>

- **See who needs you.** Every agent's status in one sidebar. Answer any of them without leaving what you are doing.
- **They don't get in each other's way.** Each gets a branch and a folder of its own, with your `.env` files and packages.
- **Know what can land.** Which branches merge, which clash, what fails, and in what order. One vendor's agent reviews another's work.
- **Nothing stops.** Agents carry on when you quit or update Maeve, on servers over SSH too.
- **Yours.** No account. Your agents' own configuration isn't touched.

## Install

macOS (Apple silicon or Intel) and Linux (x86_64 or ARM):

```sh
curl -fsSL https://raw.githubusercontent.com/cjfuller0/maeve/main/install.sh | sh
```

Then:

```sh
maeve            # open Maeve
maeve .          # open a workspace here (in a running Maeve, or start it)
maeve update     # install the latest version
maeve doctor     # are your agents and tools ready?
maeve uninstall  # remove it (sessions and settings stay)
```

The app goes in `/Applications` on macOS (`~/Applications` if that isn't writable) and in
`~/.local/share/maeve` on Linux, with a menu entry; the `maeve` command goes in `~/.local/bin`.
macOS builds aren't notarized yet; the installer clears the download quarantine so it opens.

Something not right? `maeve doctor` says which agents and tools are ready, and what to do if not.

## Everything it does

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
  Agent status, review, files, worktrees and git info work there too.
- **Browser pane** beside the terminals: click a listening port to open it. Agents can read
  and drive the page with `maeve browser`. Click with the keyboard, see a page at a phone's
  size, and open your own servers' self-signed certificates.
- **Review pane**: what changed in the repository, live. Click a line to comment, and send
  the comments to the agent. Commit all or some of the files, discard changes, pull, push and
  look through the history.
- **Ready to Land**: every branch your agents work on, whichever vendor's, in one list: which
  can go into main now, what is in the way of the others (conflicts, failing tests or CI, work
  that isn't committed), which two don't go together, and in what order. Land one with a click,
  or ask its agent to sort it out: when CI failed, *Ask to Fix* sends it what failed, picked from
  the log (also in a workspace's right-click menu). Maeve merges on this computer only and never pushes.
- **Second opinion**: another vendor's agent reviews what one made (Codex checks Claude, and the
  other way round), without being able to change anything. Send its answer back with a click.
- **On your phone**: a web page with your agents, to answer their questions and tell them what to
  do next, over Tailscale or your local network. Off until you turn it on (*Use from Your Phone…*).
- **Files pane**: the project's files, an editor, and search in all of them. Ctrl/Cmd+click a
  path in a terminal to open it at the line, here or in your own editor (`open-files-in`).
  Markdown shows as a page, with Mermaid diagrams; pictures, films and PDFs open too.
- **Search everywhere**: the text of every terminal, and past Claude Code and Codex
  conversations, which it opens again.
- **Command marks** (bash, zsh, fish): jump from one command to the next, copy the last one's
  output, or give it to an agent with `maeve read PANE --last`.
- **Notes** for each workspace, which agents can add to with `maeve note`.
- **Attach from anywhere**: `maeve attach` shows a terminal in another one, for example over
  ssh from a phone.
- **Git worktrees**: a workspace on a branch in a folder of its own, in one step, with your
  `.env` files and the packages installed ([more](#new-worktrees)).
  Closing it offers to remove the folder once everything in it is committed.
- **Archive** a workspace: its programs end, and it comes back from the command palette with its
  layout and agents' conversations.
- **Command palette**, with your own commands and each project's.
- **Drop files** on a terminal to type their paths; coding agents attach them.
- **Agent status** in the sidebar: Claude Code shows *Running / Needs input / Ready*
  through hooks Maeve adds automatically; any tool can set its own with `maeve set-status`.
  OpenCode's comes from a plugin Maeve passes it, once OpenCode has its plugin package (it
  installs that itself with your first plugin). Codex, Gemini, Cursor, Copilot and others have
  one too, from their log or screen.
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
- **Your look**: a theme or icon for one workspace, see-through windows, the colours of
  statuses, and *Only the Terminals* to hide everything else.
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
`confirm-close = never`; `working` asks only while an agent there is busy. A group closes with
all its workspaces from the ✕ on its header (or a middle-click); that always asks first, and
says how many would close.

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
maeve ready [--json]                      every branch agents work on, and what is in its way
maeve opinion [PANE] [--with codex|claude|own]   another agent's review of what this one made
maeve note [PANE] [TEXT]                  the workspace's notes: read, or add a line
maeve zoom | swap | resize | move         arrange panes; so does maeve layout tiled | main-vertical | ...
maeve workspace [PANE] [--name N] [--color C] [--about TEXT] [--theme T] [--icon I] [--pin] ...
maeve resume set COMMAND...               what this terminal runs again after a reboot
maeve events                              what happens, as JSON lines
maeve completion bash | zsh | fish        for terminals outside Maeve; its own have it
maeve config import-ghostty               take over font, colours and keys from Ghostty
maeve set-status KEY VALUE [--icon I] [--color C] [--priority N]
maeve clear-status KEY
maeve set-progress 0.0-1.0 [--label L] / maeve clear-progress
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
# also: hover, scroll, get, press, console, size, eval, cdp (maeve help browser)
```

### Your own commands

Lines of `Name = command` in `~/.config/maeve/commands`, or in a project's `.maeve/commands`,
show in the command palette and run in a new tab.

### New worktrees

A new worktree gets the main checkout's `.env` and `.env.*` files, if git ignores them. To choose
others, put a `.worktreeinclude` at the project's top, written like a `.gitignore`: what it names
is copied instead, again only if git ignores it. Nothing is overwritten.

Then a command runs in a *Setup* tab, which closes when it went well: the project's own
`.maeve/setup` (a shell script, committed), or else what its lock file calls for, such as `npm ci`.
Maeve asks before the first time, and again when the project changes it. The agent doesn't wait
for it. To change your answer, use *Worktree Setup…* in the command palette; `setup-worktrees = false`
turns it all off. `maeve worktree` never asks: it says so when the command isn't allowed yet.

### When something happens

`maeve events` prints a JSON line for each notification, change of status, and pane that opens
or closes, for a script to act on.

### What Maeve adds to Claude Code

In Maeve's terminals `claude` is a small script, first on `PATH`, that starts the real one
with `--settings` for hooks (status, questions, notifications, which conversation is where)
and a status line that passes on plan limits, then runs your own. Your `~/.claude` is not
changed. Start Maeve with `MAEVE_CLAUDE_HOOKS=0` to go without; there is then no status from hooks.

OpenCode gets its plugin the same way, through its environment (`MAEVE_AGENT_HOOKS=0` to go without).

Terminal escape sequences work too: OSC 9;4 progress, OSC 9, OSC 99 and OSC 777 notifications.

### On your phone

*Use from Your Phone…* in the command palette shows a QR code. The page lists the agents, what
they ask and what they show; it can answer them and give a waiting one its next prompt. Plain
shells aren't shown and can't be typed in. It works while Maeve is open, and doesn't send
notifications to the phone.

Whoever has the link can tell your agents what to do, so treat it like a password; *New Link* ends
the old one. Over Tailscale it is encrypted. On the local network it is **not**: someone else on
that network could read along and take the link over.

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

`MAEVE_STATE_DIR` and `MAEVE_RUNTIME_DIR` run an instance with its own
state, settings file and socket.

## Licence

[MIT](LICENSE). What it contains of others: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
