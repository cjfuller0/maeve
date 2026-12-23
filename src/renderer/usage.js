// The usage panel at the bottom of the sidebar: how much each vendor's agents were used
// over a period (5 hours to 30 days), side by side: tokens over time, each vendor's
// share, and plan-limit use where the vendor exposes it.
import { el, fmtTokens, until, ago } from "./util.js";
import { VENDORS, ORDER, vendorIcon } from "./vendors.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const svg = (tag, attrs = {}) => {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};
const PERIOD_WORDS = { "5h": "5 hours", "24h": "24 hours", "7d": "7 days", "30d": "30 days" };
const pct = (x) => (x > 0 && x < 0.005 ? "<1%" : x < 1 && x >= 0.995 ? ">99%" : `${Math.round(x * 100)}%`);
const sessions = (n) => `${n} session${n === 1 ? "" : "s"}`;
const STATUS = { warning: "#e5c07b", critical: "#e06c75" };

export class UsagePanel {
  /** opts: {setPeriod(p), vendors(): the usage-vendors setting} */
  constructor(root, opts) {
    this.root = root;
    this.opts = opts;
    this.data = null;
    this.table = false;
    this.tip = el("div.usage-tip");
    document.body.append(this.tip);
  }

  update(data) {
    this.data = data;
    this.render();
  }

  /** The vendors to list: the setting's, or those installed, running or used. */
  shown() {
    const d = this.data;
    const picked = this.opts.vendors();
    return ORDER.filter((v) => (picked ? picked.includes(v)
      : d.running.includes(v) || d.installed.includes(v) || d.vendors[v]?.total > 0));
  }

  render() {
    const d = this.data;
    const root = this.root;
    this.hideTip();
    root.replaceChildren();
    if (!d) return;
    const shown = this.shown();
    // vendors that keep logs here can be compared; the rest can only be named
    const known = shown.filter((v) => d.vendors[v]);
    const unknown = shown.filter((v) => !d.vendors[v]);
    const total = known.reduce((s, v) => s + d.vendors[v].total, 0);
    // null when one vendor has all the tokens: "100%" next to "0%" says nothing
    const share = known.some((v) => total && d.vendors[v].total === total) ? null
      : (v) => (total ? d.vendors[v].total / total : 0);
    root.append(el("div.usage-head",
      el("span.usage-title", { text: "Usage", title: "Tokens are counted from this computer's logs. The limits below are your whole account's, servers included" }),

      el("span.usage-periods", { role: "group", "aria-label": "Period" }, Object.keys(PERIOD_WORDS).map((p) => el(`button${p === d.period ? ".on" : ""}`, {
        text: p, title: `The last ${PERIOD_WORDS[p]}`, "aria-pressed": String(p === d.period), on: { click: () => this.opts.setPeriod(p) },
      }))),
      known.length ? el("button.usage-toggle", {
        title: this.table ? "Show chart" : "Show as a table",
        text: this.table ? "Chart" : "Table",
        on: { click: () => { this.table = !this.table; this.render(); } },
      }) : null));
    if (this.opts.remote?.()) root.append(el("div.usage-here", { text: "Tokens: this computer · Limits: whole account", title: "What agents use on servers isn't in the token counts, but it is in the limits" }));
    if (!shown.length) {
      root.append(el("div.usage-empty", { text: "No coding agents found" }));
      return;
    }
    if (this.table && known.length) root.append(this.renderTable(known, share, total));
    else if (known.length) {
      const used = known.filter((v) => d.vendors[v].total > 0);
      if (used.length) root.append(this.renderChart(used), ...(share ? [this.renderShare(used, share)] : []));
      else root.append(el("div.usage-empty", { text: d.loading ? "Reading the agents' logs…" : `No tokens in the last ${PERIOD_WORDS[d.period]}` }));
      root.append(this.renderLegend(known, share));
    }
    if (unknown.length) {
      root.append(el("div.usage-nodata", {
        title: "These agents don't keep token counts on this computer that Maeve can read, so they aren't in the comparison",
      }, unknown.map((v) => vendorIcon(v, 11)), el("span", { text: `${unknown.map((v) => VENDORS[v].label).join(", ")}: no usage data` })));
    }
  }

  /** Each vendor's part of all the tokens, as one bar. The legend has the numbers. */
  renderShare(vendors, share) {
    return el("div.usage-share", { role: "img", "aria-label": `Share of tokens: ${vendors.map((v) => `${VENDORS[v].label} ${pct(share(v))}`).join(", ")}` },
      vendors.map((v) => el("span", { title: `${VENDORS[v].label}: ${pct(share(v))} of tokens`, style: { flexGrow: String(share(v)), background: VENDORS[v].series } })));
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
      "aria-label": `Tokens over the last ${PERIOD_WORDS[d.period]}: ${vendors.map((v) => `${VENDORS[v].label} ${fmtTokens(d.vendors[v].total)}`).join(", ")}` });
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
    chart.append(lbl(0, "start", `${d.period} ago`), lbl(W, "end", "now"));
    return chart;
  }

  renderLegend(vendors, share) {
    const d = this.data;
    const box = el("div.usage-legend");
    for (const v of vendors) {
      const u = d.vendors[v];
      box.append(el("div.usage-row", {
        title: `${VENDORS[v].label}, last ${PERIOD_WORDS[d.period]}: ${u.total.toLocaleString()} tokens (input + cache writes + output) in ${sessions(u.sessions)}`,
      },
      el("span.usage-swatch", { style: { background: VENDORS[v].series } }),
      vendorIcon(v, 12),
      el("span.usage-name", { text: VENDORS[v].label }),
      el("span.usage-total", { text: fmtTokens(u.total) }),
      share ? el("span.usage-pct", { text: pct(share(v)) }) : null));
      if (u.limits?.windows?.length) box.append(this.renderLimits(v, u.limits));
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

  renderTable(vendors, share, total) {
    const d = this.data;
    const t = el("table.usage-table", { title: "Tokens are input + cache writes + output" },
      el("tr", ["Agent", ...(share ? ["Share"] : []), "Tokens", "Sessions"].map((h) => el("th", { text: h }))));
    for (const v of vendors) {
      const u = d.vendors[v];
      t.append(el("tr",
        el("td", vendorIcon(v, 11), " ", VENDORS[v].label),
        share ? el("td", { text: pct(share(v)) }) : null,
        el("td", { text: fmtTokens(u.total), title: u.total.toLocaleString() }),
        el("td", { text: String(u.sessions) })));
      const lim = (u.limits?.windows || []).map((w) => `${w.label} ${Math.round(w.pct)}%`).join(", ");
      if (lim) t.append(el("tr.usage-lim", el("td", { colspan: share ? "4" : "3", text: `Limits used: ${lim}` })));
    }
    if (vendors.length > 1) {
      t.append(el("tr.usage-sum", el("td", { text: "Total" }), share ? el("td") : null, el("td", { text: fmtTokens(total), title: total.toLocaleString() }),
        el("td", { text: String(vendors.reduce((s, v) => s + d.vendors[v].sessions, 0)) })));
    }
    return t;
  }

  showTip(e, i, vendors) {
    const d = this.data;
    const t0 = new Date(d.start + i * d.binMs);
    const t1 = new Date(d.start + (i + 1) * d.binMs);
    const hm = (t) => t.toTimeString().slice(0, 5);
    const day = (t) => t.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
    const times = `${hm(t0)}–${hm(t1)}`;
    this.tip.replaceChildren(el("div.tip-head", { text: d.binMs >= 86400_000 ? day(t0) : d.period === "5h" ? times : `${day(t0)}, ${times}` }));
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
