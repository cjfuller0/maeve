// The dialog that turns the phone page on and shows its link as a QR code.
import qrcode from "qrcode-generator";
import { el } from "./util.js";

const api = window.maeve;

function picture(text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const scale = 5, edge = 4;
  const c = el("canvas.ph-qr", { width: String((n + 2 * edge) * scale), height: String((n + 2 * edge) * scale), role: "img", "aria-label": "QR code with the link" });
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; // whatever the theme: cameras want dark on light
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#000";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) g.fillRect((x + edge) * scale, (y + edge) * scale, scale, scale);
  return c;
}

export async function phoneDialog(app) {
  if (document.querySelector(".ph")) return;
  const before = document.activeElement;
  const box = el("div.dlg.ph", { role: "dialog", "aria-modal": "true", "aria-label": "Use from Your Phone" });
  const close = () => { back.remove(); before?.focus?.(); };
  const back = el("div.dlg-back", { on: {
    pointerdown: (e) => e.target === back && close(),
    keydown: (e) => {
      e.stopPropagation();
      if (e.key === "Escape") return close();
      if (e.key !== "Tab") return;
      const all = [...box.querySelectorAll("button")];
      e.preventDefault();
      all[(all.indexOf(document.activeElement) + (e.shiftKey ? -1 : 1) + all.length) % all.length].focus();
    },
  } }, box);
  const btn = (text, fn, main) => el(`button.set-btn${main ? ".dlg-ok" : ""}`, { text, on: { click: fn } });
  const turn = async (mode) => {
    await app.changeSettings({ phone: mode });
    draw(await api.phone());
  };
  const draw = ({ mode, url, error }) => {
    const text = (t) => el("div.dlg-text", { text: t });
    box.replaceChildren(el("b", { text: "Use from Your Phone" }), ...(mode === "off" ? [
      text("A web page with your agents: see what they show, answer their questions and tell them what to do next. It works while Maeve is open."),
      text("Tailscale: from anywhere, encrypted. Both the phone and this computer need it.\nLocal network: only here, and not encrypted. Someone else on the network could read along and take over the link, so only where you trust everyone."),
    ] : error ? [text(error)] : [
      text("Point the phone's camera at this. Whoever has the link can tell your agents what to do: don't share it."), picture(url),
      ...(mode === "network" ? [text("On the local network, without encryption.")] : []),
    ]), el("div.dlg-foot", ...(mode === "off" ? [btn("Cancel", close), btn("Local Network", () => turn("network")), btn("Tailscale", () => turn("tailscale"), true)] : [
      btn("Turn Off", () => turn("off")),
      ...(url ? [btn("New Link", async () => draw(await api.phone("renew"))), btn("Copy Link", () => navigator.clipboard.writeText(url))] : []), btn("Done", close, true),
    ])));
    box.querySelector(".dlg-ok").focus();
  };
  document.body.append(back);
  draw(await api.phone());
}
