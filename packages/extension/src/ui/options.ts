const $ = (id: string) => document.getElementById(id)!;
const BASES = ["https://duomcp.com", "http://localhost:8787"];

async function show() {
  const r: any = await chrome.runtime.sendMessage({ op: "status" });
  if (!r || !r.ok) return;
  const sel = $("base") as HTMLSelectElement;
  if (!sel.options.length) for (const b of BASES) sel.add(new Option(b === BASES[0] ? b : b + " (development)", b));
  if (document.activeElement !== sel) sel.value = r.base;
  $("acct").textContent = r.paired ? "Linked to " + (r.email || "your account") + " (" + r.conn.state + ")" : "Not linked: open the popup and click Connect";
  const sv = $("serves");
  if (!sv.childElementCount || sv.dataset.v !== JSON.stringify(r.serves)) {
    sv.innerHTML = ""; sv.dataset.v = JSON.stringify(r.serves);
    const all = !r.serves.length;
    for (const p of r.packs) {
      const l = document.createElement("label"); l.className = "row";
      const c = document.createElement("input"); c.type = "checkbox"; c.value = p.id; c.checked = all || r.serves.includes(p.id);
      c.onchange = async () => {
        const on = [...sv.querySelectorAll("input")].filter((x) => (x as HTMLInputElement).checked).map((x) => (x as HTMLInputElement).value);
        await chrome.runtime.sendMessage({ op: "setServes", serves: on.length === r.packs.length ? null : on });
        show();
      };
      const t = document.createElement("span"); t.textContent = p.name;
      l.append(t, c); sv.append(l);
    }
  }
  const box = $("sites"); box.innerHTML = "";
  for (const p of r.packs) {
    const d = document.createElement("div"); d.className = "row";
    const t = document.createElement("span");
    t.textContent = p.name + ": " + p.navs + "/" + p.navCap + " page loads, " + p.runs + "/" + p.runCap + " runs today" + (p.stopUntil ? ". STOPPED until " + new Date(p.stopUntil).toLocaleString() + " (" + p.stopReason + ")" : "");
    d.append(t);
    if (p.stopUntil) {
      const b = document.createElement("button"); b.textContent = "Lift stop";
      b.onclick = async () => { if (confirm("Lift the stop for " + p.name + "? The site restricted this browser; loading it again soon can make that worse.")) { await chrome.runtime.sendMessage({ op: "lift", pack: p.id }); show(); } };
      d.append(b);
    }
    box.append(d);
  }
}
($("base") as HTMLSelectElement).addEventListener("change", async (e) => {
  const v = (e.target as HTMLSelectElement).value;
  const r: any = await chrome.runtime.sendMessage({ op: "setBase", base: v });
  if (!r.ok) alert(r.error);
  show();
});
$("reconnect").addEventListener("click", async () => { await chrome.runtime.sendMessage({ op: "reconnect" }); show(); });
$("forget").addEventListener("click", async () => { if (confirm("Disconnect this browser from your Duo MCP account?")) { await chrome.runtime.sendMessage({ op: "forget" }); show(); } });
show(); setInterval(show, 3000);

export {};
