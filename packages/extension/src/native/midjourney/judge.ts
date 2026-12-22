// Which Midjourney job did a click make, and does Midjourney's list agree? Pure functions (tested offline).
import type { MjListed } from "./page";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const leaves = (o: any, key = "", out: [string, any][] = []): [string, any][] => {
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) leaves(v, k, out);
  else out.push([key, o]);
  return out;
};
export const norm = (s: string) => String(s || "").toLowerCase().replace(/[\u2013\u2014]/g, "--").replace(/https?:\/\/\S+/g, " ").replace(/\s+/g, " ").trim();
export interface Job { kind: string; prompt?: string; image_url?: string; source_job?: string; source_index?: number }
export function judgeAnswers(job: Job, answers: any[]): { mj?: string; error?: string } {
  const unknown = (why: string) => ({ error: `unknown-id: sent, Midjourney id unknown (${why}). Check mj_recent before sending it again.` });
  if (!answers || !answers.length) return unknown("no answer from /api/submit-jobs");
  const ids = answers.flatMap((a) => ((a.res && a.res.success) || []).map((x: any) => x && x.job_id));
  const failures = answers.flatMap((a) => (a.res && a.res.failure) || []);
  if (!ids.length) {
    if (failures.length) return { error: "not sent: " + failures.map((f: any) => (f && (f.message || f.error || f.reason)) || JSON.stringify(f)).join("; ").slice(0, 300) };
    return unknown("the answer had no job id and no failure, status " + answers[0].status);
  }
  if (answers.length !== 1 || ids.length !== 1 || !UUID.test(String(ids[0]))) return unknown(`${answers.length} answer(s), ${ids.length} job id(s)`);
  let body: any = null;
  try { body = JSON.parse(answers[0].req); } catch { /* not JSON */ }
  const L = body ? leaves(body) : [];
  if (job.kind === "upscale" || job.kind === "vary") {
    const hasSource = L.some(([, v]) => v === job.source_job) || String(answers[0].req).includes(String(job.source_job));
    const idx = L.filter(([k, v]) => /grid|index/i.test(k) && typeof v === "number");
    if (!hasSource || idx.some(([, v]) => v !== (job.source_index || 0))) return unknown("the request does not name this job's source job and version");
  } else {
    const want = norm(job.prompt || "").slice(0, 80);
    if (!want || !L.some(([, v]) => typeof v === "string" && norm(v).includes(want))) return unknown("the request does not carry this prompt");
  }
  return { mj: ids[0] };
}


export function crossCheck(job: Job, l: MjListed): string | null {
  if (job.kind === "upscale" || job.kind === "vary") {
    const up = /upscal/i.test(l.type || "");
    const ok = l.parent_id === job.source_job && l.parent_grid === (job.source_index || 0) && (job.kind === "upscale" ? up : !up);
    return ok ? null : `listed with parent ${String(l.parent_id).slice(0, 8)} version ${l.parent_grid} type ${l.type}`;
  }
  return norm(l.cmd).includes(norm(job.prompt || "").slice(0, 60)) ? null : "its command in Midjourney's list is not this prompt";
}

