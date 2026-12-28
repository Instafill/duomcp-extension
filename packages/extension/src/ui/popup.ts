const $ = (id: string) => document.getElementById(id)!;
const hhmm = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

async function show() {
  const r: any = await chrome.runtime.sendMessage({ op: "status" });
  if (!r || !r.ok) return;
  const st = r.conn.state;
  const label = !r.paired ? "Not connected to your account" : st === "connected" ? (r.conn.push ? "Connected, wakes up on new tasks" : "Connected, checking every 3 s") : st === "connecting" ? "Connecting…" : "Offline, retrying" + (r.conn.lastError ? " (" + r.conn.lastError + ")" : "");
  $("conn").innerHTML = "";
  const dot = document.createElement("span"); dot.className = "dot " + (st === "connected" ? "ok" : r.paired ? "bad" : "");
  $("conn").append(dot, label);
  ($("connect") as HTMLButtonElement).hidden = r.paired;
  $("who").textContent = r.paired ? (r.email || "") + " · " + r.base.replace(/^https?:\/\//, "") : "Click Connect, sign in, and this browser is linked.";
  $("ver").textContent = "v" + r.version;
  const rec: any = (await chrome.runtime.sendMessage({ op: "recStatus" })) || {};
  showRecorder(r, rec);
  const box = $("sites"); box.innerHTML = "";
  for (const p of r.packs) {
    const d = document.createElement("div"); d.className = "site";
    const b = document.createElement("b"); b.textContent = p.name + (p.on ? "" : " (off)");
    const m = document.createElement("div"); m.className = "mute";
    m.textContent = "Today: " + p.navs + " of " + p.navCap + " page loads, " + p.runs + " of " + p.runCap + " runs. Next page load " + (p.next.ok ? "now" : "in " + Math.ceil(p.next.waitMs / 1000) + " s");
    d.append(b, m);
    if (p.stopUntil) { const s = document.createElement("div"); s.className = "stop"; s.textContent = "Stopped until " + hhmm(p.stopUntil) + ": " + p.stopReason; d.append(s); }
    box.append(d);
  }
}
// ---- the recorder: built once in the page (typing in the note must survive the 2 s refresh), shown or hidden here ----
let sitesFilled = false;
function showRecorder(r: any, rec: any) {
  ($("recbox") as HTMLElement).hidden = !r.paired;
  if (!sitesFilled && r.packs && r.packs.length) {
    const sel = $("rec-site") as HTMLSelectElement;
    for (const p of r.packs) { const o = document.createElement("option"); o.value = p.id; o.textContent = p.name; sel.append(o); }
    sitesFilled = true;
  }
  ($("rec-idle") as HTMLElement).hidden = !!rec.recording;
  ($("rec-on") as HTMLElement).hidden = !rec.recording;
  if (rec.recording) {
    const name = (r.packs || []).find((p: any) => p.id === rec.site)?.name || rec.site;
    $("rec-what").textContent = name + " · " + (rec.minutes || 0) + " min";
    $("rec-count").textContent = rec.events + " events recorded" + (rec.trace ? ", " + rec.sent + " sent · " + rec.trace : " (sent when you stop)");
  }
}
const recMsg = (t: string) => { $("rec-msg").textContent = t; };
$("rec-start").addEventListener("click", async () => {
  recMsg("Starting…");
  const x: any = await chrome.runtime.sendMessage({ op: "recStart", site: ($("rec-site") as HTMLSelectElement).value, note: ($("rec-note") as HTMLInputElement).value });
  recMsg(x && x.ok ? x.text : (x && x.error) || "Could not start");
  show();
});
$("rec-stop").addEventListener("click", async () => {
  recMsg("Sending…");
  const x: any = await chrome.runtime.sendMessage({ op: "recStop" });
  recMsg(x && x.ok ? x.text : (x && x.error) || "Could not stop");
  ($("rec-note") as HTMLInputElement).value = "";
  show();
});
$("rec-drop").addEventListener("click", async () => {
  const x: any = await chrome.runtime.sendMessage({ op: "recStop", keep: false });
  recMsg(x && x.ok ? "Recording discarded." : (x && x.error) || "Could not discard");
  show();
});
$("connect").addEventListener("click", async () => { const r: any = await chrome.runtime.sendMessage({ op: "status" }); chrome.tabs.create({ url: (r && r.base ? r.base : "https://duomcp.com") + "/connect" }); });
$("opts").addEventListener("click", (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
show(); setInterval(show, 2000);

export {};
