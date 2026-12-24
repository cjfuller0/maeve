// What scripts and agents can do from the `maeve` command that needs an answer: list,
// split, send, read, wait... Each takes the message and returns what the CLI prints, or
// throws an Error whose message it shows.

import { ask } from "./dialog.js";
import { toUrl } from "./browser.js";
import { landing, plain } from "./land.js";
import { choose, reply } from "./alerts.js";

const QUIET_MS = 2000; // an agent between two steps isn't finished
const START_MS = 4000; // how long something just sent may take to get going

const KEYS = {
  enter: "\r", escape: "\x1b", esc: "\x1b", tab: "\t", "shift-tab": "\x1b[Z", space: " ", backspace: "\x7f", delete: "\x1b[3~",
  up: "\x1b[A", down: "\x1b[B", right: "\x1b[C", left: "\x1b[D", home: "\x1b[H", end: "\x1b[F", "page-up": "\x1b[5~", "page-down": "\x1b[6~",
};

/** The bytes for a key's name: enter, up, ctrl-c, alt-b, or one character. */
export function keyBytes(name) {
  const k = String(name).toLowerCase();
  if (Object.hasOwn(KEYS, k)) return KEYS[k];
  const ctrl = k.match(/^(?:ctrl|c)-([a-z[\]\\^_@])$/);
  if (ctrl) return String.fromCharCode(ctrl[1].toUpperCase().charCodeAt(0) & 31);
  const alt = String(name).match(/^(?:alt|m)-(.)$/i);
  if (alt) return `\x1b${alt[1]}`;
  if ([...String(name)].length === 1) return String(name);
  throw new Error(`unknown key "${name}" (try: ${Object.keys(KEYS).join(", ")}, ctrl-c, alt-b)`);
}

/** working, needs-input or idle. */
export function paneState(p, now = Date.now()) {
  if (p.kind) return p.loading && p.kind === "browser" ? "working" : "idle";
  const agent = Object.values(p.status).find((st) => st.owner || st.seen);
  if (p.asking || agent?.color === "orange") return "needs-input";
  const busy = agent ? agent.icon === "spinner" : p.vendors.length ? !!p.activityWord : !!p.fg;
  if (busy) return "working";
  return now - (p.lastOutput || 0) < QUIET_MS || now - (p.sentAt || 0) < START_MS ? "working" : "idle";
}

/** The pane an id, the start of one, or a workspace's name means. */
export function findPane(app, ref) {
  const key = String(ref || "").trim();
  if (!key) throw new Error("which pane? (see: maeve list)");
  if (app.panesById.has(key)) return app.panesById.get(key);
  if (/^[0-9a-f]{4,}$/.test(key)) {
    const hits = [...app.panesById.values()].filter((p) => p.id.startsWith(key));
    if (hits.length === 1) return hits[0];
  }
  const named = app.allWs().filter((ws) => ws.displayName().toLowerCase() === key.toLowerCase());
  if (named.length === 1) return named[0].focused || named[0].panes[0];
  if (!named.length) throw Object.assign(new Error(`no pane "${key}" (see: maeve list)`), { elsewhere: true }); // another window may have it
  throw new Error(`${named.length} workspaces are called "${key}": use a pane id (see: maeve list)`);
}

