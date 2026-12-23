// Themes: Ghostty's whole collection (the set cmux offers) plus Maeve's own, some of
// which dress the window too (fx: gradients, glass, glow, CRT scanlines; see style.css).
// A theme gives the terminal's colours; the window's colours are derived from them.
import { GHOSTTY } from "./themes-ghostty.js";

const ANSI = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

/** Maeve's own themes. term: xterm.js theme keys; accent: the ring/selection colour;
 * fx: the window treatment (style.css body[data-fx]); termAlpha: how opaque the
 * panes' background is, so the wallpaper shows through (default 1). */
export const MAEVE_THEMES = [
  {
    name: "Maeve Dark", accent: "#61afef",
    term: pal("#1e2127", "#d7dae0", "#d7dae0", "#3e4451",
      "#282c34 #e06c75 #98c379 #e5c07b #61afef #c678dd #56b6c2 #abb2bf",
      "#5c6370 #e06c75 #98c379 #e5c07b #61afef #c678dd #56b6c2 #ffffff"),
  },
  {
    name: "Maeve Light", accent: "#4078f2",
    term: pal("#fafafa", "#383a42", "#526eff", "#e5e5e6",
      "#383a42 #e45649 #50a14f #c18401 #4078f2 #a626a4 #0184bc #a0a1a7",
      "#696c77 #ca1243 #3e953a #986801 #2f5af3 #940095 #0b7fa8 #e5e5e6"),
  },
  {
    name: "Northern Lights", fx: "aurora", termAlpha: 0.78, accent: "#6ee7b7",
    description: "Northern lights drift behind glassy panes",
    term: pal("#0b1020", "#d8e3f0", "#7ee8c7", "#1f3a5a",
      "#1b2335 #f7768e #6ee7b7 #f6d38a #7aa2f7 #c4a1ff #5ee6e6 #b8c4d6",
      "#3b4661 #ff95a8 #9ff2cf #ffe3a8 #a3c0ff #dcc3ff #9bf3f3 #eef3fa"),
  },
  {
    name: "Neon Sunset", fx: "neon", termAlpha: 0.7, accent: "#ff4fd8",
    description: "Retro sunset gradient, a neon grid and glowing text",
    term: pal("#1a0b2e", "#f3e8ff", "#ff4fd8", "#4b1d6b",
      "#2a1446 #ff5c8a #3df5b0 #ffd166 #5ab0ff #ff4fd8 #2de2e6 #d9c7f0",
      "#5a3a80 #ff86a8 #7dffcb #ffe29a #8cc8ff #ff85e4 #7ff3f5 #ffffff"),
  },
  {
    name: "Phosphor", fx: "crt", accent: "#33ff66",
    description: "Green-screen CRT with scanlines and a soft glow",
    term: pal("#050d07", "#33ff66", "#33ff66", "#134d22",
      "#0f2914 #ff5f56 #33ff66 #c8ff3d #2ee6a6 #7dff9e #4dffc3 #a8ffbf",
      "#2a5c35 #ff8a80 #7dff9b #e2ff85 #73ffcb #b3ffc7 #8affdb #e6ffec"),
  },
  {
    name: "Amber CRT", fx: "crt", accent: "#ffb000",
    description: "Amber monochrome monitor, scanlines and all",
    term: pal("#100a02", "#ffb000", "#ffb000", "#4d3300",
      "#2a1c05 #ff5a36 #ffcc4d #ffd75e #ff9f1c #ffc46b #ffe08a #ffcf70",
      "#5c3f0d #ff8566 #ffdc80 #ffe699 #ffbd5c #ffd699 #fff0c2 #fff4d6"),
  },
  {
    name: "Glass", fx: "glass", termAlpha: 0, accent: "#8ab4ff",
    description: "Frosted-glass panes floating over soft colour",
    term: pal("#141824", "#eef1f8", "#ffffff", "#ffffff38",
      "#262c3d #ff7a93 #8ee6a8 #ffd98e #8ab4ff #d6a8ff #86e1fc #c9d1e3",
      "#4a5370 #ff9fb2 #b0f0c3 #ffe6b0 #adc9ff #e4c5ff #aaeafd #ffffff"),
  },
  {
    name: "Paper", fx: "paper", termAlpha: 0.55, accent: "#a8321f",
    description: "Warm paper grain, ink colours and serif headings",
    term: pal("#f4ecd8", "#3b3228", "#8b2e1f", "#e0d2b0",
      "#3b3228 #a8321f #4f6b2a #8a6100 #2f5d8a #8a3f7a #2e7470 #9c8f78",
      "#6e6252 #c4462f #66863a #a87a12 #4277ab #a55594 #3d918c #d9cdb3"),
  },
  {
    name: "Firelight", fx: "ember", termAlpha: 0.86, accent: "#ff7a1a",
    description: "Charcoal with a slow-breathing firelight glow",
    term: pal("#15100e", "#f2e3d5", "#ff7a1a", "#4a2a18",
      "#2a1f1a #ff5d4a #a9d46f #ffb347 #6fa8dc #e07ab8 #6cc4b8 #cdb8a6",
      "#5a463a #ff8a7a #c2e891 #ffcc80 #9cc4ec #f0a0d0 #9adcd2 #fff3e8"),
  },
  {
    name: "Spectrum", fx: "prism", accent: "#b49cff",
    description: "Near-black, with a rainbow edge round the focused pane",
    term: pal("#0d0d12", "#e6e6f0", "#ffffff", "#2e2e45",
      "#1d1d28 #ff6b8f #a6e07a #ffd56b #7fd8ff #b49cff #6be3c7 #c1c0d0",
      "#4a4a63 #ff8aa6 #c2ec9a #ffe599 #a3ebf2 #c8befa #94ecdc #ffffff"),
  },
];

