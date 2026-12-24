// The first screen: which agents are here, which project, and off they go, each on a branch
// and in a folder of its own. Again from the command palette: "Getting Started…".
import { el, basename } from "./util.js";
import { vendorIcon } from "./vendors.js";

const api = window.maeve;

export async function welcome(app, dir) {
  if (document.querySelector(".wc")) return;
  const before = document.activeElement;
  const mac = app.env.platform === "darwin";
  const box = el("div.dlg.wc", { role: "dialog", "aria-modal": "true", "aria-label": "Welcome to Maeve", tabindex: "-1" });
  const close = () => { back.remove(); before?.focus?.(); };
  const back = el("div.dlg-back", { on: { keydown: (e) => {
    e.stopPropagation();
    if (e.key === "Escape") return close();
    if (e.key !== "Tab") return;
    const all = [...box.querySelectorAll("button:not(:disabled), input:not(:disabled)")];
    const i = all.indexOf(document.activeElement) + (e.shiftKey ? -1 : 1);
    e.preventDefault();
    all[(i + all.length) % all.length]?.focus();
  } } }, box);
  const btn = (text, fn, main) => el(`button.set-btn${main ? ".dlg-ok" : ""}`, { text, on: { click: fn } });
  // what it takes to get one ready is a program that asks things: it gets a tab
  const inTab = (command) => { close(); app.cur.newTab({ run: command }); };
  box.append(el("b", { text: "Welcome to Maeve" }), el("div.dlg-text", { text: "Looking for your agents…" }));
  document.body.append(back);
  box.focus();

  const [found, first] = await Promise.all([api.doctor(), api.lookAt(dir)]);
  if (!back.isConnected) return;
  let place = first;
  const agents = found.filter((x) => x.kind === "agent" && x.state !== "off");
  const others = found.filter((x) => x.kind === "agent" && x.state === "off");
  const picked = new Set(agents.filter((a) => a.state === "ok").slice(0, 2).map((a) => a.id));
  const problem = el("div.wc-problem", { role: "alert" });
  const $place = el("span.wc-dir"), $how = el("div.dlg-text"), go = btn("Start", () => start(), true);
  const draw = () => {
    $place.textContent = place.dir === app.env.home ? "No project chosen" : place.dir.replace(app.env.home, "~");
    const n = picked.size;
    $how.textContent = place.dir === app.env.home ? "Choose the folder of a project, best one that is in git."
      : !place.repo ? `${basename(place.dir)} isn't a git repository with a commit${n > 1 ? ", so they would edit the same files: start one, or run git init and commit first" : ". It works, but branches and Ready to Land need one"}.`
        : n > 1 ? "Each gets a branch and a folder of its own next to the project, so they can't get in each other's way." : "It works in the project's folder. Choose two, and each gets a branch and a folder of its own.";
    go.textContent = n > 1 ? `Start ${n} Agents` : "Start";
    go.disabled = !n || place.dir === app.env.home || (n > 1 && !place.repo);
  };
  const start = async () => {
    go.disabled = true;
    problem.textContent = "";
    const chosen = agents.filter((a) => picked.has(a.id));
    try {
      if (chosen.length === 1) app.newWorkspace({ cwd: place.dir, run: chosen[0].bin, root: true });
      else {
        const made = [];
        for (const a of chosen) made.push(await app.openWorktree(`${a.id}-1`, place.dir, { run: a.bin, root: true, select: !made.length }));
        close();
        app.select(made[0].ws);
        const ask = made.find((m) => m.setup);
        if (ask) {
          await app.askSetup(ask.path, null);
          for (const m of made) if (m.setup) await app.setUp(m.ws, m.path);
        }
      }
      close();
      app.refocus();
    } catch (e) {
      problem.textContent = `That didn't work: ${e.message}`;
      draw();
    }
  };
  const missing = found.filter((x) => x.kind === "tool" && ["bad", "warn"].includes(x.state) && x.id !== "agents");
  box.replaceChildren(el("b", { text: "Welcome to Maeve" }),
    el("div.dlg-text", { text: "Several coding agents at once, whoever makes them: see which one needs you, and what is ready to merge." }),
    el("div.wc-head", { text: agents.length ? "1. Your agents" : "1. Get an agent" }),
    ...agents.map((a) => el("label.wc-agent", el("input", { type: "checkbox", ...(picked.has(a.id) ? { checked: "" } : {}), on: { change: (e) => { picked[e.target.checked ? "add" : "delete"](a.id); draw(); } } }),
      vendorIcon(a.id, 14), el("span", { text: a.label }), el(`span.wc-state.${a.state}`, { text: a.state === "ok" ? "" : a.text }), a.fix ? btn("Sign In", () => inTab(a.fix)) : null)),
    ...(agents.length ? [] : others.filter((a) => ["claude", "codex"].includes(a.id)).map((a) => el("div.wc-agent", vendorIcon(a.id, 14), el("span", { text: a.label }), el("code.wc-state", { text: a.fix }), btn("Install", () => inTab(a.fix))))),
    ...(agents.length ? [
      el("div.wc-head", { text: "2. Your project" }),
      el("div.wc-agent", $place, btn("Choose…", async () => { const d = await api.chooseFolder(); if (d) { place = await api.lookAt(d); draw(); } })), $how,
      el("div.wc-head", { text: "3. Then" }),
      el("div.dlg-text", { text: `Give each something to do. One that needs you turns orange in the sidebar; ${mac ? "⌘⇧I" : "Ctrl+Shift+I"} answers it from anywhere. What is finished is in Ready to Land: ${mac ? "⌘⇧⌥L" : "Ctrl+Shift+Alt+L"}.` }),
    ] : []),
    ...missing.map((x) => el("div.wc-agent", el("span", { text: x.label }), el("span.wc-state.warn", { text: x.text }))),
    problem, el("div.dlg-foot", btn("Just a Terminal", close), agents.length ? go : null));
  draw();
  (go.disabled || !agents.length ? box.querySelector("button") : go).focus();
}
