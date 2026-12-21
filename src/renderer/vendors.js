// Vendor identity in the UI: name, logo and the fixed series colour for the usage chart.
import { ICONS } from "./vendor-icons.js";

// Series colours: categorical slots in a fixed order, checked for colour-blind
// separation and contrast on the sidebar background. Colour follows the vendor.
export const VENDORS = {
  claude: { label: "Claude", series: "#338ced" },
  codex: { label: "Codex", series: "#e76624" },
  cursor: { label: "Cursor", series: "#00a888" },
  gemini: { label: "Gemini", series: "#d28e05" },
  copilot: { label: "Copilot", series: "#9887ef" },
  other: { label: "Other agents", series: "#8b93a1" },
};
export const ORDER = Object.keys(VENDORS);

// Brand colours readable on the dark sidebar; the rest draw in the text colour.
const TINT = { claude: "#D97757", gemini: "#8E75B2" };
const SVG_NS = "http://www.w3.org/2000/svg";

/** A small inline logo for a vendor (a neutral badge where there is no mark). */
export function vendorIcon(id, size = 12) {
  const span = document.createElement("span");
  span.className = "vendor-icon";
  span.title = VENDORS[id]?.label || id;
  const icon = ICONS[id];
  if (!icon) {
    span.classList.add("vendor-badge");
    span.textContent = (VENDORS[id]?.label || id).slice(0, 1).toUpperCase();
    span.style.fontSize = `${Math.round(size * 0.72)}px`;
    span.style.width = span.style.height = `${size}px`;
    return span;
  }
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(SVG_NS, "path");
  p.setAttribute("d", icon.path);
  p.setAttribute("fill", TINT[id] || "currentColor");
  svg.append(p);
  span.append(svg);
  return span;
}
