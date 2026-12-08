import fs from "node:fs";
import path from "node:path";
import { Router } from "express";
import { ROOT, db } from "../db.js";
import { HttpError } from "../http.js";
import { BADGES, addXP, localDay } from "../progress.js";
import { registerReference } from "./ai.js";

/* ============================================================
   Phase 3: the debugging ladder and pull-request reviews.

   Ladder: investigate evidence → write a hypothesis (required before
   running anything) → fix the code until the tests pass → explain the
   root cause. The defect is never shown up front; hints are optional,
   progressive and recorded; the answer appears only after solving or
   after five honest runs.

   PR review: comment on lines with a severity and category. Scored
   deterministically against the planted issues (found, missed, severity
   judgement, false alarms on decoys), never by vibes.
   ============================================================ */

type PFile = { path: string; code: string };
export type Ladder = {
  id: string; level: number; title: string; difficulty: string; ticket: string;
  evidence: { kind: string; title: string; body: string }[]; files: PFile[]; tests: { name: string; call: string; expected: unknown }[];
  fixedFiles: PFile[]; rootCause: string; keyPoints: string[]; hints: string[]; skills: string[];
};
type DiffLine = { n: number; type: "ctx" | "add" | "del"; text: string };
type Issue = { id: string; file: string; from: number; to: number; severity: Sev; category: string; title: string; why: string; consequence: string; fix: string };
type Sev = "critical" | "major" | "minor" | "nit";
export type PR = {
  id: string; title: string; level: string; author: "human" | "ai-agent"; description: string; context?: string;
  files: { path: string; language: string; lines: DiffLine[] }[]; issues: Issue[]; fine: { file: string; from: number; to: number; note: string }[]; verdict: "request-changes" | "approve-with-nits";
};

const C = path.join(ROOT, "server", "content");
const load = <T,>(f: string, d: T): T => { try { return JSON.parse(fs.readFileSync(path.join(C, f), "utf8")) as T; } catch { return d; } };
export const ladder: Ladder[] = [];
export const prs: PR[] = [];
export function loadDebugging() {
  ladder.splice(0, ladder.length, ...load<Ladder[]>("debug/ladder.json", []).sort((a, b) => a.level - b.level || a.id.localeCompare(b.id)));
  prs.splice(0, prs.length, ...load<PR[]>("review/prs.json", []));
  console.log(`[debugging] ladder ${ladder.length}, PR reviews ${prs.length}`);
}

db.exec(`
CREATE TABLE IF NOT EXISTS ladder_progress (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, item_id TEXT NOT NULL,
  runs INTEGER NOT NULL DEFAULT 0, hints INTEGER NOT NULL DEFAULT 0, best_passed INTEGER NOT NULL DEFAULT 0,
  hypothesis TEXT NOT NULL DEFAULT '', root_cause TEXT NOT NULL DEFAULT '', work TEXT NOT NULL DEFAULT '',
  solved INTEGER NOT NULL DEFAULT 0, solved_runs INTEGER, solved_day TEXT, started_at INTEGER, solved_at INTEGER, updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, item_id)
);
CREATE TABLE IF NOT EXISTS review_progress (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, pr_id TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, best_score REAL NOT NULL DEFAULT 0, passed INTEGER NOT NULL DEFAULT 0, first_score REAL,
  last_result TEXT, solved_day TEXT, updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, pr_id)
);
`);

const nb = (b: string[]) => b.map((id) => ({ id, label: BADGES[id] ?? id }));
const XP: Record<string, number> = { easy: 20, medium: 35, hard: 55 };

/* ---------------- skills ---------------- */
const LEVEL_SKILLS: Record<number, string[]> = {
  1: ["debug.single"], 2: ["debug.single", "test.design"], 3: ["debug.multifile"], 4: ["debug.async", "conc.async"], 5: ["debug.multifile", "data.query"],
  6: ["os.memory", "debug.multifile"], 7: ["debug.concurrency"], 8: ["dist.faults", "debug.incident"], 9: ["debug.multifile", "practical.feature"], 10: ["debug.incident", "ops.observability"],
};
export const ladderSkills = (l: Ladder) => [...new Set([...(LEVEL_SKILLS[l.level] ?? []), ...(l.skills ?? [])])];
const CAT_SKILLS: Record<string, string[]> = {
  security: ["review.pr"], race: ["debug.concurrency"], tests: ["test.design"], "ai-assumption": ["ai.verification"], database: ["data.query"],
  performance: ["os.memory"], "api-compat": ["design.api", "practical.compat"], "error-handling": ["lang.errors"], abstraction: ["practical.refactor"],
};
export const prSkills = (p: PR) => [...new Set(["review.pr", ...p.issues.flatMap((i) => CAT_SKILLS[i.category] ?? []), ...(p.author === "ai-agent" ? ["ai.verification"] : [])])];

