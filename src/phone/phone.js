// The page Maeve serves to a phone (src/main/phone.js).
"use strict";
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const WORDS = { "needs-input": "Needs you", working: "Working", idle: "Ready" };
const RANK = { "needs-input": 0, idle: 1, working: 2 };

// the secret comes with the link, and is kept out of the address from then on
let secret = location.hash.slice(1);
if (secret) {
  localStorage.setItem("maeve", secret);
  history.replaceState(null, "", location.pathname);
} else secret = localStorage.getItem("maeve") || "";

let agents = [], open = null, seen = "", busy = false;

async function call(path, body) {
  const r = await fetch(path, { headers: { authorization: `Bearer ${secret}` }, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
  const out = await r.json();
  if (!r.ok) throw Object.assign(new Error(out.error || "That didn't work."), { status: r.status });
  return out;
}

function say(text, bad) {
  $("state").textContent = text;
  $("state").className = bad ? "bad" : "";
}

/** A question with its choices; done() after one was taken. */
function choices(a, into) {
  into.append(el("pre", "", a.question.text));
  if (a.question.multi || !a.question.options.length) return into.append(el("div", "sub", "This one has to be answered on the computer."));
  const problem = el("p", "note");
  problem.setAttribute("role", "alert");
  problem.hidden = true;
  a.question.options.forEach((label, i) => {
    const b = el("button", "go", `${i + 1}. ${label}`);
    b.disabled = a.question.own?.[i];
    b.onclick = async () => {
      busy = true;
      into.querySelectorAll("button.go").forEach((x) => (x.disabled = true));
      try {
        await call("/api/answer", { pane: a.pane, question: { text: a.question.text, options: a.question.options }, choice: i });
      } catch (e) {
        problem.textContent = e.message;
        problem.hidden = false;
        await new Promise((r) => setTimeout(r, 2500));
      }
      busy = false;
      seen = "";
      load();
    };
    into.append(b);
  });
  into.append(problem);
}

function drawList() {
  $("list").replaceChildren(...[...agents].sort((a, b) => RANK[a.state] - RANK[b.state] || a.workspace.localeCompare(b.workspace)).map((a) => {
    const card = el("div", `card${a.state === "needs-input" ? " asks" : ""}`);
    const top = el("button", "top");
    top.append(el("b", "", a.workspace), el("span", `pill ${a.state}`, WORDS[a.state] || a.state));
    top.onclick = () => show(a.pane);
    card.append(top, el("div", "sub", a.name));
    if (a.question?.text) choices(a, card);
    return card;
  }), ...(agents.length ? [] : [el("p", "empty", "No agents are running.")]));
}

let text = "", draft = "";
function drawOne() {
  const a = agents.find((x) => x.pane === open);
  const box = $("one");
  const back = el("button", "back", "‹ All agents");
  back.onclick = () => { open = null; seen = ""; draw(); scrollTo(0, 0); };
  if (!a) return box.replaceChildren(back, el("p", "empty", "That agent has gone."));
  const top = el("div", "top");
  top.append(el("b", "", a.workspace), el("span", `pill ${a.state}`, WORDS[a.state] || a.state));
  const pre = el("pre", "", text || " ");
  pre.tabIndex = 0;
  box.replaceChildren(back, top, el("div", "sub", a.name), pre);
  if (a.question?.text) choices(a, box);
  else if (a.state === "idle") {
    const area = el("textarea");
    area.placeholder = `What should ${a.name} do next?`;
    area.setAttribute("aria-label", area.placeholder);
    area.value = draft;
    area.oninput = () => (draft = area.value);
    const b = el("button", "go", "Send");
    const problem = el("p", "note");
    problem.setAttribute("role", "alert");
    b.onclick = async () => {
      if (!draft.trim()) return area.focus();
      b.disabled = true;
      try {
        await call("/api/prompt", { pane: a.pane, text: draft });
        draft = area.value = "";
        area.blur();
      } catch (e) {
        problem.textContent = e.message;
      }
      b.disabled = false;
      load();
    };
    box.append(area, b, problem);
  }
  pre.scrollTop = pre.scrollHeight;
}

function draw() {
  $("list").hidden = !!open;
  $("one").hidden = !open;
  const now = JSON.stringify([open, open ? [text, agents.find((a) => a.pane === open)] : agents]);
  if (now === seen || busy || document.activeElement?.tagName === "TEXTAREA") return; // not under someone typing
  seen = now;
  if (open) drawOne();
  else drawList();
}

function show(pane) {
  open = pane;
  text = draft = "";
  draw();
  scrollTo(0, 0);
  load();
}

let loading = false;
async function load() {
  if (loading || document.hidden) return;
  loading = true;
  try {
    agents = await call("/api/agents");
    if (open && agents.some((a) => a.pane === open)) text = (await call(`/api/screen?pane=${open}`)).text.trimEnd();
    const n = agents.filter((a) => a.state === "needs-input").length;
    say(n ? `${n} need${n === 1 ? "s" : ""} you` : "");
    document.title = n ? `(${n}) Maeve` : "Maeve";
    draw();
  } catch (e) {
    say(e.status === 401 ? e.message : e.status ? e.message : "Can't reach Maeve", true);
  }
  loading = false;
}

document.addEventListener("visibilitychange", load);
setInterval(load, 3000);
load();
