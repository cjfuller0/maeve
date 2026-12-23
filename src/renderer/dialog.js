// A small dialog that asks for one thing. One at a time; later ones wait.
import { el } from "./util.js";

let last = Promise.resolve();

/** {title, text, ok, secret, input, suggest, check: {text, on}} -> what was typed (true without an input), or null. */
export function ask(opts) {
  const mine = last.then(() => show(opts));
  last = mine.catch(() => {});
  return mine;
}

function show({ title, text, ok = "OK", secret = false, input = false, placeholder = "", value = "", empty = false, suggest = [], also = null, check = null }) {
  return new Promise((resolve) => {
    let before = document.activeElement;
    // a terminal that takes the focus late (its tab was just shown, say) gets it afterwards:
    // what is typed is for the dialog
    const keep = (e) => {
      if (back.contains(e.target)) return void (at = e.target);
      before = e.target;
      at.focus();
    };
    const done = (v) => {
      document.removeEventListener("focusin", keep);
      back.remove();
      before?.focus?.();
      resolve(v);
    };
    const field = input || secret ? el("input.dlg-input", {
      type: secret ? "password" : "text", value, spellcheck: "false", autocomplete: "off", placeholder, "aria-label": title,
      ...(suggest.length ? { list: "dlg-suggest" } : {}),
    }) : null;
    const tick = check ? el("input", { type: "checkbox" }) : null;
    const accept = () => {
      if (field && !secret && !empty && !field.value.trim()) return field.focus();
      if (tick?.checked) check.on(); // only with a yes: Cancel changes nothing
      done(field ? field.value : true);
    };
    const yes = el("button.set-btn.dlg-ok", { text: ok, on: { click: accept } });
    const box = el("div.dlg", { role: "dialog", "aria-modal": "true", "aria-label": title },
      el("b", { text: title }), text ? el("div.dlg-text", { text }) : null, field,
      suggest.length ? el("datalist", { id: "dlg-suggest" }, suggest.map((s) => el("option", { value: s }))) : null,
      tick ? el("label.dlg-check", tick, check.text) : null,
      el("div.dlg-foot", el("button.set-btn", { text: "Cancel", on: { click: () => done(null) } }),
        // a second way to accept: {value, also: true}
        also ? el("button.set-btn", { text: also, on: { click: () => (field && !field.value.trim() ? field.focus() : done({ value: field?.value, also: true })) } }) : null, yes));
    const back = el("div.dlg-back", {
      on: {
        keydown: (e) => {
          e.stopPropagation();
          if (e.key === "Escape") done(null);
          else if (e.key === "Enter" && (e.target === field || e.target === tick) && !e.isComposing) {
            e.preventDefault(); // or it presses the button that has the focus next
            accept();
          }
          else if (e.key === "Tab") {
            const all = [...box.querySelectorAll("input, button")];
            const i = all.indexOf(document.activeElement) + (e.shiftKey ? -1 : 1);
            e.preventDefault();
            all[(i + all.length) % all.length].focus();
          }
        },
      },
    }, box);
    let at = field || yes; // what has the focus in it
    document.body.append(back);
    document.addEventListener("focusin", keep);
    (field || yes).focus();
  });
}
