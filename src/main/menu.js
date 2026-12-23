// The application menu. On macOS it is the native menu bar and shortcuts use Cmd, like
// Terminal and iTerm. On Linux the menu bar stays hidden (Alt shows it) and shortcuts
// are Maeve's Ctrl+Shift ones, which leave every Ctrl key to the terminal.
const { app, Menu } = require("electron");
const { COMMANDS, IN_BROWSER, shortcuts } = require("../shared/keys");

const IS_MAC = process.platform === "darwin";

function buildMenu(run, own) {
  const keys = shortcuts(IS_MAC, own);
  const key = (cmd) => keys[cmd] || undefined;
  const used = new Set(IN_BROWSER);
  const item = (label, cmd, arg) => {
    used.add(cmd);
    return { label, accelerator: key(cmd), click: () => run(cmd, arg) };
  };
  const workspaces = [];
  for (let i = 1; i <= 9; i++) {
    workspaces.push({
      label: i === 9 ? "Last Workspace" : `Workspace ${i}`,
      accelerator: IS_MAC ? `Cmd+${i}` : `Alt+${i}`,
      click: () => run("select-workspace", i),
    });
  }
  const template = [
    ...(IS_MAC ? [{
      label: app.name,
      submenu: [{ role: "about" }, { type: "separator" }, item("Settings…", "settings"), { type: "separator" }, { role: "services" }, { type: "separator" },
        { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, item("Quit and Stop Everything", "quit-stop"), { role: "quit" }],
    }] : []),
    {
      label: "Shell",
      submenu: [
        item("New Workspace", "new-workspace"),
        item("New Child Workspace", "new-child-workspace"),
        item("New SSH Workspace…", "new-ssh-workspace"),
        item("New Workspace on This Computer", "new-local-workspace"),
        item("New Group", "new-group"),
        item("New Window", "new-window"),
        item("Move Workspace to a New Window", "to-new-window"),
        { type: "separator" },
        item("New Git Worktree…", "new-worktree"),
        { type: "separator" },
        item("Continue on a Server…", "continue-on-server"),
        item("Bring Back to This Computer…", "bring-back"),
        item("New Tab", "new-tab"),
        { type: "separator" },
        item("Split Right", "split-right"),
        item("Split Down", "split-down"),
        item("Open Browser", "open-browser"),
        item("Review Changes", "review-changes"),
        item("Files", "open-files"),
        item("Notes", "notes"),
        item("Save Layout…", "save-layout"),
        { type: "separator" },
        item("Rename Workspace…", "rename-workspace"),
        item("Close Pane", "close-pane"),
        item("Close Workspace", "close-workspace"),
        item("Reopen Closed Pane or Workspace", "reopen-closed"),
        item("Archive Workspace", "archive-workspace"),
        ...(IS_MAC ? [] : [{ type: "separator" }, item("Quit and Stop Everything", "quit-stop"), { role: "quit", accelerator: "Ctrl+Shift+Q" }]),
      ],
    },
    {
      label: "Edit",
      submenu: [
        item("Copy", "copy"),
        item("Paste", "paste"),
        item("Select All", "select-all"),
        { type: "separator" },
        item("Find…", "find"),
        item("Search Everywhere…", "search-everywhere"),
        item("Find Next", "find-next"),
        item("Find Previous", "find-prev"),
        item("Find in Files…", "find-in-files"),
        item("Select with the Keyboard", "copy-mode"),
        item("Previous Command", "prev-prompt"),
        item("Next Command", "next-prompt"),
        item("Copy the Last Command's Output", "copy-output"),
        item("Select a Command's Output", "select-output"),
        ...(IS_MAC ? [item("Clear Buffer", "clear")] : [{ type: "separator" }, item("Settings…", "settings")]),
      ],
    },
    {
      label: "View",
      submenu: [
        item("Command Palette…", "command-palette"),
        item("Toggle Sidebar", "toggle-sidebar"),
        item("Notifications", "notifications"),
        item("Themes…", "themes"),
        { type: "separator" },
        item("Bigger Text", "font-bigger"),
        item("Smaller Text", "font-smaller"),
        item("Actual Size", "font-reset"),
        { type: "separator" },
        { role: "togglefullscreen" },
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" }]),
      ],
    },
    {
      label: "Window",
      submenu: [
        item("Next Tab", "next-tab"),
        item("Previous Tab", "prev-tab"),
        item("Next Workspace", "next-workspace"),
        item("Previous Workspace", "prev-workspace"),
        item("Move Workspace Up", "move-workspace-up"),
        item("Move Workspace Down", "move-workspace-down"),
        item("Indent Workspace", "indent-workspace"),
        item("Outdent Workspace", "outdent-workspace"),
        item("Collapse or Expand Children", "toggle-subtree"),
        item("Jump to Unread", "jump-unread"),
        item("Mark All as Read", "mark-all-read"),
        { type: "separator" },
        item("Focus Pane Left", "focus-left"),
        item("Focus Pane Right", "focus-right"),
        item("Focus Pane Up", "focus-up"),
        item("Focus Pane Down", "focus-down"),
        item("Focus Next Pane", "next-pane"),
        item("Focus Previous Pane", "prev-pane"),
        item("Go to Pane by Number", "pane-numbers"),
        { type: "separator" },
        item("Zoom Pane", "zoom-pane"),
        item("Move Pane to a New Tab", "pane-to-tab"),
        item("Tile Panes Evenly", "even-panes"),
        item("Resize Pane Left", "resize-left"),
        item("Resize Pane Right", "resize-right"),
        item("Resize Pane Up", "resize-up"),
        item("Resize Pane Down", "resize-down"),
        item("Type in Every Pane of the Tab", "broadcast"),
        { type: "separator" },
        ...workspaces,
        ...(IS_MAC ? [{ type: "separator" }, { role: "minimize" }, { role: "zoom" }, { role: "front" }] : []),
      ],
    },
  ];
  // the rest: a shortcut only works for what is in the menu
  template[template.length - 1].submenu.push({ type: "separator" }, { label: "More", submenu: Object.keys(COMMANDS).filter((c) => !used.has(c)).map((c) => item(COMMANDS[c][0], c)) });
  return Menu.buildFromTemplate(template);
}

module.exports = { buildMenu };
