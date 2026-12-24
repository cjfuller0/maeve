// Every command with a name, and its shortcut: [name, macOS, Linux]. The menus, the
// command palette and the `shortcuts` setting all go by this list.
const COMMANDS = {
  "command-palette": ["Command Palette…", "Cmd+Shift+P", "Ctrl+Shift+P"],
  "new-workspace": ["New Workspace", "Cmd+T", "Ctrl+Shift+T"],
  "new-child-workspace": ["New Child Workspace", "Cmd+Alt+T", "Ctrl+Shift+N"],
  "new-ssh-workspace": ["New SSH Workspace…", "Cmd+Shift+S", "Ctrl+Shift+S"],
  "new-window": ["New Window", "Cmd+N", "Ctrl+Shift+Alt+N"],
  "to-new-window": ["Move Workspace to a New Window", null, null],
  "new-local-workspace": ["New Workspace on This Computer", null, null],
  "new-worktree": ["New Git Worktree…", "Cmd+Shift+Y", "Ctrl+Shift+Y"],
  "worktree-setup": ["Worktree Setup…", null, null],
  "new-group": ["New Group", "Cmd+Shift+G", "Ctrl+Shift+G"],
  "new-tab": ["New Tab", "Cmd+Shift+O", "Ctrl+Shift+O"],
  "next-tab": ["Next Tab", "Ctrl+PageDown", "Ctrl+PageDown"],
  "prev-tab": ["Previous Tab", "Ctrl+PageUp", "Ctrl+PageUp"],
  "split-right": ["Split Right", "Cmd+D", "Ctrl+Shift+D"],
  "split-down": ["Split Down", "Cmd+Shift+D", "Ctrl+Shift+E"],
  "open-browser": ["Open Browser", "Cmd+Shift+L", "Ctrl+Shift+L"],
  "ready-to-land": ["Ready to Land", "Cmd+Shift+Alt+L", "Ctrl+Shift+Alt+L"],
  welcome: ["Getting Started…", null, null],
  phone: ["Use from Your Phone…", null, null],
  "second-opinion": ["Second Opinion on the Changes", null, null],
  "review-changes": ["Review Changes", "Cmd+Shift+J", "Ctrl+Shift+J"],
  "open-files": ["Files", "Cmd+Shift+E", "Ctrl+Shift+Alt+E"],
  "find-in-files": ["Find in Files…", "Cmd+Shift+F", "Ctrl+Shift+Alt+F"],
  "close-workspace": ["Close Workspace", "Cmd+Shift+W", "Ctrl+Shift+Alt+W"],
  "reopen-closed": ["Reopen Closed Pane or Workspace", "Cmd+Shift+Alt+T", "Ctrl+Shift+Alt+T"],
  "zoom-pane": ["Zoom Pane", "Cmd+Shift+Enter", "Ctrl+Shift+Enter"],
  "pane-to-tab": ["Move Pane to a New Tab", null, null],
  "resize-left": ["Resize Pane Left", "Cmd+Shift+Alt+Left", "Ctrl+Shift+Left"],
  "resize-right": ["Resize Pane Right", "Cmd+Shift+Alt+Right", "Ctrl+Shift+Right"],
  "resize-up": ["Resize Pane Up", "Cmd+Shift+Alt+Up", "Ctrl+Shift+Up"],
  "resize-down": ["Resize Pane Down", "Cmd+Shift+Alt+Down", "Ctrl+Shift+Down"],
  "even-panes": ["Tile Panes Evenly", null, null],
  "pane-numbers": ["Go to Pane by Number", "Cmd+Shift+;", "Ctrl+Shift+;"],
  "flash-pane": ["Flash the Focused Pane", null, null],
  "broadcast": ["Type in Every Pane of the Tab", null, null],
  "toggle-unread": ["Mark as Unread or Read", "Cmd+Alt+U", "Ctrl+Shift+Alt+U"],
  "archive-workspace": ["Archive Workspace", null, null],
  "mark-all-read": ["Mark All as Read", null, null],
  "copy-mode": ["Select with the Keyboard", "Cmd+Shift+Space", "Ctrl+Shift+Space"],
  "sleep-agent": ["Put Agent to Sleep", null, null],
  "browser-bookmark": ["Browser: Bookmark", "Cmd+Alt+B", "Ctrl+Alt+B"],
  "browser-address": ["Browser: Address", "Cmd+L", "Ctrl+L"],
  "browser-back": ["Browser: Back", "Cmd+[", "Alt+Left"],
  "browser-forward": ["Browser: Forward", "Cmd+]", "Alt+Right"],
  "browser-reload": ["Browser: Reload", "Cmd+R", "Ctrl+R"],
  "browser-hints": ["Browser: Click with the Keyboard", "Cmd+Alt+F", "Ctrl+Alt+F"],
  "browser-devtools": ["Browser: Developer Tools", "Cmd+Alt+I", "F12"],
  "close-pane": ["Close Pane", "Cmd+W", "Ctrl+Shift+W"],
  "rename-workspace": ["Rename Workspace…", "Cmd+Shift+R", "Ctrl+Shift+R"],
  "next-workspace": ["Next Workspace", "Cmd+Shift+]", "Ctrl+Shift+]"],
  "prev-workspace": ["Previous Workspace", "Cmd+Shift+[", "Ctrl+Shift+["],
  "move-workspace-down": ["Move Workspace Down", "Cmd+Ctrl+Down", "Ctrl+Shift+PageDown"],
  "move-workspace-up": ["Move Workspace Up", "Cmd+Ctrl+Up", "Ctrl+Shift+PageUp"],
  "indent-workspace": ["Indent Workspace", "Cmd+Ctrl+Right", "Ctrl+Shift+Alt+Right"],
  "outdent-workspace": ["Outdent Workspace", "Cmd+Ctrl+Left", "Ctrl+Shift+Alt+Left"],
  "toggle-subtree": ["Collapse or Expand Children", "Cmd+Ctrl+.", "Ctrl+Shift+."],
  "jump-unread": ["Jump to Unread", "Cmd+Shift+U", "Ctrl+Shift+U"],
  "notifications": ["Notifications", "Cmd+Shift+I", "Ctrl+Shift+I"],
  "toggle-sidebar": ["Toggle Sidebar", "Cmd+Shift+B", "Ctrl+Shift+B"],
  "settings": ["Settings…", "Cmd+,", "Ctrl+Shift+,"],
  "themes": ["Themes…", "Cmd+Shift+K", "Ctrl+Shift+K"],
  "copy": ["Copy", "Cmd+C", "Ctrl+Shift+C"],
  "paste": ["Paste", "Cmd+V", "Ctrl+Shift+V"],
  "select-all": ["Select All", "Cmd+A", "Ctrl+Shift+A"],
  "clear": ["Clear Buffer", "Cmd+K", null],
  "find": ["Find…", "Cmd+F", "Ctrl+Shift+F"],
  "prev-prompt": ["Previous Command", "Cmd+Up", "Ctrl+Shift+Alt+Up"],
  "next-prompt": ["Next Command", "Cmd+Down", "Ctrl+Shift+Alt+Down"],
  "copy-output": ["Copy the Last Command's Output", null, null],
  "select-output": ["Select a Command's Output", null, null],
  "notes": ["Notes", "Cmd+Alt+N", "Ctrl+Alt+N"],
  "copy-one-line": ["Copy as One Line", "Cmd+Shift+Alt+C", "Ctrl+Shift+Alt+C"],
  "last-workspace": ["Last Used Workspace", "Ctrl+Tab", "Ctrl+Tab"],
  "focus-mode": ["Only the Terminals", "Cmd+Shift+Alt+Enter", "Ctrl+Shift+Alt+Enter"],
  "workspace-theme": ["Theme for This Workspace…", null, null],
  "workspace-icon": ["Icon for This Workspace…", null, null],
  "reveal-folder": ["Show Folder in the File Manager", null, null],
  "search-everywhere": ["Search Everywhere…", "Cmd+Shift+H", "Ctrl+Shift+H"],
  "find-next": ["Find Next", "Cmd+G", "F3"],
  "find-prev": ["Find Previous", "Cmd+Shift+Alt+G", "Shift+F3"],
  "font-bigger": ["Bigger Text", "Cmd+=", "Ctrl+Shift+="],
  "font-smaller": ["Smaller Text", "Cmd+-", "Ctrl+Shift+-"],
  "font-reset": ["Actual Size", "Cmd+0", "Ctrl+Shift+0"],
  "focus-left": ["Focus Pane Left", "Cmd+Alt+Left", "Ctrl+Alt+Left"],
  "focus-right": ["Focus Pane Right", "Cmd+Alt+Right", "Ctrl+Alt+Right"],
  "focus-up": ["Focus Pane Up", "Cmd+Alt+Up", "Ctrl+Alt+Up"],
  "focus-down": ["Focus Pane Down", "Cmd+Alt+Down", "Ctrl+Alt+Down"],
  "next-pane": ["Focus Next Pane", "Cmd+Alt+]", "Ctrl+Alt+]"],
  "prev-pane": ["Focus Previous Pane", "Cmd+Alt+[", "Ctrl+Alt+["],
  "rename-tab": ["Rename Tab…", null, null],
  "mute-workspace": ["Mute or Unmute Workspace", null, null],
  "quit-stop": ["Quit and Stop Everything", null, null],
};