const describe = (p) => ({
  pane: p.id, workspace: p.ws.displayName(), group: p.ws.group.name, cwd: p.cwd(), agent: p.vendors[0] || null, command: p.kind || p.fg || null,
  ...(p.kind === "browser" ? { url: p.url, title: p.title } : {}),
  title: p.title || "", name: p.ws.app.agentName(p), ws: p.ws.id, tab: p.ws.tabs.indexOf(p.ws.tabOf(p)), cols: p.term?.cols || 0, rows: p.term?.rows || 0,
  state: paneState(p), status: Object.values(p.status)[0]?.value || null,
  question: p.asking && { text: p.asking.question?.text || p.asking.text, options: p.asking.question?.options.map((o) => o.label) || [], own: p.asking.question?.options.map((o) => o.own) || [], multi: !!p.asking.question?.multi }, focused: p.ws.app.cur === p.ws && p.ws.focused === p,
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

import { NAMES, readColour } from "../shared/colours.js";

const COMMANDS = {
  list: (app) => app.allWs().flatMap((ws) => ws.panes.map(describe)),

  split(app, m) {
    const from = findPane(app, m.pane);
    return { pane: from.ws.split(m.down ? "v" : "h", { from, cwd: m.cwd, run: m.run, focus: !!m.focus }).id };
  },

  new(app, m) {
    const from = !m.group && app.panesById.get(m.from)?.ws;
    const opts = { ssh: m.ssh, cwd: m.cwd, name: m.name, run: m.run || null, select: !m.background };
    const ws = app.newWorkspace(from ? { ...opts, parent: from } : { ...opts, group: m.group ? app.findGroup(m.group) : app.groups[0], root: true });
    return { pane: ws.panes[0].id };
  },

  async worktree(app, m) {
    const from = app.panesById.get(m.from)?.ws;
    const { ws, path, problem, setup } = await app.openWorktree(m.branch, m.cwd, { parent: from || null, run: m.run, select: !m.background });
    return { pane: ws.panes[0].id, path, problem, setup };
  },

  /** A tab in the workspace of a pane. */
  tab(app, m) {
    const from = findPane(app, m.pane);
    return { pane: from.ws.newTab({ cwd: m.cwd || from.cwd(), run: m.run, focus: !m.background }).id };
  },

  async send(app, m) {
    const p = findPane(app, m.pane);
    if (!p.term) throw new Error(`that is a ${p.kind} pane, not a terminal${p.kind === "browser" ? " (see: maeve browser)" : ""}`);
    p.sentAt = Date.now();
    if (m.keys) for (const k of m.keys.map(keyBytes)) p.input(k);
    if (m.text) p.term.paste(m.text);
    if (m.enter) {
      await sleep(150); // agents take an Enter that comes with a paste as part of it
      p.input("\r");
    }
    return { pane: p.id };
  },

  read(app, m) {
    const p = findPane(app, m.pane);
    if (m.last) {
      const last = p.marks?.last();
      if (!last) throw new Error("no command has run there since Maeve opened (or its shell doesn't say: bash, zsh and fish do)");
      return { text: last.output, last: { command: last.command, code: last.code, running: last.running } };
    }
    return { text: p.text(m.all ? Infinity : m.lines || 0) };
  },

  /** Until the pane is idle or asks for something, shows some text, or is gone. */
  async wait(app, m) {
    const p = findPane(app, m.pane);
    const end = Date.now() + (m.timeout || 600) * 1000;
    const seen = m.text ? p.text(Infinity).split(m.text).length : 0;
    for (;;) {
      if (!app.panesById.has(p.id)) return { state: "closed" };
      if (m.text) {
        const n = p.text(Infinity).split(m.text).length;
        if (n > seen || (m.now && n > 1)) return { state: "found" };
      } else if (!m.closed) {
        const state = paneState(p);
        if (state !== "working") return { state };
      }
      if (Date.now() > end) return { state: "timeout" };
      await sleep(200);
    }
  },

  /** ssh wants a password, a passphrase, or a yes to an unknown host. */
  async askpass(_app, m) {
    const text = String(m.prompt || "");
    if (/\(yes\/no/.test(text)) {
      const yes = await ask({ title: "Connect to this server?", text: text.replace(/\s*\(yes\/no[^)]*\)\??\s*$/, "?").replace(/\?+$/, "?"), ok: "Connect" });
      return { text: yes ? "yes" : "no" };
    }
    return { text: await ask({ title: "SSH", text, secret: true, ok: "Continue" }) };
  },

  /** A site wants a name and password (HTTP's own way, not a form). */
  async login(_app, m) {
    const text = `${m.host} wants a name and password${m.realm ? ` for "${String(m.realm).slice(0, 80)}"` : ""}.${m.safe ? "" : " The connection isn't encrypted: others on the way can read them."}`;
    const user = await ask({ title: "Sign in", text, input: true, placeholder: "Name", ok: "Continue" });
    const password = user == null ? null : await ask({ title: "Sign in", text: `The password of ${user} on ${m.host}`, secret: true, ok: "Sign in" });
    return password == null ? {} : { user, password };
  },

  /** open: a page beside a pane. Anything else is done in the page (src/main/browser.js). */
  async browser(app, m) {
    if (m.op === "open") {
      const from = findPane(app, m.pane);
      // one page per workspace is enough, unless asked for more
      let p = !m.fresh && from.ws.panes.find((x) => x.kind === "browser");
      const url = toUrl(m.args[0] || "");
      if (p) p.go(url);
      else p = from.ws.split("h", { from, url, focus: !!m.focus });
      return { pane: p.id };
    }
    const p = m.pane ? findPane(app, m.pane) : null;
    const page = p?.kind === "browser" ? p : p?.ws.panes.find((x) => x.kind === "browser");
    if (!page) throw new Error("no browser pane there (open one with: maeve browser open URL)");
    if (m.op === "size") return { text: page.setSize(m.args[0] || "") };
    const args = m.op === "goto" ? [toUrl(m.args[0] || "")] : m.args;
    const r = await page.drive(m.op, args, m.timeout);
    if (r.error) throw new Error(r.error);
    return { text: r.ok ?? "" };
  },

  /** Change a pane's place or size: zoom, swap, move, resize. */
  pane(app, m) {
    const p = findPane(app, m.pane);
    const { ws } = p;
    if (m.op === "zoom") ws.zoom(p);
    else if (m.op === "swap") {
      const q = findPane(app, m.with);
      if (q.ws !== ws) throw new Error("they are in different workspaces: use maeve move");
      ws.swap(p, q);
    } else if (m.op === "move") {
      const at = m.to ? findPane(app, m.to) : null;
      (at?.ws || ws).movePane(p, { at, dir: m.down ? "v" : "h" });
    } else if (m.op === "resize") {
      const d = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[m.way];
      if (!d) throw new Error("which way? left, right, up or down");
      ws.resize(p, ...d, (m.by || 5) / 100);
    }
    app.refreshSoon();
    return {};
  },

  /** Read a workspace's notes, or add a line to them, or replace them. */
  note(app, m) {
    const { ws } = findPane(app, m.pane);
    if (m.text !== undefined) {
      ws.notes = m.set ? m.text : `${ws.notes ? `${ws.notes.replace(/\n$/, "")}\n` : ""}${m.text}`;
      ws.panes.find((p) => p.kind === "notes")?.show();
      app.saveSoon();
      return {};
    }
    return { text: ws.notes || "" };
  },

  /** A workspace's looks: name, colour, description, pin, group. */
  workspace(app, m) {
    const { ws } = findPane(app, m.pane);
    if (m.color && m.color !== "auto" && !readColour(m.color)) throw new Error(`"${m.color}" is not a colour (${NAMES.join(", ")}, or like #ff8800)`);
    if (m.name !== undefined) ws.name = m.name || null;
    app.style(ws, { color: m.color, about: m.about, pinned: m.pinned, muted: m.muted, theme: m.theme, icon: m.icon });
    if (m.group) app.placeWs(ws, { group: app.findGroup(m.group) });
    return {};
  },

  /** Choose an answer to the question that was shown, if the agent still asks that one. */
  async answer(app, m) {
    const p = findPane(app, m.pane);
    const q = p.asking?.question;
    const labels = Array.isArray(m.question?.options) ? m.question.options : [];
    if (!q || q.text !== m.question?.text || q.options.length !== labels.length || q.options.some((o, i) => o.label !== labels[i])) throw new Error("It moved on: that question is gone.");
    const o = Number.isInteger(m.choice) && q.options[m.choice];
    if (!o || o.own || q.multi) throw new Error("That one has to be answered on the computer.");
    if (!await choose(p, q, m.choice)) throw new Error("It moved on before this was chosen. Nothing was confirmed.");
    return {};
  },

  /** A prompt for an agent that is ready for one. Never for a shell. */
  async prompt(app, m) {
    const p = findPane(app, m.pane);
    if (!p.vendors.length) throw new Error("No agent is running there any more.");
    if (p.asking) throw new Error("It is waiting for an answer first.");
    if (paneState(p) !== "idle") throw new Error("It is still working: wait until it is ready.");
    // pasted: nothing in it may end the paste or press a key
    const text = String(m.text || "").replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "").trim();
    if (!text) throw new Error("There is nothing to send.");
    await reply(p, text);
    app.markRead(p);
    return {};
  },

  /** Every branch that is worked on here, and what is in its way. */
  ready: async (app) => (await landing(app)).map(plain),

  /** Another vendor's review of a workspace's changes. */
  async opinion(app, m) {
    const p = findPane(app, m.pane);
    const r = await app.secondOpinion(p.ws, { vendor: m.with, dir: p.cwd(), author: p.vendors.length ? p : null });
    return { text: r.text, vendor: r.vendor };
  },

  open(app, m) {
    const { ws } = findPane(app, m.pane);
    return { pane: m.dir ? app.openFiles({ ws }).id : app.openFile(m.file, m.line, ws).id };
  },

  resume(app, m) {
    findPane(app, m.pane).resume = m.run || null;
    app.saveSoon();
    return {};
  },

  layout(app, m) {
    const { ws } = findPane(app, m.pane);
    ws.arrange(m.how);
    return {};
  },

  focus(app, m) {
    app.focusPane(findPane(app, m.pane));
    return {};
  },

  close(app, m) {
    findPane(app, m.pane).hangup();
    return {};
  },
};

/** Answer one request: {ok: result} or {error: message}. */
export async function answer(app, msg) {
  try {
    if (!Object.hasOwn(COMMANDS, msg.cmd)) throw new Error(`this Maeve doesn't know "${msg.cmd}": is it older than the maeve command?`);
    return { ok: await COMMANDS[msg.cmd](app, msg) };
  } catch (e) {
    return { error: e.message, ...(e.elsewhere ? { elsewhere: true } : {}) };
  }
}
