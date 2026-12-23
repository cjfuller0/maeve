// `maeve attach`: use one of Maeve's terminals from another one, over ssh from a phone
// say. It talks to the terminals' keepers itself, so it works while Maeve is closed too.
"use strict";
const fs = require("fs");
const net = require("net");
const path = require("path");

const DETACH = "\x1d"; // Ctrl+]

/** Connect to every keeper: [{c, panes}]. c.on(...) is given to `listen` later. */
async function keepers(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith(".sock"));
  } catch {
    /* none */
  }
  const all = await Promise.all(names.map((f) => new Promise((resolve) => {
    const c = net.createConnection(path.join(dir, f));
    const k = { c, panes: [], on: null };
    let buf = "";
    const timer = setTimeout(() => { c.destroy(); resolve(null); }, 3000);
    c.setEncoding("utf8");
    c.on("error", () => resolve(null));
    c.on("connect", () => c.write('{"op":"hello"}\n'));
    c.on("data", (d) => {
      const lines = (buf + d).split("\n");
      buf = lines.pop();
      for (const m of lines.map((l) => JSON.parse(l))) {
        if (m.ev === "hello") {
          clearTimeout(timer);
          k.panes = m.panes;
          resolve(k);
        } else k.on?.(m);
      }
    });
  })));
  return all.filter(Boolean);
}

/** Be that terminal until it ends (resolves "ended") or the user detaches. */
function attach(k, id) {
  const { stdin, stdout } = process;
  return new Promise((resolve) => {
    const tell = (m) => k.c.write(`${JSON.stringify({ id, ...m })}\n`);
    const size = () => ({ cols: stdout.columns || 80, rows: stdout.rows || 24 });
    const done = (why) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdout.off("resize", onResize);
      k.c.destroy();
      // whatever modes the program there had set are not for this shell. The cursor is saved
      // first: leaving a second screen that isn't there would put it at the top
      stdout.write("\x1b7\x1b[?1049l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?1004l\x1b[?1l\x1b>\x1b[?25h\x1b[<u\x1b[0m\r\n");
      resolve(why);
    };
    const onResize = () => tell({ op: "resize", ...size() });
    k.on = (m) => {
      if (m.id !== id) return;
      if (m.ev === "data") stdout.write(m.data);
      else if (m.ev === "exit") done("ended");
    };
    k.c.on("close", () => done("ended"));
    stdout.write("\x1b[2J\x1b[H");
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    stdin.on("data", (d) => {
      const i = d.indexOf(DETACH);
      if (i !== 0) tell({ op: "write", data: i < 0 ? d : d.slice(0, i) });
      if (i >= 0) done("detached");
    });
    stdout.on("resize", onResize);
    tell({ op: "attach", guest: true, ...size() });
  });
}

module.exports = { keepers, attach };