const MODS = { cmd: "Cmd", command: "Cmd", ctrl: "Ctrl", control: "Ctrl", alt: "Alt", option: "Alt", shift: "Shift", super: "Super", meta: "Super" };
const NAMED = ["Up", "Down", "Left", "Right", "PageUp", "PageDown", "Home", "End", "Insert", "Delete", "Backspace", "Enter", "Tab", "Space", "Escape", "Plus"];

/** Whether Option is Alt for programs (or types characters), given the option-key setting and
 * the side it was pressed on: 1 left, 2 right. */
function optionIsAlt(setting, side) {
  if (setting === "left-alt") return side !== 2;
  if (setting === "right-alt") return side === 2;
  return setting !== "text";
}

const ORDER = ["Ctrl", "Alt", "Shift", "Super", "Cmd"];

/** A shortcut in its usual spelling, or {error}. It needs a modifier, or to be an F key. */
function readShortcut(text) {
  const parts = String(text).trim().replace(/\+\+$/, "+Plus").split("+").map((x) => x.trim());
  const key = parts.pop();
  const mods = parts.map((m) => MODS[m.toLowerCase()]);
  const named = NAMED.find((n) => n.toLowerCase() === key.toLowerCase());
  const fkey = /^f([1-9]|1\d|2[0-4])$/i.test(key);
  if (mods.includes(undefined) || !(named || fkey || /^[\x21-\x7e]$/.test(key))) return { error: `"${text}" is not a shortcut (like Ctrl+Shift+X or F12)` };
  if (!fkey && !mods.some((m) => m !== "Shift")) return { error: `"${text}" needs Ctrl, Alt or Cmd, or you couldn't type it any more` };
  return { value: [...ORDER.filter((m) => mods.includes(m)), named || key.toUpperCase()].join("+") };
}

