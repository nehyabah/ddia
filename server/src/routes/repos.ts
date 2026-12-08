import fs from "node:fs";
import path from "node:path";
import { Router } from "express";
import { ROOT, db } from "../db.js";
import { HttpError } from "../http.js";
import { BADGES, addXP, localDay } from "../progress.js";
import { registerReference } from "./ai.js";

/* ============================================================
   Phase 4: repository challenges.
   A small realistic codebase (code + docs + config + schema) and an
   issue. Work against the visible tests; submitting reveals the hidden
   acceptance tests (edge cases, regressions, compatibility, authz).
   Correctness comes from tests; the written change summary is reviewed
   against a weighted rubric (reasoning, maintainability, testing,
   edge cases, communication, efficiency). The reference solution is
   only shown once you pass, or after three submissions.
   ============================================================ */

type PFile = { path: string; code: string };
type Test = { name: string; call: string; expected: unknown };
export type Repo = {
  id: string; category: string; title: string; level: string; timebox: number; issue: string;
  docs: { path: string; body: string }[]; files: PFile[]; visibleTests: Test[]; hiddenTests: Test[];
  solutionFiles: PFile[]; acceptance: string[]; rubricNotes: string; skills: string[];
};
export const repos: Repo[] = [];
export function loadRepos() {
  repos.length = 0;
  for (const f of ["repos.json", "llm.json"]) {
    try { repos.push(...(JSON.parse(fs.readFileSync(path.join(ROOT, "server", "content", "repos", f), "utf8")) as Repo[])); } catch { /* optional pack */ }
  }
  console.log(`[repos] ${repos.length} repository challenges`);
}

db.exec(`CREATE TABLE IF NOT EXISTS repo_progress (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, repo_id TEXT NOT NULL,
  runs INTEGER NOT NULL DEFAULT 0, submits INTEGER NOT NULL DEFAULT 0, best_visible INTEGER NOT NULL DEFAULT 0, best_hidden INTEGER NOT NULL DEFAULT 0,
  solved INTEGER NOT NULL DEFAULT 0, solved_submits INTEGER, work TEXT NOT NULL DEFAULT '', writeup TEXT NOT NULL DEFAULT '',
  started_at INTEGER, solved_at INTEGER, solved_day TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, repo_id))`);

const CAT_SKILLS: Record<string, string[]> = {
  feature: ["practical.feature"], refactor: ["practical.refactor", "lang.oop"], migration: ["practical.compat", "data.modelling"], auth: ["practical.feature", "design.api"],
  integration: ["practical.integration", "practical.idempotency"], performance: ["data.query", "os.memory"], compat: ["practical.compat", "design.api"], ambiguous: ["practical.feature", "comm.explain"], llm: ["ai.llm_apps", "practical.integration"],
};
export const repoSkills = (r: Repo) => [...new Set([...(CAT_SKILLS[r.category] ?? ["practical.feature"]), ...(r.skills ?? [])])];
export const CATEGORY_LABEL: Record<string, string> = {
  feature: "Feature", refactor: "Refactor", migration: "Migration", auth: "Auth", integration: "Integration", performance: "Performance", compat: "Backwards compatibility", ambiguous: "Ambiguous requirements", llm: "AI features",
};

/* The change summary is reviewed against the weighted rubric; correctness itself comes from the tests. */
registerReference("repo", (id) => {
  const r = repos.find((x) => x.id === id);
  if (!r) throw new HttpError(404, "No such challenge");
  return {
    question: `Repository challenge (${CATEGORY_LABEL[r.category] ?? r.category}): ${r.title}.\nIssue: ${r.issue}\nThe candidate changed the code (tests already verified separately) and wrote a change summary: what they changed and why, assumptions, edge cases handled, how they verified it, and trade-offs.\nScore the SUMMARY with this weighting: technical reasoning 30%, maintainability 20%, testing & verification 20%, edge cases & reliability 15%, communication 10%, efficiency 5%. Do not award points for claims not supported by the described change. Be strict: a vague summary scores low even if the code passed.`,
    reference: `Acceptance criteria:\n${r.acceptance.map((a) => `- ${a}`).join("\n")}\nWhat a strong change looks like: ${r.rubricNotes}`,
  };
});

const nb = (b: string[]) => b.map((id) => ({ id, label: BADGES[id] ?? id }));
type Row = { runs: number; submits: number; best_visible: number; best_hidden: number; solved: number; solved_submits: number | null; work: string; writeup: string; started_at: number | null };
const row = (u: number, id: string) => db.prepare("SELECT * FROM repo_progress WHERE user_id = ? AND repo_id = ?").get(u, id) as Row | undefined;
const touch = (u: number, id: string) => db.prepare("INSERT OR IGNORE INTO repo_progress (user_id, repo_id, started_at, updated_at) VALUES (?, ?, ?, ?)").run(u, id, Date.now(), Date.now());
const find = (id: string) => { const r = repos.find((x) => x.id === id); if (!r) throw new HttpError(404, "No such challenge"); return r; };

