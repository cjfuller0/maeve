// Browser panes, from the main process: what their pages may do, and driving them for the
// `maeve browser` command over the DevTools protocol.
"use strict";
const { pressed } = require("../shared/keys");
const { session, webContents } = require("electron");
const fs = require("fs");

const PARTITION = "persist:browser"; // its own cookies, away from the app's window
const isWeb = (url) => /^(https?|about|data|blob|file|view-source):/i.test(url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const trusted = new Set(); // "host fingerprint": certificates the user said to accept, until Maeve quits

const ready = new Set(); // partitions set up below

function prepare(partition) {
  const ses = session.fromPartition(partition);
  if (ready.has(partition)) return ses;
  ready.add(partition);
  const fine = new Set(["fullscreen", "pointerLock", "clipboard-sanitized-write"]);
  ses.setPermissionRequestHandler((_wc, what, done) => done(fine.has(what)));
  ses.setPermissionCheckHandler((_wc, what) => fine.has(what));
  // sites refuse browsers that call themselves Electron
  ses.setUserAgent(ses.getUserAgent().replace(/\s(maeve|Electron)\/\S+/gi, ""));
  return ses;
}

/** The partition for pages seen from an ssh host: everything, localhost too, goes through
 * its proxy. Without a connection nothing loads; it never falls back to this computer. */
async function through(host, port) {
  const partition = `persist:ssh-${encodeURIComponent(host)}`;
  const ses = prepare(partition);
  await ses.setProxy({ proxyRules: `socks5://127.0.0.1:${port || 1}`, proxyBypassRules: "<-loopback>" });
  await ses.closeAllConnections();
  return partition;
}

/** Rules for every <webview>: no privileges, whatever the tag says. */
function guard(win, own = () => ({}), signIn = async () => null) {
  prepare(PARTITION);
  win.webContents.on("will-attach-webview", (e, prefs, params) => {
    delete prefs.preload;
    Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true, plugins: true }); // plugins: the PDF viewer
    if (!ready.has(params.partition) || !isWeb(params.src || "about:blank")) e.preventDefault();
  });
  win.webContents.on("did-attach-webview", (_e, wc) => {
    wc.on("will-navigate", (e, url) => !isWeb(url) && e.preventDefault());
    wc.setWindowOpenHandler(({ url, features }) => {
      // sign-in popups need to be windows; other links open here
      if (features && isWeb(url)) return { action: "allow", overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } } };
      if (/^https?:/i.test(url)) wc.loadURL(url).catch(() => {});
      return { action: "deny" };
    });
    wc.on("certificate-error", (e, url, error, cert, done) => {
      const { host } = new URL(url);
      e.preventDefault();
      const ok = trusted.has(`${host} ${cert.fingerprint}`);
      done(ok);
      if (!ok && !win.isDestroyed()) win.webContents.send("browser:cert", wc.id, { host, error, fingerprint: cert.fingerprint, issuer: cert.issuerName, subject: cert.subjectName });
    });
    wc.on("login", (e, details, info, done) => {
      if (info.isProxy) return;
      e.preventDefault();
      signIn({ cmd: "login", host: `${info.host}${[80, 443].includes(info.port) ? "" : `:${info.port}`}`, realm: info.realm, safe: /^https:/i.test(details.url) || /^((.+\.)?localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/i.test(info.host) })
        .then((r) => (r?.ok?.password == null ? done() : done(r.ok.user, r.ok.password)));
    });
    wc.on("before-input-event", (e, input) => {
      if (input.type !== "keyDown") return;
      const k = { key: input.key, code: input.code, ctrlKey: input.control, altKey: input.alt, shiftKey: input.shift, metaKey: input.meta };
      const cmd = Object.keys(own()).find((c) => pressed(k, own()[c]));
      if (!cmd) return;
      e.preventDefault();
      win.webContents.send("command", cmd);
    });
    watch(wc);
  });
}

// ---------------------------------------------------------------- driving a page
const states = new Map(); // webContents id -> {log, refs, attached}

