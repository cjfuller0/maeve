// The usage panel at the bottom of the sidebar: tokens per vendor over the last 5
// hours (stacked bars, one per 10 minutes) and plan-limit use where the vendor exposes
// it, for the vendors whose agents are running anywhere in Maeve.
import { el, fmtTokens, until, ago } from "./util.js";
import { VENDORS, ORDER, vendorIcon } from "./vendors.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const svg = (tag, attrs = {}) => {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};
const STATUS = { warning: "#e5c07b", critical: "#e06c75" };

export class UsagePanel {
  constructor(root) {
    this.root = root;
    this.data = null;
    this.table = false;
    this.tip = el("div.usage-tip");
    document.body.append(this.tip);
  }

  update(data) {
    this.data = data;
    this.render();
  }

  render() {
    const d = this.data;
    const root = this.root;
    root.replaceChildren();
    if (!d) return;
    const shown = ORDER.filter((v) => d.running.includes(v));
    const head = el("div.usage-head",
      el("span.usage-title", { text: "Usage" }),
      el("span.usage-span", { text: "last 5h" }),
      shown.length ? el("button.usage-toggle", {
        title: this.table ? "Show chart" : "Show as a table",
        text: this.table ? "Chart" : "Table",
        on: { click: () => { this.table = !this.table; this.render(); } },
      }) : null);
    root.append(head);
    if (!shown.length) {
      root.append(el("div.usage-empty", { text: "No agents running" }));
      return;
    }
    const withBins = shown.filter((v) => d.vendors[v]?.bins?.some((x) => x > 0));
    if (this.table) root.append(this.renderTable(shown));
    else if (withBins.length) root.append(this.renderChart(withBins));
    else root.append(el("div.usage-empty", { text: "No tokens in the last 5 hours" }));
    if (!this.table) root.append(this.renderLegend(shown));
  }

  renderChart(vendors) {
    const d = this.data;
    const n = d.vendors[vendors[0]].bins.length;
    const W = 240;
    const H = 46;
    const gap = 2;
    const bw = (W - gap * (n - 1)) / n;
    const totals = Array.from({ length: n }, (_, i) => vendors.reduce((s, v) => s + (d.vendors[v].bins[i] || 0), 0));
    const max = Math.max(...totals, 1);
    const chart = svg("svg", { viewBox: `0 0 ${W} ${H + 12}`, class: "usage-chart", role: "img",
      "aria-label": `Tokens per 10 minutes over the last 5 hours: ${vendors.map((v) => `${VENDORS[v].label} ${fmtTokens(d.vendors[v].total)}`).join(", ")}` });
    chart.append(svg("line", { x1: 0, x2: W, y1: H + 0.5, y2: H + 0.5, class: "usage-base" }));
    for (let i = 0; i < n; i++) {
      const x = i * (bw + gap);
      let y = H;
      const segs = vendors.map((v) => ({ v, t: d.vendors[v].bins[i] || 0 })).filter((s) => s.t > 0);
      segs.forEach((s, j) => {
        const h = Math.max((s.t / max) * (H - 2), 1.5);
        const top = j === segs.length - 1;
        // 2px surface gap between stacked segments; only the top segment is rounded
        const segH = Math.max(h - (j > 0 ? gap : 0), 1);
        const yTop = y - h;
        chart.append(top
          ? svg("path", { d: roundedTop(x, yTop + (j > 0 ? gap : 0), bw, segH, Math.min(2, bw / 2)), fill: VENDORS[s.v].series })
          : svg("rect", { x, y: yTop + (j > 0 ? gap : 0), width: bw, height: segH, fill: VENDORS[s.v].series }));
        y = yTop;
      });
      // hit target: the whole column, taller than the marks
      const hit = svg("rect", { x: x - gap / 2, y: 0, width: bw + gap, height: H, class: "usage-hit" });
      hit.addEventListener("pointerenter", (e) => this.showTip(e, i, vendors));
      hit.addEventListener("pointermove", (e) => this.placeTip(e));
      hit.addEventListener("pointerleave", () => this.hideTip());
      chart.append(hit);
    }
    const lbl = (x, anchor, text) => {
      const t = svg("text", { x, y: H + 11, "text-anchor": anchor, class: "usage-axis" });
      t.textContent = text;
      return t;
    };
    chart.append(lbl(0, "start", "5h ago"), lbl(W, "end", "now"));
    return chart;
  }

