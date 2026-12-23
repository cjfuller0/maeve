// Holiday decorations: a garland along the top, the current workspace in the day's colour,
// and for a moment something falling over the sidebar. Never over a terminal.
import { el } from "./util.js";
import { HOLIDAYS, holidayFor } from "../shared/holidays.js";

const api = window.maeve;
const NAMES = { halloween: "Halloween", thanksgiving: "Thanksgiving", christmas: "Christmas", "new-year": "New Year", valentines: "Valentine's Day", easter: "Easter" };
const SIGNS = { halloween: "🎃", thanksgiving: "🦃", christmas: "🎄", "new-year": "🎉", valentines: "💝", easter: "🐣" };

const FALL_MS = 16_000;

// what hangs on the string: drawn around 0,0, downwards
const bulb = (c) => `<rect x="-1.5" y="-1" width="3" height="3" fill="#6b7280"/><ellipse cy="5" rx="2.8" ry="4" fill="${c}"/><ellipse cx="-.9" cy="3.8" rx=".7" ry="1.3" fill="#fff" opacity=".55"/>`;
const flag = (c) => `<path d="M-5 0H5L0 9Z" fill="${c}"/>`;
const pumpkin = () => `<path d="M0 1V-1" stroke="#5b8c3a" stroke-width="1.6"/><ellipse cy="5" rx="5.5" ry="4.3" fill="#f28c28"/><path d="M-3 4.2l1.2-1.6L-.6 4.2ZM.6 4.2l1.2-1.6L3 4.2ZM-3 6h6L1.5 7.8h-3Z" fill="#3b1d05"/>`;
const leaf = (c) => `<path d="M0 0C5 2 5 7 0 11C-5 7-5 2 0 0Z" fill="${c}"/><path d="M0 0V9" stroke="#0004" stroke-width=".7"/>`;
const star = (c) => `<path transform="translate(0 5)" d="M0-5L1.4-1.6 5-1.5 2.2.8 3.1 4.4 0 2.4-3.1 4.4-2.2.8-5-1.5-1.4-1.6Z" fill="${c}"/>`;
const heart = (c) => `<path d="M0 9.5C-7 4.5-5 0-2.4 0-1 0 0 1.6 0 1.6S1 0 2.4 0C5 0 7 4.5 0 9.5Z" fill="${c}"/>`;
const egg = (c) => `<ellipse cy="5" rx="3.8" ry="4.9" fill="${c}"/><path d="M-3.6 5.2l1.8-1.3 1.8 1.3 1.8-1.3 1.8 1.3" fill="none" stroke="#fff" stroke-width=".9"/>`;

const LOOKS = {
  halloween: { colour: "#f28c28", string: "#7c5a9e", hang: [pumpkin(), flag("#7b4fb5"), pumpkin(), flag("#4a3560")], fall: ["🎃", "👻", "🦇", "🕷️"] },
  thanksgiving: { colour: "#d9822b", string: "#8a6240", hang: ["#c8451f", "#e39a2d", "#8f5a2a", "#d96c1e"].map(leaf), fall: ["🍂", "🍁", "🦃", "🍂"] },
  christmas: { colour: "#d64545", string: "#3f7d4e", hang: ["#e5484d", "#f5c542", "#3fb56b", "#4c9be8"].map(bulb), fall: ["❄️", "❄️", "⭐", "❄️", "🎄"] },
  "new-year": { colour: "#e0b63c", string: "#8d8f98", hang: ["#e8c04a", "#c9ced8", "#f0d47c", "#9fb4d8"].map(star), fall: ["🎉", "✨", "🎆", "✨"] },
  valentines: { colour: "#e8557f", string: "#a86478", hang: ["#e5395f", "#f58cab", "#c92f55", "#f9b4c6"].map(heart), fall: ["❤️", "💕", "🌹", "💌"] },
  easter: { colour: "#a98be0", string: "#87a878", hang: ["#f4a9c4", "#8ecbe8", "#f2d675", "#a9d98c"].map(egg), fall: ["🥚", "🐣", "🌷", "🐰"] },
};

/** One stretch of the garland, to repeat: a string in two bows with four things on it. */
function garland({ string, hang }) {
  const at = [[12, 3.6], [36, 3.6], [60, 3.6], [84, 3.6]];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="16"><path d="M0 .5Q24 8 48 .5Q72 8 96 .5" fill="none" stroke="${string}" stroke-width="1.2"/>${at.map(([x, y], i) => `<g transform="translate(${x} ${y})">${hang[i]}</g>`).join("")}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

export class Holiday {
  constructor(app) {
    this.app = app;
    this.now = null;
    // Maeve stays open for days: the date changes under it
    setInterval(() => this.update(), 10 * 60_000);
  }

  /** The colour for the current workspace, or null. */
  get colour() {
    return this.now ? LOOKS[this.now].colour : null;
  }

  /** Put up, change or take down the decorations, as the setting and the date say. */
  update() {
    const next = holidayFor(this.app.settings.holiday);
    if (next === this.now) return;
    this.now = next;
    this.$fall?.remove();
    const { body } = document;
    const { $holiday } = this.app;
    $holiday.hidden = !next;
    if (next) {
      $holiday.textContent = SIGNS[next];
      $holiday.title = `${NAMES[next]} decorations: click to turn them off or change them`;
      $holiday.setAttribute("aria-label", $holiday.title);
    }
    if (next) {
      body.dataset.holiday = next;
      body.style.setProperty("--garland", garland(LOOKS[next]));
      this.fall(LOOKS[next].fall);
    } else {
      delete body.dataset.holiday;
      body.style.removeProperty("--garland");
    }
    this.app.applyChosen();
  }

  /** Off, or another: from the button that is there while they are up. */
  async menu() {
    const id = await api.popupMenu([
      { id: "off", label: "Turn Off Holiday Decorations" },
      null,
      ...HOLIDAYS.filter((h) => h !== this.now).map((h) => ({ id: h, label: `${SIGNS[h]} ${NAMES[h]}` })),
      ...(this.app.settings.holiday === "auto" ? [] : [{ id: "auto", label: "Each Around Its Date" }]),
    ]);
    if (id) this.app.changeSettings({ holiday: id });
  }

  /** Once, when they go up: it would be in the way for longer, and cost power. */
  fall(what) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const bits = Array.from({ length: 16 }, (_, i) => {
      const e = el("span", { text: what[i % what.length] });
      const secs = 5 + Math.random() * 4;
      Object.assign(e.style, {
        left: `${Math.random() * 94}%`, fontSize: `${10 + Math.random() * 8}px`,
        animationDuration: `${secs}s`, animationDelay: `${Math.random() * (FALL_MS / 1000 - secs)}s`,
      });
      e.style.setProperty("--sway", `${Math.round(Math.random() * 50 - 25)}px`);
      return e;
    });
    const box = this.$fall = el("div.holiday-fall", { "aria-hidden": "true" }, bits);
    this.app.$sidebar.append(box);
    setTimeout(() => box.remove(), FALL_MS);
  }
}