/** "split-right: Ctrl+Alt+S, find: none" -> {map: {command: shortcut or null}} or {error}. */
function readShortcuts(text) {
  const map = {};
  // a comma can be a shortcut's key too: only one before the next "name:" separates
  for (const item of String(text || "").split(/,\s*(?=[a-z-]+\s*:)/i).filter((x) => x.trim())) {
    const m = item.match(/^\s*([a-z-]+)\s*:\s*(.+?)\s*$/i);
    if (!m) return { error: `expected "command: shortcut", found "${item.trim()}"` };
    const cmd = m[1].toLowerCase();
    if (!Object.hasOwn(COMMANDS, cmd)) return { error: `no command is called "${cmd}" (see them with: maeve config keys)` };
    if (m[2].toLowerCase() === "none") map[cmd] = null;
    else {
      const r = readShortcut(m[2]);
      if (r.error) return r;
      map[cmd] = r.value;
    }
  }
  return { map };
}

/** "Ctrl+PageUp, Ctrl+PageDown" -> {list} or {error}. */
function readKeyList(text) {
  const list = [];
  for (const item of String(text || "").split(/,\s+/).filter((x) => x.trim())) {
    const r = readShortcut(item);
    if (r.error) return r;
    list.push(r.value);
  }
  return { list };
}