function watch(wc) {
  const st = { log: [], refs: new Map(), net: [], answer: { accept: false }, dialog: "" };
  states.set(wc.id, st);
  const add = (level, text) => {
    st.log.push({ level, text: String(text).slice(0, 4000), t: Date.now() });
    if (st.log.length > 500) st.log.shift();
  };
  wc.on("console-message", (e) => add(e.level || "info", `${e.message}${e.sourceId ? `  (${e.sourceId}:${e.lineNumber})` : ""}`));
  wc.on("did-fail-load", (_e, code, why, url, main) => code !== -3 && add("error", `could not load ${url}: ${why}${main ? "" : " (in a frame)"}`));
  wc.on("did-start-navigation", (e) => e.isMainFrame && !e.isSameDocument && st.refs.clear());
  wc.once("destroyed", () => states.delete(wc.id));
}

async function cdp(wc, method, params = {}) {
  if (!wc.debugger.isAttached()) {
    wc.debugger.attach("1.3");
    const st = states.get(wc.id);
    const open = new Map();
    wc.debugger.on("message", (_e, method, p) => {
      if (method === "Network.requestWillBeSent") open.set(p.requestId, { url: p.request.url.slice(0, 500), method: p.request.method, type: p.type || "Other", t: p.timestamp });
      else if (/^Network\.(responseReceived|loadingFailed)$/.test(method)) {
        const r = open.get(p.requestId);
        if (!r) return;
        open.delete(p.requestId);
        st.net.push({ ...r, status: p.response?.status, error: p.errorText, ms: Math.round((p.timestamp - r.t) * 1000) });
        if (st.net.length > 300) st.net.shift();
      }
    });
    await wc.debugger.sendCommand("Network.enable");
    // typing needs a page that thinks it has the focus; the user's is somewhere else
    await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
  }
  return wc.debugger.sendCommand(method, params);
}

/** The page as text: roles, names and values, with a ref for what can be acted on. */
async function snapshot(wc, st) {
  await cdp(wc, "Accessibility.enable");
  const { nodes } = await cdp(wc, "Accessibility.getFullAXTree");
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  st.refs.clear();
  const out = [`${wc.getTitle()}  ${wc.getURL()}`];
  const ACT = /^(button|link|textbox|searchbox|combobox|listbox|option|checkbox|radio|switch|slider|spinbutton|tab|menuitem.*|treeitem|textarea)$/i;
  const SKIP = /^(none|generic|InlineTextBox|LineBreak|RootWebArea|presentation|paragraph|LayoutTable.*|ListMarker)$/;
  const walk = (n, depth, said) => {
    if (!n) return;
    const role = n.role?.value || "";
    const name = String(n.name?.value || "").replace(/\s+/g, " ").trim();
    let next = depth;
    if (!n.ignored && !SKIP.test(role) && !(role === "StaticText" && (!name || said.includes(name)))) {
      const props = Object.fromEntries((n.properties || []).map((p) => [p.name, p.value?.value]));
      let line = role === "StaticText" ? JSON.stringify(name).slice(1, -1) : `${role}${name ? ` "${name.slice(0, 200)}"` : ""}`;
      if (ACT.test(role) && n.backendDOMNodeId) {
        const ref = `e${st.refs.size + 1}`;
        st.refs.set(ref, n.backendDOMNodeId);
        line += ` [${ref}]`;
      }
      if (n.value?.value != null && n.value.value !== "" && n.value.value !== name) line += ` = ${JSON.stringify(n.value.value)}`;
      for (const k of ["checked", "expanded", "selected", "pressed"]) if (props[k] === true || props[k] === "true") line += ` (${k})`;
      for (const k of ["disabled", "focused", "invalid"]) if (props[k] && props[k] !== "false") line += ` (${k})`;
      if (props.level) line += ` (level ${props.level})`;
      out.push("  ".repeat(depth) + (role === "StaticText" ? line : `- ${line}`));
      next = depth + 1;
      if (name && role !== "StaticText") said = name;
    }
    for (const c of n.childIds || []) walk(byId.get(c), next, said);
  };
  walk(nodes.find((n) => !n.parentId) || nodes[0], 0, "");
  return out.join("\n");
}