  renderLegend(vendors) {
    const d = this.data;
    const box = el("div.usage-legend");
    for (const v of vendors) {
      const u = d.vendors[v];
      const row = el("div.usage-row",
        el("span.usage-swatch", { style: { background: VENDORS[v].series } }),
        vendorIcon(v, 12),
        el("span.usage-name", { text: VENDORS[v].label }),
        el("span.usage-total", { text: u ? fmtTokens(u.total) : "–", title: u ? `${u.total.toLocaleString()} tokens in the last 5 hours (input + cache writes + output)` : "No local usage data for this agent" }));
      box.append(row);
      const limits = u?.limits?.windows || [];
      if (limits.length) box.append(this.renderLimits(v, u.limits));
      else if (!u) box.append(el("div.usage-note", { text: "no local usage data" }));
    }
    return box;
  }

  renderLimits(v, limits) {
    const wrap = el("div.usage-limits");
    for (const w of limits.windows) {
      const pct = Math.max(0, Math.min(100, w.pct));
      const level = pct >= 90 ? "critical" : pct >= 75 ? "warning" : null;
      const title = `${VENDORS[v].label} ${w.label} limit: ${pct.toFixed(0)}% used`
        + (w.resetsAt ? `, resets in ${until(w.resetsAt)}` : "") + ` (as of ${ago(limits.t)})`;
      wrap.append(el("span.limit", { title },
        level ? el("span.limit-icon", { text: "!", style: { color: STATUS[level] } }) : null,
        el("span.limit-label", { text: w.label }),
        el("span.limit-meter", el("span.limit-fill", { style: { width: `${pct}%`, background: level ? STATUS[level] : "currentColor" } })),
        el("span.limit-pct", { text: `${pct.toFixed(0)}%` })));
    }
    return wrap;
  }

  renderTable(vendors) {
    const d = this.data;
    const t = el("table.usage-table");
    t.append(el("tr", el("th", { text: "Agent" }), el("th", { text: "Tokens 5h" }), el("th", { text: "Limits" })));
    for (const v of vendors) {
      const u = d.vendors[v];
      const lim = (u?.limits?.windows || []).map((w) => `${w.label} ${Math.round(w.pct)}%`).join(", ") || "–";
      t.append(el("tr",
        el("td", vendorIcon(v, 11), " ", VENDORS[v].label),
        el("td", { text: u ? u.total.toLocaleString() : "no data" }),
        el("td", { text: lim })));
    }
    return t;
  }

  showTip(e, i, vendors) {
    const d = this.data;
    const t0 = new Date(d.start + i * d.binMs);
    const t1 = new Date(d.start + (i + 1) * d.binMs);
    const hm = (t) => t.toTimeString().slice(0, 5);
    this.tip.replaceChildren(el("div.tip-head", { text: `${hm(t0)}–${hm(t1)}` }));
    for (const v of vendors) {
      this.tip.append(el("div.tip-row",
        el("span.usage-swatch", { style: { background: VENDORS[v].series } }),
        el("span", { text: VENDORS[v].label }),
        el("span.tip-val", { text: fmtTokens(d.vendors[v].bins[i] || 0) })));
    }
    this.tip.classList.add("show");
    this.placeTip(e);
  }

  placeTip(e) {
    const r = this.tip.getBoundingClientRect();
    this.tip.style.left = `${Math.min(e.clientX + 12, innerWidth - r.width - 8)}px`;
    this.tip.style.top = `${e.clientY - r.height - 10}px`;
  }

  hideTip() {
    this.tip.classList.remove("show");
  }
}

/** A bar with rounded top corners anchored on the baseline. */
function roundedTop(x, y, w, h, r) {
  r = Math.min(r, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