registerReference("ladder", (id) => {
  const l = ladder.find((x) => x.id === id);
  if (!l) throw new HttpError(404, "No such exercise");
  return {
    question: `Debugging exercise (level ${l.level}): ${l.title}.\nTicket: ${l.ticket}\nThe candidate fixed the code; now they explain the ROOT CAUSE, how the evidence pointed to it, and how they verified the fix. Judge accuracy of the cause, use of evidence, and verification. A fix that works but a wrong explanation scores low.`,
    reference: `Actual root cause: ${l.rootCause}\nA strong explanation covers:\n${l.keyPoints.map((k) => `- ${k}`).join("\n")}`,
  };
});

/* ---------------- ladder ---------------- */
type LRow = { item_id: string; runs: number; hints: number; best_passed: number; hypothesis: string; root_cause: string; work: string; solved: number; solved_runs: number | null };
const lrow = (u: number, id: string) => db.prepare("SELECT * FROM ladder_progress WHERE user_id = ? AND item_id = ?").get(u, id) as LRow | undefined;
function touch(u: number, id: string) {
  db.prepare("INSERT OR IGNORE INTO ladder_progress (user_id, item_id, started_at, updated_at) VALUES (?, ?, ?, ?)").run(u, id, Date.now(), Date.now());
}
/** Levels open progressively: level 1-2 always, then one above your highest solved level. */
function openLevel(u: number) {
  const solved = db.prepare("SELECT item_id FROM ladder_progress WHERE user_id = ? AND solved = 1").all(u) as { item_id: string }[];
  const max = Math.max(0, ...solved.map((s) => ladder.find((l) => l.id === s.item_id)?.level ?? 0));
  return Math.max(2, max + 1);
}
const revealOf = (l: Ladder) => ({ fixedFiles: l.fixedFiles, rootCause: l.rootCause, keyPoints: l.keyPoints });