/** The backend node a ref (e12) or a CSS selector means. */
async function target(wc, st, ref) {
  if (st.refs.has(ref)) return st.refs.get(ref);
  if (/^e\d+$/.test(ref)) throw new Error(`there is no ${ref} on this page: take a new snapshot`);
  const { root } = await cdp(wc, "DOM.getDocument", { depth: 0 });
  const { nodeId } = await cdp(wc, "DOM.querySelector", { nodeId: root.nodeId, selector: ref }).catch(() => {
    throw new Error(`"${ref}" is neither a ref from a snapshot nor a CSS selector`);
  });
  if (!nodeId) throw new Error(`nothing matches ${ref}`);
  return (await cdp(wc, "DOM.describeNode", { nodeId })).node.backendNodeId;
}

async function click(wc, backendNodeId, clickCount = 1) {
  await cdp(wc, "DOM.scrollIntoViewIfNeeded", { backendNodeId });
  const { quads } = await cdp(wc, "DOM.getContentQuads", { backendNodeId });
  const q = quads.find(([x0, y0, x1, y1, x2, y2]) => Math.abs((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)) > 1);
  if (!q) throw new Error("it isn't visible");
  const at = { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4, button: "left", clickCount };
  await cdp(wc, "Input.dispatchMouseEvent", { ...at, type: "mouseMoved", button: "none" });
  await cdp(wc, "Input.dispatchMouseEvent", { ...at, type: "mousePressed" });
  await cdp(wc, "Input.dispatchMouseEvent", { ...at, type: "mouseReleased" });
}

