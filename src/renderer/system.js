// The system monitor above the usage panel, after btop: a braille-dot graph of recent
// CPU load, a bar per core, memory, and the GPU.
import { el } from "./util.js";

const DOT = 3; // dot spacing: one column per sample
const ROWS = 11;
const KEEP = 180; // samples, enough for the widest sidebar
const GIB = 2 ** 30;

const pct = (x) => (x === null ? "–" : `${Math.round(x * 100)}%`);
/** "8 cores · 16 threads" */
function threads({ real, cores }) {
  const n = (x, word) => `${x} ${word}${x === 1 ? "" : "s"}`;
  return real && real !== cores.length ? `${n(real, "core")} · ${n(cores.length, "thread")}` : n(cores.length, "core");
}
const gb = (b) => (b / GIB >= 10 ? (b / GIB).toFixed(0) : (b / GIB).toFixed(1));

/** What it keeps for one computer. host: null for this one. */
class Machine {
  constructor(host) {
    this.host = host;
    this.data = null;
    this.cpu = [];
    this.gpu = new Map(); // "0 Name" -> samples
  }

  update(d) {
    this.data = d;
    if (d.cpu.load !== null) push(this.cpu, d.cpu.load);
    const keys = new Set();
    (d.gpus || []).forEach((g, i) => {
      const k = `${i} ${g.name}`;
      keys.add(k);
      if (!this.gpu.has(k)) this.gpu.set(k, []);
      push(this.gpu.get(k), g.load || 0);
    });
    for (const k of this.gpu.keys()) if (!keys.has(k)) this.gpu.delete(k);
  }
}

/** The computer that the selected workspace runs on, in full; the others in a line each. */
export class SystemPanel {
  /** hosts(): the servers with workspaces, {name: connection state}; current(): the
   * selected workspace's, null for this computer. */
  constructor(root, { hosts = () => new Map(), current = () => null } = {}) {
    Object.assign(this, { root, hosts, current });
    this.here = new Machine(null);
    this.there = new Map();
    new ResizeObserver(() => this.draw()).observe(root);
  }

  update(d, host = null) {
    if (host && !this.there.has(host)) this.there.set(host, new Machine(host));
    (host ? this.there.get(host) : this.here).update(d);
    this.render();
  }

  render() {
    if (this.root.hidden || !this.here.data) return;
    this.graphs = [];
    const hosts = this.hosts();
    for (const h of this.there.keys()) if (!hosts.has(h)) this.there.delete(h);
    const all = [this.here, ...[...hosts.keys()].map((h) => this.there.get(h) || new Machine(h))];
    const main = all.find((m) => m.host === this.current()) || this.here;
    this.root.replaceChildren(...this.full(main, hosts.get(main.host)), ...all.filter((m) => m !== main).map((m) => this.line(m, hosts.get(m.host))));
    this.draw();
  }

  name(m) {
    return el(`div.sys-machine${m.host ? ".remote" : ""}`, { title: m.host ? `${m.host}, over ssh` : "The computer Maeve runs on" },
      el("span.sys-place", { text: m.host ? "⇅" : "⌂" }), el("span.sys-host", { text: m.host || "This computer" }), m.host ? el("span.sys-kind", { text: "remote" }) : null);
  }

  /** One line for a computer that isn't in view. */
  line(m, link) {
    const d = m.data;
    const up = !m.host || link === "connected";
    return el("div.sys-line", this.name(m),
      el("span.sys-brief", { text: !up ? "not connected" : !d || d.cpu.load === null ? "…" : `CPU ${pct(d.cpu.load)}${d.mem ? ` · Mem ${pct(d.mem.used / d.mem.total)}` : ""}`,
        title: up && d ? `${threads(d.cpu)}${d.mem ? `, ${gb(d.mem.used)} of ${gb(d.mem.total)} GB in use` : ""}` : "" }));
  }