export const debugging = Router();
debugging.get("/debug", (req, res) => {
  const u = req.userId!;
  const rows = new Map((db.prepare("SELECT item_id, solved, runs, hints FROM ladder_progress WHERE user_id = ?").all(u) as { item_id: string; solved: number; runs: number; hints: number }[]).map((r) => [r.item_id, r]));
  const open = openLevel(u);
  res.json({
    openLevel: open,
    items: ladder.map((l) => { const r = rows.get(l.id); return { id: l.id, level: l.level, title: l.title, difficulty: l.difficulty, locked: l.level > open, solved: !!r?.solved, runs: r?.runs ?? 0, hints: r?.hints ?? 0 }; }),
  });
});
debugging.get("/debug/:id", (req, res) => {
  const u = req.userId!;
  const l = ladder.find((x) => x.id === req.params.id);
  if (!l) throw new HttpError(404, "No such exercise");
  if (l.level > openLevel(u)) throw new HttpError(403, `Locked: solve a level ${l.level - 1} exercise first`);
  touch(u, l.id);
  const r = lrow(u, l.id)!;
  let work: PFile[] | null = null; try { work = r.work ? JSON.parse(r.work) : null; } catch { /* ignore */ }
  res.json({
    id: l.id, level: l.level, title: l.title, difficulty: l.difficulty, ticket: l.ticket, evidence: l.evidence, tests: l.tests,
    files: work ?? l.files, original: l.files, hypothesis: r.hypothesis, rootCause: r.root_cause, runs: r.runs, hintsUsed: r.hints, hints: l.hints.slice(0, r.hints), hintsTotal: l.hints.length,
    solved: !!r.solved, reveal: r.solved || r.runs >= 5 ? revealOf(l) : null,
  });
});
debugging.put("/debug/:id/work", (req, res) => {
  const l = ladder.find((x) => x.id === req.params.id); if (!l) throw new HttpError(404, "No such exercise");
  touch(req.userId!, l.id);
  db.prepare("UPDATE ladder_progress SET work = ?, updated_at = ? WHERE user_id = ? AND item_id = ?").run(JSON.stringify(req.body?.work ?? null).slice(0, 120000), Date.now(), req.userId, l.id);
  res.json({ ok: true });
});
debugging.put("/debug/:id/notes", (req, res) => {
  const l = ladder.find((x) => x.id === req.params.id); if (!l) throw new HttpError(404, "No such exercise");
  touch(req.userId!, l.id);
  const h = typeof req.body?.hypothesis === "string" ? req.body.hypothesis.slice(0, 4000) : null;
  const rc = typeof req.body?.rootCause === "string" ? req.body.rootCause.slice(0, 6000) : null;
  if (h != null) db.prepare("UPDATE ladder_progress SET hypothesis = ?, updated_at = ? WHERE user_id = ? AND item_id = ?").run(h, Date.now(), req.userId, l.id);
  if (rc != null) db.prepare("UPDATE ladder_progress SET root_cause = ?, updated_at = ? WHERE user_id = ? AND item_id = ?").run(rc, Date.now(), req.userId, l.id);
  res.json({ ok: true });
});
debugging.post("/debug/:id/hint", (req, res) => {
  const u = req.userId!;
  const l = ladder.find((x) => x.id === req.params.id); if (!l) throw new HttpError(404, "No such exercise");
  touch(u, l.id);
  const r = lrow(u, l.id)!;
  if (r.hints >= l.hints.length) return res.json({ hints: l.hints });
  db.prepare("UPDATE ladder_progress SET hints = hints + 1, updated_at = ? WHERE user_id = ? AND item_id = ?").run(Date.now(), u, l.id);
  res.json({ hints: l.hints.slice(0, r.hints + 1) });
});
debugging.post("/debug/:id/run", (req, res) => {
  const u = req.userId!;
  const l = ladder.find((x) => x.id === req.params.id); if (!l) throw new HttpError(404, "No such exercise");
  touch(u, l.id);
  const r = lrow(u, l.id)!;
  if ((r.hypothesis ?? "").trim().length < 15) throw new HttpError(400, "Write your hypothesis first: what do you think is wrong, and why?");
  const passed = Math.max(0, Math.min(l.tests.length, Number(req.body?.passed) | 0));
  const all = passed === l.tests.length;
  const runs = r.runs + 1;
  db.prepare(`UPDATE ladder_progress SET runs = ?, best_passed = MAX(best_passed, ?), work = ?, updated_at = ?,
    solved = MAX(solved, ?), solved_runs = COALESCE(solved_runs, ?), solved_day = COALESCE(solved_day, ?), solved_at = COALESCE(solved_at, ?) WHERE user_id = ? AND item_id = ?`)
    .run(runs, passed, JSON.stringify(req.body?.work ?? null).slice(0, 120000), Date.now(), all ? 1 : 0, all ? runs : null, all ? localDay() : null, all ? Date.now() : null, u, l.id);
  let xp = 0, badges: string[] = [];
  if (all && !r.solved) {
    // Full XP only when solved without hints in a couple of runs; hints and many runs reduce it.
    const factor = Math.max(0.35, 1 - r.hints * 0.2 - Math.max(0, runs - 2) * 0.1);
    xp = Math.round((XP[l.difficulty] ?? 30) * (1 + l.level / 10) * factor);
    badges = addXP(u, xp, `debug:${l.id}`);
  }
  res.json({ passed, total: l.tests.length, solved: all || !!r.solved, runs, xp, newBadges: nb(badges), reveal: all || runs >= 5 ? revealOf(l) : null });
});

/* ---------------- PR reviews ---------------- */
const SEV_RANK: Record<Sev, number> = { critical: 3, major: 2, minor: 1, nit: 0 };
const SEV_W: Record<Sev, number> = { critical: 4, major: 3, minor: 2, nit: 1 };
type Comment = { file: string; line: number; severity: Sev; category: string; text: string };