export const DEFAULT_DARK = "Maeve Dark";
export const DEFAULT_LIGHT = "Maeve Light";

function pal(background, foreground, cursor, selectionBackground, normal, bright) {
  const t = { background, foreground, cursor, cursorAccent: background, selectionBackground };
  normal.split(" ").forEach((c, i) => (t[ANSI[i]] = c));
  bright.split(" ").forEach((c, i) => (t[`bright${ANSI[i][0].toUpperCase()}${ANSI[i].slice(1)}`] = c));
  return t;
}

function fromGhostty(s) {
  const [bg, fg, cur, curText, selBg, selFg, ...p] = s.split(" ").map((x) => (x ? `#${x}` : ""));
  const t = pal(bg, fg, cur || fg, selBg || mix(bg, fg, 0.25), p.slice(0, 8).join(" "), p.slice(8, 16).join(" "));
  if (curText) t.cursorAccent = curText;
  if (selFg) t.selectionForeground = selFg;
  return t;
}

// ------------------------------------------------------------ colour helpers
const rgb = (h) => {
  const m = String(h).replace("#", "");
  const n = parseInt(m.length === 3 ? m.replace(/./g, "$&$&") : m.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const toHex = (c) => `#${c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("")}`;
export const mix = (a, b, t) => toHex(rgb(a).map((v, i) => v + (rgb(b)[i] - v) * t));
const withAlpha = (h, a) => `${toHex(rgb(h))}${Math.round(a * 255).toString(16).padStart(2, "0")}`;
const lum = (h) => {
  const [r, g, b] = rgb(h).map((v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};
export const isDark = (bg) => lum(bg) < 0.25;

// ------------------------------------------------------------ lookup
const byName = new Map(MAEVE_THEMES.map((t) => [t.name.toLowerCase(), t]));

/** Every theme: {name, source: "maeve"|"ghostty", dark, fx, description}. Maeve's first. */
let listCache = null;
export function listThemes() {
  if (!listCache) {
    listCache = [
      ...MAEVE_THEMES.map((t) => ({ name: t.name, source: "maeve", dark: isDark(t.term.background), fx: t.fx || null, description: t.description || "" })),
      ...Object.entries(GHOSTTY)
        .filter(([n]) => !byName.has(n.toLowerCase()))
        .map(([name, s]) => ({ name, source: "ghostty", dark: isDark(`#${s.split(" ")[0]}`), fx: null, description: "" })),
    ];
  }
  return listCache;
}

/** The user's own, from the themes folder: {name: colours}. */
export function addThemes(own) {
  for (const [name, s] of Object.entries(own || {})) {
    if (byName.has(name.toLowerCase())) continue;
    for (const k of Object.keys(GHOSTTY)) if (k.toLowerCase() === name.toLowerCase()) delete GHOSTTY[k];
    GHOSTTY[name] = s;
    resolved.delete(name);
  }
  listCache = null;
}

/** A theme by name, case-insensitively; null if there is none. */
export function findTheme(name) {
  const key = String(name || "").trim().toLowerCase();
  if (!key) return null;
  const own = byName.get(key);
  if (own) return own.name;
  return Object.keys(GHOSTTY).find((n) => n.toLowerCase() === key) || null;
}

const kindOf = (name) => (listThemes().find((t) => t.name === name).dark ? "dark" : "light");

/** What the settings say: {cfg: {match, theme, dark, light}, problems: [message]}. A theme
 * that doesn't exist, or a light one set as the dark theme, gives way to the default. */
export function readThemes(values) {
  const problems = [];
  const read = (key, fallback, kind) => {
    const found = findTheme(values[key]);
    if (!found) problems.push(`${key}: there is no theme called "${values[key]}"`);
    else if (kind && kindOf(found) !== kind) problems.push(`${key}: ${found} is a ${kindOf(found)} theme`);
    else return found;
    return fallback;
  };
  const cfg = {
    match: values["match-system"],
    theme: read("theme", DEFAULT_DARK),
    dark: read("dark-theme", DEFAULT_DARK, "dark"),
    light: read("light-theme", DEFAULT_LIGHT, "light"),
  };
  return { cfg, problems };
}

/** Start or stop matching the system. The theme in use carries over to its own half of
 * the pair, unless a theme was already picked for that. */
export function withMatch(cfg, match) {
  const next = { ...cfg, match };
  const kind = kindOf(cfg.theme);
  if (match && !cfg.match && cfg[kind] === (kind === "dark" ? DEFAULT_DARK : DEFAULT_LIGHT)) next[kind] = cfg.theme;
  return next;
}

/** The colours for one theme, resolved: {name, dark, fx, term (xterm.js), vars (CSS)}. */
const resolved = new Map();
export function getTheme(name) {
  const found = findTheme(name) || DEFAULT_DARK;
  if (resolved.has(found)) return resolved.get(found);
  const own = byName.get(found.toLowerCase());
  const term = own ? { ...own.term } : fromGhostty(GHOSTTY[found]);
  const bg = term.background;
  const fg = term.foreground;
  const dark = isDark(bg);
  // the accent must stand out from the background: blue, else bright blue, else the text
  const accent = own?.accent || [term.blue, term.brightBlue, term.cyan, fg].find((c) => contrast(c, bg) >= 2.2) || fg;
  const termAlpha = own?.termAlpha ?? 1;
  // themes with effects: the pane draws the background, edge to edge (the terminal's
  // canvas stops short of them), and the terminal draws none, so a CRT's glow can
  // follow the glyphs and a wallpaper can show through
  if (own?.fx) term.background = withAlpha(bg, 0);
  const ink = dark ? "#ffffff" : "#000000";
  Object.assign(term, {
    scrollbarSliderBackground: withAlpha(fg, 0.14),
    scrollbarSliderHoverBackground: withAlpha(fg, 0.24),
    scrollbarSliderActiveBackground: withAlpha(fg, 0.32),
  });
  const vars = {
    "--bg": bg,
    "--side-bg": mix(bg, fg, dark ? 0.035 : 0.045),
    "--pop": dark ? mix(bg, fg, 0.09) : mix(bg, "#ffffff", 0.6),
    "--deep": dark ? mix(bg, "#000000", 0.25) : mix(bg, fg, 0.05),
    "--fg": fg,
    "--ring": accent,
    "--ink": ink,
    "--red": term.red,
    "--green": contrast(term.green, bg) >= 1.8 ? term.green : term.brightGreen,
    "--yellow": contrast(term.yellow, bg) >= 1.8 ? term.yellow : mix(term.yellow, fg, 0.4),
    "--blue": accent,
    "--shadow": dark ? "rgba(0, 0, 0, 0.45)" : "rgba(40, 30, 20, 0.18)",
    "--pane-bg": own?.fx ? withAlpha(bg, termAlpha) : "transparent",
  };
  const t = { name: found, dark, fx: own?.fx || null, term, vars };
  resolved.set(found, t);
  return t;
}

/** Colour chips for a picker row: the theme's background, text and six ANSI colours. */
export function swatches(name) {
  const t = getTheme(name);
  return { bg: t.vars["--bg"], fg: t.vars["--fg"], colors: [t.term.red, t.term.green, t.term.yellow, t.term.blue, t.term.magenta, t.term.cyan] };
}