/** command -> shortcut, with the user's own. A shortcut they reuse leaves its old command. */
function shortcuts(mac, text) {
  const own = readShortcuts(text).map || {};
  const taken = new Set(Object.values(own));
  const inOrder = (key) => key && readShortcut(key).value;
  const out = {};
  for (const [cmd, [, m, l]] of Object.entries(COMMANDS)) {
    const usual = mac ? m : l;
    out[cmd] = cmd in own ? own[cmd] : taken.has(inOrder(usual)) ? null : usual;
  }
  return out;
}

/** What full-screen programs get instead of Maeve: what the setting says, and F3, which is
 * theirs in htop, mc and others, unless Find Next has another key. */
function fullScreenKeys(mac, text, own) {
  const all = shortcuts(mac, own);
  return [...(readKeyList(text).list || []), ...[all["find-next"], all["find-prev"]].filter((k) => /^(Shift\+)?F\d+$/.test(k || ""))];
}

const PLACES = { "[": "BracketLeft", "]": "BracketRight", ";": "Semicolon", "'": "Quote", ",": "Comma", ".": "Period", "/": "Slash", "\\": "Backslash", "`": "Backquote", "-": "Minus", "=": "Equal" };

/** The keys for workspace (or tab) 1 to 9: ["Alt+1", ...], or [] for none. */
function numberKeys(mac, how) {
  const mods = how === "auto" ? (mac ? "Cmd" : "Alt") : how === "none" || !how ? null : how.split("+").map((m) => MODS[m]).join("+");
  return mods ? Array.from({ length: 9 }, (_, i) => `${mods}+${i + 1}`) : [];
}

/** Whether a keydown event is this shortcut. */
function pressed(e, shortcut) {
  if (!shortcut) return false;
  const parts = shortcut.split("+");
  const key = parts.pop();
  const want = (m) => parts.includes(m);
  if (e.ctrlKey !== want("Ctrl") || e.altKey !== want("Alt") || e.shiftKey !== want("Shift") || e.metaKey !== (want("Cmd") || want("Super"))) return false;
  const names = { Up: "ArrowUp", Down: "ArrowDown", Left: "ArrowLeft", Right: "ArrowRight", Space: " ", Plus: "+" };
  if ((names[key] || key).toLowerCase() === e.key.toLowerCase()) return true;
  // with Shift or Alt the key says something else, and in Cyrillic, Greek or Korean always:
  // go by where it is
  if (PLACES[key] && e.key.length === 1 && e.key > "\x7f") return e.code === PLACES[key];
  return /^[A-Z]$/.test(key) ? e.code === `Key${key}` : /^\d$/.test(key) ? e.code === `Digit${key}` : false;
}

/** Only while a browser pane has the focus: a terminal needs those keys itself. */
const IN_BROWSER = Object.keys(COMMANDS).filter((c) => c.startsWith("browser-"));

module.exports = { numberKeys, optionIsAlt, COMMANDS, IN_BROWSER, readShortcut, readShortcuts, readKeyList, shortcuts, fullScreenKeys, pressed };