export const repoRoutes = Router();
repoRoutes.get("/repos", (req, res) => {
  const rows = new Map((db.prepare("SELECT repo_id, solved, submits, best_hidden FROM repo_progress WHERE user_id = ?").all(req.userId) as { repo_id: string; solved: number; submits: number; best_hidden: number }[]).map((r) => [r.repo_id, r]));
  res.json(repos.map((r) => { const p = rows.get(r.id); return { id: r.id, category: r.category, categoryLabel: CATEGORY_LABEL[r.category] ?? r.category, title: r.title, level: r.level, timebox: r.timebox, files: r.files.length, solved: !!p?.solved, submits: p?.submits ?? 0, hidden: r.hiddenTests.length, bestHidden: p?.best_hidden ?? 0 }; }));
});
repoRoutes.get("/repos/:id", (req, res) => {
  const u = req.userId!; const r = find(String(req.params.id));
  touch(u, r.id);
  const p = row(u, r.id)!;
  let work: PFile[] | null = null; try { work = p.work ? JSON.parse(p.work) : null; } catch { /* ignore */ }
  const reveal = p.solved || p.submits >= 3;
  res.json({
    id: r.id, category: r.category, categoryLabel: CATEGORY_LABEL[r.category] ?? r.category, title: r.title, level: r.level, timebox: r.timebox, issue: r.issue,
    docs: r.docs, files: work ?? r.files, original: r.files, visibleTests: r.visibleTests, hiddenCount: r.hiddenTests.length,
    runs: p.runs, submits: p.submits, solved: !!p.solved, writeup: p.writeup, startedAt: p.started_at,
    hiddenTests: p.submits > 0 ? r.hiddenTests : null,
    reveal: reveal ? { solutionFiles: r.solutionFiles, acceptance: r.acceptance, rubricNotes: r.rubricNotes } : null,
  });
});
repoRoutes.put("/repos/:id/work", (req, res) => {
  const r = find(String(req.params.id)); touch(req.userId!, r.id);
  const sets: string[] = [], vals: (string | number)[] = [];
  if (req.body?.work !== undefined) { sets.push("work = ?"); vals.push(JSON.stringify(req.body.work).slice(0, 200000)); }
  if (typeof req.body?.writeup === "string") { sets.push("writeup = ?"); vals.push(req.body.writeup.slice(0, 8000)); }
  if (sets.length) db.prepare(`UPDATE repo_progress SET ${sets.join(", ")}, updated_at = ? WHERE user_id = ? AND repo_id = ?`).run(...vals, Date.now(), req.userId, r.id);
  res.json({ ok: true });
});
/** A practice run against the visible tests. */
repoRoutes.post("/repos/:id/run", (req, res) => {
  const r = find(String(req.params.id)); touch(req.userId!, r.id);
  const passed = Math.max(0, Math.min(r.visibleTests.length, Number(req.body?.passed) | 0));
  db.prepare("UPDATE repo_progress SET runs = runs + 1, best_visible = MAX(best_visible, ?), work = ?, updated_at = ? WHERE user_id = ? AND repo_id = ?")
    .run(passed, JSON.stringify(req.body?.work ?? null).slice(0, 200000), Date.now(), req.userId, r.id);
  res.json({ ok: true });
});
/** Submitting hands over the hidden acceptance tests; the client runs everything and reports back via /result. */
repoRoutes.post("/repos/:id/submit", (req, res) => {
  const r = find(String(req.params.id)); touch(req.userId!, r.id);
  res.json({ hiddenTests: r.hiddenTests });
});
repoRoutes.post("/repos/:id/result", (req, res) => {
  const u = req.userId!; const r = find(String(req.params.id)); touch(u, r.id);
  const p = row(u, r.id)!;
  const vis = Math.max(0, Math.min(r.visibleTests.length, Number(req.body?.visiblePassed) | 0));
  const hid = Math.max(0, Math.min(r.hiddenTests.length, Number(req.body?.hiddenPassed) | 0));
  const all = vis === r.visibleTests.length && hid === r.hiddenTests.length;
  const submits = p.submits + 1;
  db.prepare(`UPDATE repo_progress SET submits = ?, best_visible = MAX(best_visible, ?), best_hidden = MAX(best_hidden, ?), work = ?, updated_at = ?,
      solved = MAX(solved, ?), solved_submits = COALESCE(solved_submits, ?), solved_at = COALESCE(solved_at, ?), solved_day = COALESCE(solved_day, ?) WHERE user_id = ? AND repo_id = ?`)
    .run(submits, vis, hid, JSON.stringify(req.body?.work ?? null).slice(0, 200000), Date.now(), all ? 1 : 0, all ? submits : null, all ? Date.now() : null, all ? localDay() : null, u, r.id);
  let xp = 0, badges: string[] = [];
  if (all && !p.solved) { xp = Math.round((r.level === "hard" ? 80 : 55) * (submits === 1 ? 1 : 0.6)); badges = addXP(u, xp, `repo:${r.id}`); }
  const minutes = p.started_at ? Math.round((Date.now() - p.started_at) / 60000) : null;
  res.json({ solved: all || !!p.solved, submits, visiblePassed: vis, hiddenPassed: hid, minutes, withinTimebox: minutes != null ? minutes <= r.timebox : null, xp, newBadges: nb(badges),
    reveal: all || submits >= 3 ? { solutionFiles: r.solutionFiles, acceptance: r.acceptance, rubricNotes: r.rubricNotes } : null });
});
