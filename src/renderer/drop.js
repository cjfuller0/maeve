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

/** What to paste for a drop: file paths, or else the dragged link or text. */
async function droppedText(dt) {
  // read it all before the first await: the browser empties it afterwards
  const files = [...dt.files];
  const uris = dt.getData("text/uri-list").split(/\r?\n/).filter((u) => u && !u.startsWith("#"));
  const text = dt.getData("text/plain");
  if (files.length) {
    const paths = await Promise.all(files.map(async (f) => api.pathOf(f)
      // a picture dragged out of a web page has no file yet: save it to one
      || api.saveDrop(f.name, new Uint8Array(await f.arrayBuffer()))));
    return paths.filter(Boolean).map((p) => `${shellWord(p)} `).join("");
  }
  if (uris.length && uris.every((u) => u.startsWith("file://"))) {
    return uris.map((u) => `${shellWord(decodeURIComponent(new URL(u).pathname))} `).join("");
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
    const text = await droppedText(e.dataTransfer).catch((err) => console.error("maeve: drop:", err));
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
