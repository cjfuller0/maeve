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

The app goes in `/Applications` on macOS and `~/.local/share/maeve` on Linux; the `maeve` command
goes in `~/.local/bin`. macOS builds aren't notarized yet; the installer clears the download
quarantine so that it opens.

## What it does

**Agents**
- **Status** of each in the sidebar: running, needs input or ready. Notifications when one needs you,
  and its question can be answered right there.
- **Ready to Land**: every branch agents work on, what is in its way (conflicts, failing tests or CI,
  uncommitted work), and the order to merge in. *Ask to Fix* sends an agent what failed in CI.
  Maeve merges on this computer only and never pushes.
- **Second opinion**: another vendor's agent reviews the work, without being able to change it.
- **Worktrees**: a branch in a folder of its own, in one step, with your `.env` files and packages ([more](#new-worktrees)).
- **On your phone**: answer agents over Tailscale or your local network. Off until you turn it on;
  [read this first](#on-your-phone).

**Workspaces**
- **Split panes, tabs, groups and windows**, with a live preview of each workspace in the sidebar.
- **Nothing stops**: programs keep running when you quit or update Maeve, and layouts and
  Claude Code and Codex conversations come back after a restart.
- **SSH**: terminals on a server survive a dropped connection. The server only needs Python 3.
- **Beside the terminal**: a browser that agents can drive, a review pane for changes and commits,
  a files pane with an editor, and notes.

**At a glance**
- Git branch, pull request, CI, failing tests, Jira tickets and listening ports for each workspace.
- CPU, memory and GPU, and how much you use each vendor, with plan limits where available.
- Search across every terminal and past conversations, a command palette, and 800+ themes.

[Every feature in detail](docs/guide.md#everything-it-does)

## Shortcuts

| | macOS | Linux |
|---|---|---|
| Command palette | ⌘⇧P | Ctrl+Shift+P |
| New workspace / worktree | ⌘T / ⌘⇧Y | Ctrl+Shift+T / Y |
| New tab | ⌘⇧O | Ctrl+Shift+O |
| Split right / down | ⌘D / ⌘⇧D | Ctrl+Shift+D / E |
| Close pane / workspace | ⌘W / ⌘⇧W | Ctrl+Shift+W / Ctrl+Shift+Alt+W |
| Workspace 1–9 | ⌘1–9 | Alt+1–9 |
| Notifications | ⌘⇧I | Ctrl+Shift+I |
| Browser / review changes | ⌘⇧L / ⌘⇧J | Ctrl+Shift+L / J |
| Search everywhere | ⌘⇧H | Ctrl+Shift+H |
| Settings | ⌘, | Ctrl+Shift+, |

[All of them, and how to change them](docs/guide.md#shortcuts)

## The `maeve` command

Scripts and agents can run other agents, by the id that `split`, `tab` and `new` print:

```sh
pane=$(maeve split right claude)
maeve send $pane "Write tests for parser.js"
maeve wait $pane                    # until it's idle (exit code 3: it asks something)
maeve read $pane --lines 50
maeve key $pane down enter          # answer a menu
```

Also useful:

```sh
maeve worktree BRANCH claude        # an agent on a branch of its own
maeve ready                         # what can be merged, and what is in the way
maeve opinion                       # another agent's review of this one's work
maeve browser open 3000             # then snapshot, click, fill, screenshot …
maeve ssh HOST                      # a workspace on a server
```

`maeve help` lists the rest, and [the guide](docs/guide.md#the-maeve-command) covers your own
commands and events.

## New worktrees

A new worktree gets the main checkout's `.env` and `.env.*` files, if git ignores them. To choose
others, put a `.worktreeinclude` at the project's top, written like a `.gitignore`: what it names
is copied instead, again only if git ignores it. Nothing is overwritten.

Then a command runs in a *Setup* tab, which closes when it went well: the project's own
`.maeve/setup` (a shell script, committed), or else what its lock file calls for, such as `npm ci`.
Maeve asks before the first time, and again when the project changes it. The agent doesn't wait
for it. To change your answer, use *Worktree Setup…* in the command palette; `setup-worktrees = false`
turns it all off. `maeve worktree` never asks: it says so when the command isn't allowed yet.

## What Maeve adds to Claude Code

In Maeve's terminals `claude` is a small script, first on `PATH`, that starts the real one
with `--settings` for hooks (status, questions, notifications, which conversation is where)
and a status line that passes on plan limits, then runs your own. Your `~/.claude` is not
changed. Start Maeve with `MAEVE_CLAUDE_HOOKS=0` to go without; there is then no status from hooks.

OpenCode gets its plugin the same way, through its environment (`MAEVE_AGENT_HOOKS=0` to go without).

Terminal escape sequences work too: OSC 9;4 progress, OSC 9, OSC 99 and OSC 777 notifications.

## On your phone

*Use from Your Phone…* in the command palette shows a QR code. The page lists the agents, what
they ask and what they show; it can answer them and give a waiting one its next prompt. Plain
shells aren't shown and can't be typed in. It works while Maeve is open, and doesn't send
notifications to the phone.

Whoever has the link can tell your agents what to do, so treat it like a password; *New Link* ends
the old one. Over Tailscale it is encrypted. On the local network it is **not**: someone else on
that network could read along and take the link over.

## Settings

Settings are in the app (the sliders button) and in one commented file, `~/.config/maeve/maeve.conf`.
[More](docs/guide.md#settings)

## Development

```sh
npm install
npm start             # run it
npm test              # unit tests
npm run test:e2e      # the real app, headless, driven by Playwright
npm run dist          # build the app into release/
```

`MAEVE_STATE_DIR` and `MAEVE_RUNTIME_DIR` run an instance with its own state, settings and socket.
Pushing a tag like `v0.4.0` builds a release.

## Licence

[MIT](LICENSE). What it contains of others: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