  full(m, link) {
    const d = m.data;
    if (m.host && link !== "connected") return [this.name(m), el("div.sys-none", { text: "Not connected" })];
    if (!d) return [this.name(m), el("div.sys-none", { text: "…" })];
    if (d.cpu.load === null) return [this.name(m), el("div.sys-none", { text: "Its load can't be read" })];
    const { cores } = d.cpu;
    const parts = [
      this.name(m),
      this.head("CPU", threads(d.cpu), d.cpu.load, d.cpu.temp, `${d.cpu.model}, ${threads(d.cpu)}`),
      this.graph(m.cpu, "CPU load over the last few minutes"),
      el("div.sys-cores", { role: "img", "aria-label": `Load per thread: ${cores.map(pct).join(", ")}`, title: cores.map((c, i) => `${i}: ${pct(c)}`).join("   ") },
        cores.map((c) => el("span", el("i", { style: { height: `${Math.max(6, c * 100)}%`, background: heat(c) } })))),
      d.mem ? this.meter("Mem", d.mem.used, d.mem.total) : null,
    ].filter(Boolean);
    if (d.gpus) {
      const what = d.models.join(", ");
      d.gpus.forEach((g, i) => parts.push(el("div.sys-gpu",
        this.head(d.gpus.length > 1 ? `GPU ${i + 1}` : "GPU", what || g.name, g.load, g.temp, `${g.name}${what ? `; a local model is running in ${what}` : ""}`),
        this.graph(m.gpu.get(`${i} ${g.name}`), `${g.name} load over the last few minutes`),
        g.memUsed === null ? null : this.meter(g.memTotal ? "VRAM" : "Mem", g.memUsed, g.memTotal))));
      // nothing to read: worth saying only when a model should be using one
      if (!d.gpus.length && what) {
        parts.push(el("div.sys-gpu", el("div.sys-head", el("span.sys-title", { text: "GPU" }), el("span.sys-what", { text: what })),
          el("div.sys-none", { text: "This computer's GPU can't be read" })));
      }
    }
    return parts;
  }

  head(name, what, load, temp, title) {
    return el("div.sys-head", { title },
      el("span.sys-title", { text: name }),
      el("span.sys-what", { text: what }),
      temp === null ? null : el("span.sys-temp", { text: `${Math.round(temp)}°C` }),
      el("span.sys-pct", { text: pct(load) }));
  }

  graph(samples, label) {
    const c = el("canvas.sys-graph", { role: "img", "aria-label": label });
    this.graphs.push([c, samples]);
    return c;
  }

  meter(name, used, total) {
    const part = total ? Math.min(1, used / total) : null;
    return el("div.sys-meter", { title: total ? `${name}: ${pct(part)} used` : `${name}: shared with the system` },
      el("span.sys-name", { text: name }),
      part === null ? el("span.sys-blocks.none") : el("span.sys-blocks", el("i", { style: { clipPath: `inset(0 ${100 - part * 100}% 0 0)` } })),
      el("span.sys-amount", { text: total ? `${gb(used)}/${gb(total)} GB` : `${gb(used)} GB` }));
  }

  /** Dots from the bottom up, newest at the right, warmer with height as in btop. */
  draw() {
    if (this.root.hidden || !this.graphs) return;
    const css = getComputedStyle(document.documentElement);
    const color = (n) => css.getPropertyValue(n).trim();
    for (const [c, samples] of this.graphs) {
      const w = c.clientWidth;
      if (!w) continue;
      const h = ROWS * DOT;
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      const g = c.getContext("2d");
      g.scale(dpr, dpr);
      const warm = g.createLinearGradient(0, h, 0, 0);
      warm.addColorStop(0.1, color("--green"));
      warm.addColorStop(0.55, color("--yellow"));
      warm.addColorStop(1, color("--red"));
      const cols = Math.floor(w / DOT);
      for (let i = 0; i < cols; i++) {
        const s = samples[samples.length - cols + i];
        const lit = s === undefined ? 0 : Math.max(1, Math.round(s * ROWS));
        for (let r = 0; r < ROWS; r++) {
          if (r >= lit && r > 0) continue;
          g.globalAlpha = r < lit ? 1 : 0.25; // the baseline, before there are samples
          g.fillStyle = r < lit ? warm : color("--fg");
          g.beginPath();
          g.arc(w - (cols - i - 0.5) * DOT, h - (r + 0.5) * DOT, 1.05, 0, 7);
          g.fill();
        }
      }
    }
  }
}

function push(list, x) {
  list.push(x);
  if (list.length > KEEP) list.shift();
}

const heat = (x) => (x < 0.5 ? `color-mix(in srgb, var(--yellow) ${Math.round(x * 200)}%, var(--green))`
  : `color-mix(in srgb, var(--red) ${Math.round((x - 0.5) * 200)}%, var(--yellow))`);
