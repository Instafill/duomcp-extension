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
  const rec: any = await chrome.runtime.sendMessage({ op: "recStatus" });
  const rb = $("rec"); rb.innerHTML = "";
  if (rec && rec.recording) {
    const t = document.createElement("span"); t.className = "stop"; t.textContent = "● Recording " + rec.site + ": " + rec.events + " events";
    const stop = document.createElement("button"); stop.className = "primary"; stop.textContent = "Stop and send";
    stop.addEventListener("click", async () => { const x: any = await chrome.runtime.sendMessage({ op: "recStop" }); rb.textContent = x.ok ? x.text : x.error; });
    const drop = document.createElement("button"); drop.textContent = "Discard";
    drop.addEventListener("click", async () => { await chrome.runtime.sendMessage({ op: "recStop", keep: false }); show(); });
    rb.append(t, stop, drop);
  }
  const box = $("sites"); box.innerHTML = "";
  for (const p of r.packs) {
    const d = document.createElement("div"); d.className = "site";
    const b = document.createElement("b"); b.textContent = p.name + (p.on ? "" : " (off)");
    const m = document.createElement("div"); m.className = "mute";
    m.textContent = "Today: " + p.navs + " of " + p.navCap + " page loads, " + p.runs + " of " + p.runCap + " runs. Next page load " + (p.next.ok ? "now" : "in " + Math.ceil(p.next.waitMs / 1000) + " s");
    d.append(b, m);
    if (r.paired && !rec.recording) {
      const b2 = document.createElement("button"); b2.textContent = "Record a task"; b2.title = "Show Duo MCP a task once on " + p.name + ": it notes what you click and type (values become placeholders) to make a tool from it";
      b2.addEventListener("click", async () => { const x: any = await chrome.runtime.sendMessage({ op: "recStart", site: p.id }); if (!x.ok) alert(x.error); show(); });
      d.append(b2);
    }
    if (p.stopUntil) { const s = document.createElement("div"); s.className = "stop"; s.textContent = "Stopped until " + hhmm(p.stopUntil) + ": " + p.stopReason; d.append(s); }
    box.append(d);
  }
}
$("connect").addEventListener("click", async () => { const r: any = await chrome.runtime.sendMessage({ op: "status" }); chrome.tabs.create({ url: (r && r.base ? r.base : "https://duomcp.com") + "/connect" }); });
$("opts").addEventListener("click", (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
show(); setInterval(show, 2000);

export {};
