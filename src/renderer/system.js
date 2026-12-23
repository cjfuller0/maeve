// The system monitor above the usage panel, after btop: a braille-dot graph of recent
// CPU load, a bar per core, memory, and the GPU while a local model is running.
import { el } from "./util.js";

const DOT = 3; // dot spacing: one column per sample
const ROWS = 11;
const KEEP = 180; // samples, enough for the widest sidebar
const GIB = 2 ** 30;

const pct = (x) => (x === null ? "–" : `${Math.round(x * 100)}%`);
const gb = (b) => (b / GIB >= 10 ? (b / GIB).toFixed(0) : (b / GIB).toFixed(1));

export class SystemPanel {
  constructor(root) {
    this.root = root;
    this.data = null;
    this.cpu = [];
    this.gpu = new Map(); // "0 Name" -> samples
    new ResizeObserver(() => this.draw()).observe(root);
  }

  update(d) {
    this.data = d;
    push(this.cpu, d.cpu.load);
    const keys = new Set();
    (d.gpus || []).forEach((g, i) => {
      const k = `${i} ${g.name}`;
      keys.add(k);
      if (!this.gpu.has(k)) this.gpu.set(k, []);
      push(this.gpu.get(k), g.load || 0);
    });
    for (const k of this.gpu.keys()) if (!keys.has(k)) this.gpu.delete(k);
    this.render();
  }

  render() {
    const d = this.data;
    if (!d) return;
    this.graphs = [];
    const cores = d.cpu.cores;
    const parts = [
      this.head("CPU", "", d.cpu.load, d.cpu.temp, `${d.cpu.model}, ${cores.length} threads`),
      this.graph(this.cpu, "CPU load over the last few minutes"),
      el("div.sys-cores", { role: "img", "aria-label": `Load per thread: ${cores.map(pct).join(", ")}`, title: cores.map((c, i) => `${i}: ${pct(c)}`).join("   ") },
        cores.map((c) => el("span", el("i", { style: { height: `${Math.max(6, c * 100)}%`, background: heat(c) } })))),
      this.meter("Mem", d.mem.used, d.mem.total),
    ];
    if (d.gpus) {
      const what = d.models.join(", ");
      d.gpus.forEach((g, i) => parts.push(el("div.sys-gpu",
        this.head(d.gpus.length > 1 ? `GPU ${i + 1}` : "GPU", what, g.load, g.temp, `${g.name}${what ? `; a local model is running in ${what}` : ""}`),
        this.graph(this.gpu.get(`${i} ${g.name}`), `${g.name} load over the last few minutes`),
        g.memUsed === null ? null : this.meter(g.memTotal ? "VRAM" : "Mem", g.memUsed, g.memTotal))));
      if (!d.gpus.length) {
        parts.push(el("div.sys-gpu", el("div.sys-head", el("span.sys-title", { text: "GPU" }), el("span.sys-what", { text: what })),
          el("div.sys-none", { text: "This computer's GPU can't be read" })));
      }
    }
    this.root.replaceChildren(...parts);
    this.draw();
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
