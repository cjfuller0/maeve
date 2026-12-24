// Maeve on a phone: a small web page with the agents, their questions and what they show,
// to answer them from. Off unless turned on. Whoever has its secret can tell the agents
// what to do, which is as good as a terminal here: so the secret is long, it is only in the
// link (after the #, which browsers don't send), and the page listens on one network only.
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const FILES = { "/": ["index.html", "text/html"], "/phone.js": ["phone.js", "text/javascript"], "/phone.css": ["phone.css", "text/css"] };
const HEADERS = {
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store",
};

/** This computer's address on the network asked for, or null. */
function addressOn(mode, all = os.networkInterfaces()) {
  const v4 = Object.entries(all).flatMap(([name, list]) => list.filter((a) => a.family === "IPv4" && !a.internal).map((a) => ({ name, at: a.address })));
  const tail = ({ at }) => { const [a, b] = at.split(".").map(Number); return a === 100 && b >= 64 && b < 128; }; // 100.64.0.0/10
  if (mode === "tailscale") return v4.find(tail)?.at || null;
  // not the bridges of containers and virtual machines, where no phone is
  const home = v4.filter((a) => !tail(a) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.at) && !/^(docker|br-|veth|virbr|vmnet|bridge|utun|tun|tap|wg)/.test(a.name));
  return home[0]?.at || null;
}

class Phone {
  /** ask(msg): what the windows answer (src/renderer/control.js), {ok} or {error}. */
  constructor({ dir, ask, files = path.join(__dirname, "..", "phone") }) {
    Object.assign(this, { ask, files, tokenFile: path.join(dir, "phone-secret"), mode: "off", port: 0, server: null, at: null, error: null });
  }

  secret() {
    try {
      const s = fs.readFileSync(this.tokenFile, "utf8").trim();
      if (/^[\w-]{43}$/.test(s)) return s;
    } catch {
      /* the first time */
    }
    return this.renew();
  }

  /** A new secret: links that were given out stop working. */
  renew() {
    const s = crypto.randomBytes(32).toString("base64url");
    fs.writeFileSync(`${this.tokenFile}.new`, `${s}\n`, { mode: 0o600 });
    fs.renameSync(`${this.tokenFile}.new`, this.tokenFile);
    return s;
  }

  status() {
    const { mode, at, port, error } = this;
    return { mode, error, url: this.server && at ? `http://${at}:${port}/#${this.secret()}` : null };
  }

  /** Listen as the settings say; called again and again, as networks come and go. */
  async set(mode, port, at = mode === "off" ? null : addressOn(mode)) {
    if (this.server && mode === this.mode && port === this.asked && at === this.at) return;
    this.stop();
    Object.assign(this, { mode, asked: port, at, port, error: null });
    if (mode === "off") return;
    if (!at) {
      this.error = mode === "tailscale" ? "Tailscale isn't connected on this computer" : "This computer isn't on a local network";
      return;
    }
    const server = this.server = http.createServer((q, r) => this.answer(q, r).catch(() => { if (!r.headersSent) r.writeHead(500); r.end(); }));
    server.headersTimeout = server.requestTimeout = 10_000;
    server.maxConnections = 50;
    await new Promise((done) => {
      server.on("error", (e) => {
        if (this.server === server) Object.assign(this, { server: null, error: e.code === "EADDRINUSE" ? `Port ${port} is taken: choose another phone-port` : e.message });
        done();
      });
      server.listen(port, at, () => { this.port = server.address().port; done(); });
    });
  }

  stop() {
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = null;
  }

  allowed(q) {
    const got = crypto.createHash("sha256").update(String(q.headers.authorization || "")).digest();
    return crypto.timingSafeEqual(got, crypto.createHash("sha256").update(`Bearer ${this.secret()}`).digest());
  }

  async answer(q, r) {
    const url = new URL(q.url, "http://maeve");
    const send = (code, body) => { r.writeHead(code, { ...HEADERS, "content-type": "application/json" }); r.end(JSON.stringify(body)); };
    if (q.method === "GET" && Object.hasOwn(FILES, url.pathname)) {
      const [name, type] = FILES[url.pathname];
      r.writeHead(200, { ...HEADERS, "content-type": `${type}; charset=utf-8` });
      return r.end(await fs.promises.readFile(path.join(this.files, name)));
    }
    if (!this.allowed(q)) return send(401, { error: "This link is no longer valid. Get a new one in Maeve." });
    const out = (res) => send(res.error ? 409 : 200, res.error ? { error: res.error } : res.ok);
    // only agents: a shell isn't shown, and can't be typed in
    const agents = async () => {
      const res = await this.ask({ cmd: "list" });
      return res.error ? res : { ok: res.ok.filter((p) => p.agent) };
    };
    const known = async (pane) => {
      const res = await agents();
      return res.error ? res : res.ok.some((p) => p.pane === pane) ? null : { error: "That agent has gone." };
    };
    if (q.method === "GET" && url.pathname === "/api/agents") {
      const res = await agents();
      return out(res.error ? res : { ok: res.ok.map(({ pane, workspace, group, agent, name, state, status, question, title }) => ({ pane, workspace, group, agent, name, state, status, question, title })) });
    }
    if (q.method === "GET" && url.pathname === "/api/screen") {
      const pane = url.searchParams.get("pane");
      return out(await known(pane) || await this.ask({ cmd: "read", pane, lines: 120 }));
    }
    if (q.method !== "POST" || !["/api/answer", "/api/prompt"].includes(url.pathname)) return send(404, { error: "There is nothing here." });
    let body = "";
    for await (const d of q) if ((body += d).length > 64 << 10) return send(413, { error: "That is too long." });
    let m;
    try {
      m = JSON.parse(body);
    } catch {
      return send(400, { error: "That was not understood." });
    }
    const pane = String(m?.pane || "");
    const gone = await known(pane);
    if (gone) return out(gone);
    return out(await this.ask(url.pathname === "/api/answer" ? { cmd: "answer", pane, question: m.question, choice: Number(m.choice) } : { cmd: "prompt", pane, text: String(m.text || "") }));
  }
}

module.exports = { Phone, addressOn };
