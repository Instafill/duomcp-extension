// On every page of a pack's domains (world ISOLATED): if the site shows a "restricted / unusual activity" page or a
// captcha, tell the service worker, which stops that site's page loads until local midnight. Reads; touches nothing.
(async () => {
  const r: any = await chrome.runtime.sendMessage({ op: "watch" }).catch(() => null);
  if (!r || !r.ok) return;
  let re: RegExp | null = null;
  try { re = r.restricted ? new RegExp(r.restricted, "i") : null; } catch { re = null; }
  const look = () => {
    const t = (document.title + " " + ((document.body && document.body.innerText) || "").slice(0, 1500)).replace(/\s+/g, " ");
    const hit = (re && re.test(t)) || !!document.querySelector('iframe[src*="captcha" i], iframe[src*="datadome" i], [id*="captcha" i]');
    if (hit) chrome.runtime.sendMessage({ op: "tripped", reason: (re && (t.match(re) || [])[0]) || "captcha" });
    return hit;
  };
  const go = () => { if (!look()) setTimeout(look, 4000); };
  if (document.readyState === "complete") go(); else window.addEventListener("load", go);
})();

export {};