/** Deterministic review scoring. Exported for tests. */
export function scoreReview(p: PR, comments: Comment[], verdict: string) {
  const used = new Set<number>();
  const found = p.issues.map((iss) => {
    const idx = comments.findIndex((c, i) => !used.has(i) && c.file === iss.file && c.line >= iss.from - 2 && c.line <= iss.to + 2);
    if (idx < 0) return { ...iss, found: false as const };
    used.add(idx);
    const c = comments[idx];
    const off = Math.abs(SEV_RANK[c.severity] - SEV_RANK[iss.severity]);
    return { ...iss, found: true as const, yourSeverity: c.severity, yourCategory: c.category, yourText: c.text, severityCredit: off === 0 ? 1 : off === 1 ? 0.7 : 0.4 };
  });
  const total = p.issues.reduce((a, i) => a + SEV_W[i.severity], 0) || 1;
  const recall = found.reduce((a, i) => a + (i.found ? SEV_W[i.severity] * (i as { severityCredit: number }).severityCredit : 0), 0) / total;
  const extra = comments.map((c, i) => ({ c, i })).filter(({ i }) => !used.has(i));
  const decoys = extra.map(({ c }) => ({ c, fine: p.fine.find((f) => f.file === c.file && c.line >= f.from - 1 && c.line <= f.to + 1) }));
  // Flagging a decoy or anything else as critical/major costs more than a harmless nit.
  const penalty = decoys.reduce((a, d) => a + (d.fine ? (SEV_RANK[d.c.severity] >= 2 ? 0.12 : 0.04) : (SEV_RANK[d.c.severity] >= 2 ? 0.08 : 0)), 0);
  const verdictOk = verdict === p.verdict || (p.verdict === "request-changes" && verdict === "request-changes");
  const missedCritical = found.some((i) => !i.found && i.severity === "critical");
  const score = Math.max(0, Math.min(1, recall - penalty + (verdictOk ? 0.05 : -0.1)));
  return {
    score: Math.round(score * 100) / 100, passed: score >= 0.7 && !missedCritical, missedCritical, verdictOk, expectedVerdict: p.verdict,
    issues: found, falseAlarms: decoys.map((d) => ({ file: d.c.file, line: d.c.line, severity: d.c.severity, text: d.c.text, decoy: d.fine?.note ?? null })),
    fine: p.fine,
  };
}

debugging.get("/pr", (req, res) => {
  const rows = new Map((db.prepare("SELECT pr_id, attempts, best_score, passed FROM review_progress WHERE user_id = ?").all(req.userId) as { pr_id: string; attempts: number; best_score: number; passed: number }[]).map((r) => [r.pr_id, r]));
  res.json(prs.map((p) => { const r = rows.get(p.id); return { id: p.id, title: p.title, level: p.level, author: p.author, files: p.files.length, attempts: r?.attempts ?? 0, best: r?.best_score ?? null, passed: !!r?.passed }; }));
});
debugging.get("/pr/:id", (req, res) => {
  const p = prs.find((x) => x.id === req.params.id); if (!p) throw new HttpError(404, "No such PR");
  const r = db.prepare("SELECT attempts, last_result FROM review_progress WHERE user_id = ? AND pr_id = ?").get(req.userId, p.id) as { attempts: number; last_result: string | null } | undefined;
  res.json({ id: p.id, title: p.title, level: p.level, author: p.author, description: p.description, context: p.context ?? null, files: p.files, attempts: r?.attempts ?? 0, last: r?.last_result ? JSON.parse(r.last_result) : null });
});
debugging.post("/pr/:id/submit", (req, res) => {
  const u = req.userId!;
  const p = prs.find((x) => x.id === req.params.id); if (!p) throw new HttpError(404, "No such PR");
  const raw = Array.isArray(req.body?.comments) ? (req.body.comments as unknown[]).slice(0, 60) : [];
  const sevs: Sev[] = ["critical", "major", "minor", "nit"];
  const comments: Comment[] = raw.map((c) => c as Comment).filter((c) => c && typeof c.file === "string" && Number.isFinite(Number(c.line)) && sevs.includes(c.severity))
    .map((c) => ({ file: c.file, line: Number(c.line), severity: c.severity, category: String(c.category ?? "").slice(0, 30), text: String(c.text ?? "").slice(0, 2000) }));
  const verdict = String(req.body?.verdict ?? "");
  const result = scoreReview(p, comments, verdict);
  const prior = db.prepare("SELECT attempts, passed FROM review_progress WHERE user_id = ? AND pr_id = ?").get(u, p.id) as { attempts: number; passed: number } | undefined;
  db.prepare(`INSERT INTO review_progress (user_id, pr_id, attempts, best_score, passed, first_score, last_result, solved_day, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, pr_id) DO UPDATE SET attempts = attempts + 1, best_score = MAX(best_score, excluded.best_score), passed = MAX(passed, excluded.passed),
      last_result = excluded.last_result, solved_day = COALESCE(solved_day, excluded.solved_day), updated_at = excluded.updated_at`)
    .run(u, p.id, result.score, result.passed ? 1 : 0, result.score, JSON.stringify({ ...result, comments, verdict }), result.passed ? localDay() : null, Date.now());
  let xp = 0, badges: string[] = [];
  if (result.passed && !prior?.passed) { xp = Math.round((XP[p.level] ?? 30) * (prior?.attempts ? 0.6 : 1)); badges = addXP(u, xp, `pr:${p.id}`); }
  res.json({ ...result, attempt: (prior?.attempts ?? 0) + 1, xp, newBadges: nb(badges) });
});
