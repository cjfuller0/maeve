// Dropping files on a terminal types their paths, as other terminals do. Coding agents
// turn a pasted path into an attachment (Claude Code shows [Image #1] for a picture).
const api = window.maeve;

/** A path as one shell word, escaped with backslashes like iTerm and Ghostty do. */
export function shellWord(p) {
  if (/[\x00-\x1f\x7f]/.test(p)) {
    // a line break in a name must not press Enter
    const esc = (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`;
    return `$'${p.replace(/[\\']/g, "\\$&").replace(/[\x00-\x1f\x7f]/g, esc)}'`;
  }
  return p.replace(/[^\p{L}\p{N}\p{M}_@%+=:,./-]/gu, "\\$&");
}

/** Files' paths as typed words. For a terminal on a server they are copied there first. */
async function words(paths, pane, app) {
  if (!pane.ws.ssh) return paths.map((p) => `${shellWord(p)} `).join("");
  pane.el.classList.add("uploading");
  try {
    const out = [];
    for (const p of paths) {
      const r = await api.upload(pane.id, p);
      if (r.error) app.notify(pane, "", `Could not copy ${p.split("/").pop()}: ${r.error}`);
      else out.push(`${shellWord(r.ok)} `);
    }
    return out.join("");
  } finally {
    pane.el.classList.remove("uploading");
  }
}

/** Paste the picture on the clipboard as a file on the pane's server; false if there is none. */
export async function pasteImage(pane, app) {
  const file = await api.clipboardImage();
  if (!file) return false;
  const text = await words([file], pane, app);
  if (text) pane.term.paste(text);
  return true;
}

/** What to paste for a drop: file paths, or else the dragged link or text. */
async function droppedText(dt, pane, app) {
  // read it all before the first await: the browser empties it afterwards
  const files = [...dt.files];
  const uris = dt.getData("text/uri-list").split(/\r?\n/).filter((u) => u && !u.startsWith("#"));
  const text = dt.getData("text/plain");
  if (files.length) {
    const paths = await Promise.all(files.map(async (f) => api.pathOf(f)
      // a picture dragged out of a web page has no file yet: save it to one
      || api.saveDrop(f.name, new Uint8Array(await f.arrayBuffer()))));
    return words(paths.filter(Boolean), pane, app);
  }
  if (uris.length && uris.every((u) => u.startsWith("file://"))) {
    return words(uris.map((u) => decodeURIComponent(new URL(u).pathname)), pane, app);
  }
  return text || uris.join(" ");
}

/** Let a pane take drops. Maeve's own workspace drags are left alone. */
export function acceptDrops(pane, app) {
  const { el } = pane;
  const mark = (on) => el.classList.toggle("drop-file", on);
  // in the capture phase: before xterm.js's own text box can take it
  const on = (name, fn) => el.addEventListener(name, (e) => {
    if (app.dragWs) return;
    e.preventDefault();
    e.stopPropagation();
    fn(e);
  }, true);
  const over = (e) => {
    e.dataTransfer.dropEffect = "copy";
    mark(true);
  };
  on("dragenter", over);
  on("dragover", over);
  on("dragleave", (e) => {
    if (!el.contains(e.relatedTarget)) mark(false);
  });
  on("drop", async (e) => {
    mark(false);
    const text = await droppedText(e.dataTransfer, pane, app).catch((err) => console.error("maeve: drop:", err));
    if (!text) return;
    app.focusPane(pane);
    pane.term.paste(text);
  });
}

/** A file dropped anywhere else does nothing (the default is to open it in the window). */
export function ignoreOtherDrops(app) {
  for (const name of ["dragover", "drop"]) {
    document.addEventListener(name, (e) => {
      if (app.dragWs || e.defaultPrevented || e.target.closest?.("input")) return;
      e.preventDefault();
      if (name === "dragover") e.dataTransfer.dropEffect = "none";
    });
  }
}
