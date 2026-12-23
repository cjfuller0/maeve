// The application menu. On macOS it is the native menu bar and shortcuts use Cmd, like
// Terminal and iTerm. On Linux the menu bar stays hidden (Alt shows it) and shortcuts
// are Maeve's Ctrl+Shift ones, which leave every Ctrl key to the terminal.
const { app, Menu } = require("electron");

const IS_MAC = process.platform === "darwin";

/** command -> [mac accelerator, linux accelerator] */
const KEYS = {
  "new-workspace": ["Cmd+T", "Ctrl+Shift+T"],
  "new-child-workspace": ["Cmd+Alt+T", "Ctrl+Shift+N"],
  "new-group": ["Cmd+Shift+G", "Ctrl+Shift+G"],
  "split-right": ["Cmd+D", "Ctrl+Shift+D"],
  "split-down": ["Cmd+Shift+D", "Ctrl+Shift+E"],
  "close-pane": ["Cmd+W", "Ctrl+Shift+W"],
  "rename-workspace": ["Cmd+Shift+R", "Ctrl+Shift+R"],
  "next-workspace": ["Cmd+Shift+]", "Ctrl+Shift+]"],
  "prev-workspace": ["Cmd+Shift+[", "Ctrl+Shift+["],
  "move-workspace-down": ["Cmd+Ctrl+Down", "Ctrl+Shift+PageDown"],
  "move-workspace-up": ["Cmd+Ctrl+Up", "Ctrl+Shift+PageUp"],
  "indent-workspace": ["Cmd+Ctrl+Right", "Ctrl+Shift+Alt+Right"],
  "outdent-workspace": ["Cmd+Ctrl+Left", "Ctrl+Shift+Alt+Left"],
  "toggle-subtree": ["Cmd+Ctrl+.", "Ctrl+Shift+."],
  "jump-unread": ["Cmd+Shift+U", "Ctrl+Shift+U"],
  "notifications": ["Cmd+Shift+I", "Ctrl+Shift+I"],
  "toggle-sidebar": ["Cmd+Shift+B", "Ctrl+Shift+B"],
  "settings": ["Cmd+,", "Ctrl+Shift+,"],
  "themes": ["Cmd+Shift+K", "Ctrl+Shift+K"],
  "copy": ["Cmd+C", "Ctrl+Shift+C"],
  "paste": ["Cmd+V", "Ctrl+Shift+V"],
  "select-all": ["Cmd+A", "Ctrl+Shift+A"],
  "clear": ["Cmd+K", null],
  "find": ["Cmd+F", "Ctrl+Shift+F"],
  "font-bigger": ["Cmd+=", "Ctrl+Shift+="],
  "font-smaller": ["Cmd+-", "Ctrl+Shift+-"],
  "font-reset": ["Cmd+0", "Ctrl+Shift+0"],
  "focus-left": ["Cmd+Alt+Left", "Ctrl+Alt+Left"],
  "focus-right": ["Cmd+Alt+Right", "Ctrl+Alt+Right"],
  "focus-up": ["Cmd+Alt+Up", "Ctrl+Alt+Up"],
  "focus-down": ["Cmd+Alt+Down", "Ctrl+Alt+Down"],
};
const key = (cmd) => KEYS[cmd][IS_MAC ? 0 : 1] || undefined;

function buildMenu(run) {
  const item = (label, cmd, arg) => ({ label, accelerator: key(cmd), click: () => run(cmd, arg) });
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
        { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }],
    }] : []),
    {
      label: "Shell",
      submenu: [
        item("New Workspace", "new-workspace"),
        item("New Child Workspace", "new-child-workspace"),
        item("New Group", "new-group"),
        { type: "separator" },
        item("Split Right", "split-right"),
        item("Split Down", "split-down"),
        { type: "separator" },
        item("Rename Workspace…", "rename-workspace"),
        item("Close Pane", "close-pane"),
        ...(IS_MAC ? [] : [{ type: "separator" }, { role: "quit", accelerator: "Ctrl+Shift+Q" }]),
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
        ...(IS_MAC ? [item("Clear Buffer", "clear")] : [{ type: "separator" }, item("Settings…", "settings")]),
      ],
    },
    {
      label: "View",
      submenu: [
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
        item("Next Workspace", "next-workspace"),
        item("Previous Workspace", "prev-workspace"),
        item("Move Workspace Up", "move-workspace-up"),
        item("Move Workspace Down", "move-workspace-down"),
        item("Indent Workspace", "indent-workspace"),
        item("Outdent Workspace", "outdent-workspace"),
        item("Collapse or Expand Children", "toggle-subtree"),
        item("Jump to Unread", "jump-unread"),
        { type: "separator" },
        item("Focus Pane Left", "focus-left"),
        item("Focus Pane Right", "focus-right"),
        item("Focus Pane Up", "focus-up"),
        item("Focus Pane Down", "focus-down"),
        { type: "separator" },
        ...workspaces,
        ...(IS_MAC ? [{ type: "separator" }, { role: "minimize" }, { role: "zoom" }, { role: "front" }] : []),
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

module.exports = { buildMenu, KEYS };
