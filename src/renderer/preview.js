// Files as they are meant to be seen: Markdown as a page, pictures, sound and film.
// A Markdown file can come from anyone: its HTML is cleaned, nothing in it runs, and
// nothing is loaded from the web.
import { Marked } from "marked";
import DOMPurify from "dompurify";
import { highlightCode, classHighlighter } from "@lezer/highlight";
import { el } from "./util.js";

const api = window.maeve;

const MEDIA = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon", svg: "image/svg+xml",
  mp4: "video/mp4", webm: "video/webm", mov: "video/mp4", mp3: "audio/mpeg", ogg: "audio/ogg", oga: "audio/ogg", wav: "audio/wav", flac: "audio/flac", m4a: "audio/mp4",
};
const extOf = (file) => file.split("/").pop().split(".").pop().toLowerCase();
export const mediaType = (file) => (Object.hasOwn(MEDIA, extOf(file)) ? MEDIA[extOf(file)] : null);
export const isMarkdown = (file) => /^(md|markdown|mdown|mkd|mdx)$/.test(extOf(file));

/** dir + "../a.png" -> a path; null for what isn't a file beside it. */
export function beside(dir, link) {
  let name = link.replace(/[?#].*$/, "");
  if (!name || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(name)) return null;
  try {
    name = decodeURIComponent(name);
  } catch {
    /* as it is */
  }
  const out = [];
  for (const part of (name.startsWith("/") || name.startsWith("~") ? name : `${dir}/${name}`).split("/")) {
    if (part === "..") out.length > 1 && out.pop();
    else if (part !== "." && (part || !out.length)) out.push(part);
  }
  return out.join("/") || "/";
}

const slug = (text) => text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");

const marked = new Marked({ gfm: true });

let diagrams = null;
function loadDiagrams() {
  return (diagrams ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "../../dist/diagrams.js";
    s.onload = () => resolve(window.maeveDiagrams);
    s.onerror = () => { diagrams = null; reject(new Error("could not load the diagram code")); };
    document.head.append(s);
  }));
}
let drawn = 0;

/** A Markdown page. opts: {file, host, dark, language(name), open(path), browse(url)} */
export async function markdownPage(text, opts) {
  const dir = opts.file.replace(/\/[^/]*$/, "") || "/";
  const front = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  const page = el("div.md");
  // no styles or ids of its own: those could dress it up as a part of the window
  page.append(DOMPurify.sanitize(marked.parse(front ? text.slice(front[0].length) : text), {
    RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ["style", "form", "button", "textarea", "select", "iframe", "object", "embed", "video", "audio", "dialog"],
    FORBID_ATTR: ["style", "id", "name", "class", "srcset", "autofocus", "popover"], ADD_ATTR: ["data-lang"],
  }));
  if (front) page.prepend(el("pre.md-front", el("code", { text: front[1] })));
  for (const box of page.querySelectorAll("input")) box.type === "checkbox" ? (box.disabled = true) : box.remove();
  const ids = new Map();
  for (const h of page.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
    const s = slug(h.textContent);
    const n = ids.get(s) || 0;
    ids.set(s, n + 1);
    h.dataset.at = n ? `${s}-${n}` : s;
  }
  for (const a of page.querySelectorAll("a[href]")) {
    const to = a.getAttribute("href");
    a.title ||= to;
    a.addEventListener("click", (e) => {
      e.preventDefault();
      if (to.startsWith("#")) return jump(page, to.slice(1));
      const file = beside(dir, to);
      if (file) opts.open(file);
      else if (/^(https?|mailto):/i.test(to)) opts.browse(to, e);
    });
  }
  const later = [];
  for (const img of page.querySelectorAll("img")) {
    const src = img.getAttribute("src") || "";
    if (src.startsWith("data:image/")) continue;
    img.removeAttribute("src");
    const file = beside(dir, src);
    const missing = (why) => img.replaceWith(el("span.md-noimg", { text: `🖼 ${img.alt || src}`, title: why }));
    if (!file || !mediaType(file)) missing("Pictures from the web aren't loaded here");
    else later.push(api.files("media", file, opts.host).then((r) => (r.error ? missing(r.error) : (img.src = `data:${mediaType(file)};base64,${r.ok}`))));
  }
  return { page, front, done: Promise.all([...later, codeIn(page, text, opts)]) };
}

/** Colours for code, and diagrams drawn. The language's name went with the classes: it is
 * read from the source again, block by block. */