async function evaluate(wc, expression) {
  const r = await cdp(wc, "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true, replMode: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value === undefined ? r.result.description || "undefined" : r.result.value;
}

const KEYS = {
  enter: "Enter", tab: "Tab", escape: "Escape", backspace: "Backspace", delete: "Delete", space: "Space", up: "Up", down: "Down",
  left: "Left", right: "Right", "page-up": "PageUp", "page-down": "PageDown", home: "Home", end: "End",
};
const CHARS = { enter: "\r", space: " " };

/** Not with the protocol's Input.*Key*: in a <webview> without the focus, those get lost. */
function press(wc, name) {
  const parts = name.length > 1 ? name.split("-") : [name];
  const modifiers = [];
  while (parts.length > 1 && /^(ctrl|alt|shift|meta)$/i.test(parts[0])) modifiers.push(parts.shift().toLowerCase().replace("ctrl", "control"));
  const rest = parts.join("-");
  const keyCode = KEYS[rest.toLowerCase()] || rest;
  if (!KEYS[rest.toLowerCase()] && [...rest].length !== 1) throw new Error(`unknown key "${name}" (try: ${Object.keys(KEYS).join(", ")}, ctrl-a)`);
  const plain = !modifiers.some((m) => m !== "shift");
  const char = CHARS[rest.toLowerCase()] || ([...rest].length === 1 ? rest : null);
  wc.sendInputEvent({ type: "keyDown", keyCode, modifiers });
  if (plain && char) wc.sendInputEvent({ type: "char", keyCode: char, modifiers });
  wc.sendInputEvent({ type: "keyUp", keyCode, modifiers });
  if (/^(control|meta)$/.test(modifiers.join()) && rest.toLowerCase() === "a") wc.selectAll();
}

async function loaded(wc, end) {
  await sleep(60); // a click's navigation takes a moment to start
  while (wc.isLoadingMainFrame()) {
    if (Date.now() > end) throw new Error("still loading");
    await sleep(50);
  }
}

/** Call a function on an element: {error} from it is an error here. */
async function call(wc, node, fn, ...args) {
  const { object } = await cdp(wc, "DOM.resolveNode", { backendNodeId: node });
  const r = await cdp(wc, "Runtime.callFunctionOn", { objectId: object.objectId, returnByValue: true, functionDeclaration: fn, arguments: args.map((value) => ({ value })) });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}

const GET = {
  text: "function () { return this.innerText ?? this.textContent }", html: "function () { return this.outerHTML }", value: "function () { return this.value ?? '' }",
  attr: "function (n) { return this.getAttribute(n) ?? '' }", box: "function () { const r = this.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(' ') }",
};
const IS = {
  visible: "function () { return this.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && this.getClientRects().length > 0 }",
  enabled: "function () { return !this.matches(':disabled') }", checked: "function () { return this.checked === true || this.getAttribute('aria-checked') === 'true' }",
};

const OPS = {
  /** What can be clicked and shows, for the hints: [[x, y, width, height]] as JSON. */
  async clickable(wc) {
    return JSON.stringify(await evaluate(wc, `[...document.querySelectorAll("a[href], button, input:not([type=hidden]), select, textarea, summary, label[for], [onclick], [contenteditable=''], [contenteditable=true], [tabindex]:not([tabindex='-1']), [role=button], [role=link], [role=tab], [role=checkbox], [role=radio], [role=switch], [role=option], [role^=menuitem]")].flatMap((e) => {
      const r = [...e.getClientRects()].find((r) => r.width > 3 && r.height > 3 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth);
      if (!r || e.matches(":disabled") || !e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return [];
      const x = Math.min(innerWidth - 1, Math.max(0, r.left) + Math.min(r.width, 200) / 2), y = Math.min(innerHeight - 1, Math.max(0, r.top) + Math.min(r.height, 60) / 2);
      const top = document.elementFromPoint(x, y);
      return top && (e.contains(top) || top.contains(e)) ? [[r.left, r.top, x, y]] : [];
    }).slice(0, 676)`));
  },
  async clickAt(wc, _st, [x, y]) {
    const at = { x: +x, y: +y, button: "left", clickCount: 1 };
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await cdp(wc, "Input.dispatchMouseEvent", { ...at, type, ...(type === "mouseMoved" ? { button: "none", clickCount: 0 } : {}) });
    return "";
  },
  async dblclick(wc, st, [ref], end) {
    const node = await target(wc, st, ref);
    await click(wc, node);
    await click(wc, node, 2);
    await loaded(wc, end);
    return "";
  },
  async hover(wc, st, [ref]) {
    const backendNodeId = await target(wc, st, ref);
    await cdp(wc, "DOM.scrollIntoViewIfNeeded", { backendNodeId });
    const { quads } = await cdp(wc, "DOM.getContentQuads", { backendNodeId });
    if (!quads.length) throw new Error("it isn't visible");
    const [q] = quads;
    await cdp(wc, "Input.dispatchMouseEvent", { type: "mouseMoved", x: (q[0] + q[4]) / 2, y: (q[1] + q[5]) / 2 });
    return "";
  },
  async get(wc, st, [what, ref, name]) {
    if (what === "title") return wc.getTitle();
    if (what === "count") return String(await evaluate(wc, `document.querySelectorAll(${JSON.stringify(ref || "")}).length`));
    if (!Object.hasOwn(GET, what || "") || !ref) throw new Error("usage: get text|html|value|attr|box|count REF [ATTRIBUTE], or get title");
    return call(wc, await target(wc, st, ref), GET[what], name);
  },
  async is(wc, st, [what, ref]) {
    if (!Object.hasOwn(IS, what || "") || !ref) throw new Error("usage: is visible|enabled|checked REF");
    return String(await call(wc, await target(wc, st, ref), IS[what]));
  },
  async scroll(wc, st, [to]) {
    if (/^(up|down|top|bottom)$/.test(to || "")) await evaluate(wc, `scrollTo(0, { up: scrollY - innerHeight * 0.8, down: scrollY + innerHeight * 0.8, top: 0, bottom: document.documentElement.scrollHeight }.${to})`);
    else await cdp(wc, "DOM.scrollIntoViewIfNeeded", { backendNodeId: await target(wc, st, to || "") });
    return "";
  },
  /** What the page asked the network for since the last look. */
  network(_wc, st, [filter]) {
    const lines = st.net.filter((r) => !filter || r.url.includes(filter)).map((r) => `${r.error || r.status} ${r.method} ${r.type} ${r.ms}ms ${r.url}`);
    st.net.length = 0;
    return lines.join("\n");
  },
  /** Names only: a cookie's value is as good as a password. */
  async cookies(wc, _st, [what]) {
    if (what === "clear") {
      await wc.session.clearStorageData({ storages: ["cookies"], origin: new URL(wc.getURL()).origin });
      return "";
    }
    if (what) throw new Error("usage: cookies [clear]");
    return (await wc.session.cookies.get({ url: wc.getURL() })).map((c) => `${c.name}  ${c.domain}${c.httpOnly ? "  httpOnly" : ""}`).join("\n");
  },
  /** How to answer the page's next alert, confirm or prompt; and what the last one said. */
  dialog(_wc, st, [how, ...words]) {
    if (how && !/^(accept|dismiss)$/.test(how)) throw new Error("usage: dialog [accept [TEXT] | dismiss]");
    if (how) st.answer = { accept: how === "accept", promptText: words.join(" ") };
    return st.dialog || "";
  },
  url: (wc) => wc.getURL(),
  async goto(wc, _st, [url], end) {
    await wc.loadURL(url).catch((e) => {
      if (e.code !== "ERR_ABORTED") throw new Error(`could not load ${url}: ${e.code || e.message}`);
    });
    await loaded(wc, end);
    return `${wc.getTitle()}  ${wc.getURL()}`;
  },
  async back(wc, _st, _a, end) { wc.navigationHistory.goBack(); await loaded(wc, end); return wc.getURL(); },
  async forward(wc, _st, _a, end) { wc.navigationHistory.goForward(); await loaded(wc, end); return wc.getURL(); },
  async reload(wc, _st, _a, end) { wc.reload(); await loaded(wc, end); return wc.getURL(); },
  snapshot: (wc, st) => snapshot(wc, st),
  text: (wc) => evaluate(wc, "document.body.innerText"),
  async click(wc, st, [ref], end) { await click(wc, await target(wc, st, ref)); await loaded(wc, end); return ""; },
  async fill(wc, st, [ref, ...words]) {
    const node = await target(wc, st, ref);
    await cdp(wc, "DOM.scrollIntoViewIfNeeded", { backendNodeId: node });
    const { object } = await cdp(wc, "DOM.resolveNode", { backendNodeId: node });
    const { result } = await cdp(wc, "Runtime.callFunctionOn", {
      objectId: object.objectId, returnByValue: true, arguments: [{ value: words.join(" ") }],
      functionDeclaration: `function (text) {
        this.focus();
        if (this.tagName === "SELECT") {
          const o = [...this.options].find((o) => o.value === text || o.text.trim() === text);
          if (!o) return "no option called " + text;
          this.value = o.value;
          this.dispatchEvent(new Event("input", { bubbles: true }));
          this.dispatchEvent(new Event("change", { bubbles: true }));
          return "set";
        }
        if (this.select) this.select();
        else if (this.isContentEditable) getSelection().selectAllChildren(this);
        else return "it doesn't take text";
        return "";
      }`,
    });
    if (result.value === "set") return "";
    if (result.value) throw new Error(result.value);
    if (words.join("")) await wc.insertText(words.join(" "));
    else press(wc, "delete");
    await sleep(30);
    return "";
  },
  async press(wc, _st, keys, end) { for (const k of keys) press(wc, k); await loaded(wc, end); return ""; },
  async eval(wc, _st, words) {
    const v = await evaluate(wc, words.join(" "));
    return typeof v === "string" ? v : JSON.stringify(v, null, 2);
  },
  async wait(wc, _st, [text], end) {
    if (!text) return loaded(wc, end).then(() => "loaded");
    while (!(await evaluate(wc, `(document.body?.innerText || "").includes(${JSON.stringify(text)})`).catch(() => false))) {
      if (Date.now() > end) throw new Error(`timed out waiting for "${text}"`);
      await sleep(150);
    }
    return "found";
  },
  console(_wc, st) {
    const lines = st.log.map((x) => `[${x.level}] ${x.text}`);
    st.log.length = 0;
    return lines.join("\n");
  },
  async screenshot(wc, _st, [file, full]) {
    const { data } = await cdp(wc, "Page.captureScreenshot", { format: /\.jpe?g$/i.test(file) ? "jpeg" : "png", captureBeyondViewport: !!full });
    fs.writeFileSync(file, Buffer.from(data, "base64"));
    return file;
  },
  async cdp(wc, _st, [method, params]) {
    if (/cookies$/i.test(method || "") && /\.get/i.test(method)) throw new Error("cookies' values stay in the browser (their names: maeve browser cookies)");
    let p = {};
    try {
      p = params ? JSON.parse(params) : {};
    } catch {
      throw new Error("the parameters must be JSON");
    }
    return JSON.stringify(await cdp(wc, method, p), null, 2);
  },
};

const ACTS = new Set(["click", "dblclick", "hover", "press", "fill", "eval"]);

/** While an agent acts, the page's alert, confirm and prompt are answered as it said (no,
 * if it didn't), not shown to the user. Resolves to a function that ends that. */
async function holdDialogs(wc, st) {
  const how = st.answer;
  const { result } = await cdp(wc, "Runtime.evaluate", {
    expression: `((how) => {
      // what an action that never ended left there isn't the page's own
      const own = window.alert.own || { alert: window.alert, confirm: window.confirm, prompt: window.prompt };
      const said = [];
      window.alert = (t) => void said.push("alert: " + t);
      window.confirm = (t) => (said.push("confirm: " + t), how.accept);
      window.prompt = (t, d) => (said.push("prompt: " + t), how.accept ? how.promptText || String(d ?? "") : null);
      window.alert.own = own;
      return { end: () => (Object.assign(window, own), said) };
    })(${JSON.stringify(how)})`,
  });
  return async () => {
    // after a navigation it is gone, with its page
    const r = await cdp(wc, "Runtime.callFunctionOn", { objectId: result.objectId, functionDeclaration: "function () { return this.end() }", returnByValue: true }).catch(() => null);
    const said = r?.result.value || [];
    if (!said.length) return;
    st.dialog = said.join("\n");
    st.answer = { accept: false };
  };
}

/** Do one thing in a page; id is its webContents. */
async function drive(id, op, args = [], timeout = 30) {
  const wc = webContents.fromId(id);
  const st = states.get(id);
  if (!wc || !st || wc.getType() !== "webview") throw new Error("that page is gone");
  if (!Object.hasOwn(OPS, op)) throw new Error(`unknown browser command "${op}" (try: ${Object.keys(OPS).join(", ")})`);
  let timer;
  const late = new Promise((_, no) => (timer = setTimeout(() => no(new Error("the page didn't answer in time")), timeout * 1000 + 1000)));
  late.catch(() => {});
  const run = () => Promise.race([OPS[op](wc, st, args.map(String), Date.now() + timeout * 1000), late]);
  let over = () => {};
  try {
    if (!ACTS.has(op)) return await run();
    // one action at a time in a page: each puts back the dialogs that it found
    const before = st.turn;
    st.turn = Promise.all([before, new Promise((r) => (over = r))]);
    await Promise.race([before, late]);
    const held = holdDialogs(wc, st);
    try {
      await Promise.race([held, late]);
      return await run();
    } finally {
      // a page that is stuck doesn't answer this either
      await Promise.race([held.then((done) => done()), late]).catch(() => {});
    }
  } finally {
    over();
    clearTimeout(timer);
  }
}

const trust = (host, fingerprint) => trusted.add(`${host} ${fingerprint}`);

module.exports = { trust, guard, through, drive, PARTITION };