async function codeIn(page, text, opts) {
  const langs = [];
  marked.walkTokens(marked.lexer(text.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, "")), (t) => t.type === "code" && langs.push((t.lang || "").trim().split(/\s+/)[0].toLowerCase()));
  const blocks = [...page.querySelectorAll("pre:not(.md-front) > code")];
  for (const [i, code] of blocks.entries()) {
    if (blocks.length !== langs.length) break; // raw HTML has some of its own: which is which isn't known
    const lang = langs[i];
    if (lang === "mermaid") await diagram(code, opts);
    else if (lang) colour(code, opts.language(lang));
  }
}

function colour(code, parser) {
  if (!parser) return;
  const src = code.textContent;
  const out = [];
  highlightCode(src, parser.parse(src), classHighlighter, (text, cls) => out.push(cls ? el("span", { class: cls, text }) : text), () => out.push("\n"));
  code.replaceChildren(...out);
}

async function diagram(code, { dark }) {
  const pre = code.parentNode;
  const src = code.textContent;
  try {
    const mermaid = await loadDiagrams();
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "default", suppressErrorRendering: true });
    const { svg } = await mermaid.render(`diagram-${++drawn}`, src);
    // as a picture: whatever is in it can't reach the window
    pre.replaceWith(el("img.md-diagram", { alt: "Diagram", src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized(svg))}` }));
  } catch (e) {
    pre.after(el("div.md-wrong", { text: `This diagram can't be drawn: ${String(e.message || e).split("\n")[0]}` }));
  }
}

/** Mermaid sizes to a container; a picture needs a size of its own. */
function sized(svg) {
  const doc = new DOMParser().parseFromString(svg, "text/html").querySelector("svg");
  const box = (doc.getAttribute("viewBox") || "").split(/[\s,]+/).map(Number);
  if (box.length === 4 && box.every(Number.isFinite)) {
    doc.setAttribute("width", String(Math.ceil(box[2])));
    doc.setAttribute("height", String(Math.ceil(box[3])));
    doc.style.maxWidth = "";
  }
  return new XMLSerializer().serializeToString(doc);
}

export function jump(page, id) {
  let want = id;
  try {
    want = decodeURIComponent(id);
  } catch {
    /* as it is */
  }
  [...page.querySelectorAll("[data-at]")].find((h) => h.dataset.at === want.toLowerCase())?.scrollIntoView({ block: "start" });
}

/** A picture, film or sound. */
export async function mediaPage(file, host) {
  const type = mediaType(file);
  const r = await api.files("media", file, host);
  if (r.error) return el("div.notes-empty", { text: r.error });
  const src = `data:${type};base64,${r.ok}`;
  const box = el("div.media");
  if (!type.startsWith("image/")) {
    box.append(el(type.startsWith("video/") ? "video" : "audio", { src, controls: true }));
    return box;
  }
  const size = el("span.media-size");
  const img = el("img", { src, alt: file.split("/").pop(), title: "Click for its real size", on: {
    load: () => (size.textContent = `${img.naturalWidth} × ${img.naturalHeight}`), click: () => box.classList.toggle("full"),
    error: () => img.replaceWith(el("div.notes-empty", { text: "This picture can't be shown" })),
  } });
  box.append(img, size);
  return box;
}

/** Find in a page of text: marks what matches, and goes from one to the next. */
export class PageFind {
  constructor(root) {
    this.root = root;
    this.hits = [];
    this.at = -1;
  }

  search(query) {
    this.query = query;
    this.hits = [];
    this.at = -1;
    const q = query.toLowerCase();
    const walk = q ? document.createTreeWalker(this.root(), NodeFilter.SHOW_TEXT) : null;
    while (walk?.nextNode() && this.hits.length < 2000) {
      const text = walk.currentNode.data.toLowerCase();
      if (text.length !== walk.currentNode.data.length) continue; // a letter that grows when lowered
      for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) {
        const r = new Range();
        r.setStart(walk.currentNode, i);
        r.setEnd(walk.currentNode, i + q.length);
        this.hits.push(r);
      }
    }
    CSS.highlights.set("found", new Highlight(...this.hits));
  }

  go(query, back) {
    if (query !== this.query || !this.hits.every((r) => r.startContainer.isConnected)) this.search(query);
    const n = this.hits.length;
    if (!n) return CSS.highlights.delete("found-now");
    this.at = this.at < 0 ? (back ? n - 1 : 0) : (this.at + (back ? n - 1 : 1)) % n;
    const r = this.hits[this.at];
    CSS.highlights.set("found-now", new Highlight(r));
    r.startContainer.parentElement.scrollIntoView({ block: "center" });
  }

  clear() {
    this.query = null;
    CSS.highlights.delete("found");
    CSS.highlights.delete("found-now");
  }
}
