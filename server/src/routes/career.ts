import fs from "node:fs";
import path from "node:path";
import { Router } from "express";
import { ROOT, db } from "../db.js";
import { HttpError, str } from "../http.js";
import { BADGES, addXP, dueCount, localDay, masteryByChapter } from "../progress.js";
import { onGraded, registerReference } from "./ai.js";
import { codingDue, content } from "./prep.js";
import { computeReadiness } from "./readiness.js";

/* ============================================================
   Six-month roadmap, application tracker, project deep dive,
   "why us" practice, and estimation drills.
   ============================================================ */

const DAY = 86400000, WEEK = 7 * DAY;
const nb = (b: string[]) => b.map((id) => ({ id, label: BADGES[id] ?? id }));
const C = path.join(ROOT, "server", "content");
const load = <T,>(f: string, d: T): T => { try { return JSON.parse(fs.readFileSync(path.join(C, f), "utf8")) as T; } catch { return d; } };

type DDSection = { key: string; title: string; prompt: string; tips: string[]; keyPoints: string[] };
type DeepDive = { sections: DDSection[]; probes: { id: string; q: string; section: string; why: string }[];
  companies: Record<string, { why: { prompt: string; keyPoints: string[] }; askThem: { group: string; q: string }[] }> };
type Drill = { id: string; title: string; level: string; topic: string; company?: string; prompt: string; unit: string; answer: number; tolerance: number; steps: string[]; assumptions: string[]; takeaway: string };
type Estimation = { reference: { group: string; items: [string, string][] }[]; drills: Drill[] };

let deep: DeepDive = { sections: [], probes: [], companies: {} };
let est: Estimation = { reference: [], drills: [] };
export function loadCareer() {
  deep = load<DeepDive>("deepdive.json", deep);
  est = load<Estimation>("estimation.json", est);
  console.log(`[career] deep-dive ${deep.sections.length} sections/${deep.probes.length} probes, estimation ${est.drills.length}`);
}

db.exec(`
CREATE TABLE IF NOT EXISTS applications (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company TEXT NOT NULL, role TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '', stage TEXT NOT NULL DEFAULT 'interested',
  referral TEXT NOT NULL DEFAULT '', recruiter TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS app_rounds (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, at TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', reflection TEXT NOT NULL DEFAULT '', outcome TEXT NOT NULL DEFAULT 'pending'
);
CREATE TABLE IF NOT EXISTS project_doc (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, section TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '', best_score INTEGER, updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, section)
);
CREATE TABLE IF NOT EXISTS est_progress (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, drill_id TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, solved INTEGER NOT NULL DEFAULT 0, last_answer REAL, solved_day TEXT, updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, drill_id)
);
`);
{
  const cols = (db.prepare("PRAGMA table_info(users)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("prep_start")) db.exec("ALTER TABLE users ADD COLUMN prep_start TEXT");
  if (!cols.includes("onboarded_at")) {
    db.exec("ALTER TABLE users ADD COLUMN onboarded_at INTEGER");
    // People already studying keep their roadmap; only new accounts see the setup.
    db.exec("UPDATE users SET onboarded_at = 0 WHERE id IN (SELECT DISTINCT user_id FROM xp_events)");
  }
}

export const career = Router();

/* ---------------- AI references for the new written answers ---------------- */
registerReference("project", (id) => {
  const s = deep.sections.find((x) => x.key === id);
  if (!s) throw new HttpError(404, "No such section");
  return {
    question: `Project deep-dive interview, section "${s.title}": ${s.prompt}\nThe candidate is describing their OWN past project. Judge clarity, ownership ("I" not "we"), technical depth and concreteness for a senior role. Do not penalise unfamiliar project details.`,
    reference: `A strong senior answer covers:\n${s.keyPoints.map((k) => `- ${k}`).join("\n")}\nFor the model answer, restructure THEIR content better; do not invent a different project.`,
  };
});
registerReference("probe", (id) => {
  const p = deep.probes.find((x) => x.id === id);
  if (!p) throw new HttpError(404, "No such question");
  const s = deep.sections.find((x) => x.key === p.section);
  return {
    question: `Project deep-dive probing question: "${p.q}" (tests: ${p.why}). The candidate answers about their own project.`,
    reference: `Strong answers show:\n${(s?.keyPoints ?? []).map((k) => `- ${k}`).join("\n")}\nJudge directness, ownership and specifics; do not invent project facts.`,
  };
});
registerReference("why", (id) => {
  const c = deep.companies[id];
  if (!c) throw new HttpError(404, "No such company");
  return {
    question: `${c.why.prompt} (senior engineering candidate). Judge specificity: generic flattery scores low; concrete product/engineering reasons tied to the candidate's own experience score high.`,
    reference: `A strong answer touches:\n${c.why.keyPoints.map((k) => `- ${k}`).join("\n")}`,
  };
});
onGraded("project", (u, id, score) => {
  db.prepare(`INSERT INTO project_doc (user_id, section, best_score, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, section) DO UPDATE SET best_score = MAX(COALESCE(best_score, 0), excluded.best_score), updated_at = excluded.updated_at`).run(u, id, score, Date.now());
});

/* ---------------- project deep dive ---------------- */
career.get("/deepdive", (req, res) => {
  const rows = db.prepare("SELECT section, text, best_score FROM project_doc WHERE user_id = ?").all(req.userId) as { section: string; text: string; best_score: number | null }[];
  const probes = new Map((db.prepare("SELECT ref_id, MAX(score) s FROM ai_grades WHERE user_id = ? AND kind = 'probe' GROUP BY ref_id").all(req.userId) as { ref_id: string; s: number }[]).map((r) => [r.ref_id, r.s]));
  res.json({
    sections: deep.sections.map((s) => { const r = rows.find((x) => x.section === s.key); return { ...s, text: r?.text ?? "", best: r?.best_score ?? null }; }),
    probes: deep.probes.map((p) => ({ ...p, best: probes.get(p.id) ?? null })),
  });
});
career.put("/deepdive/:section", (req, res) => {
  const key = String(req.params.section);
  if (!deep.sections.some((s) => s.key === key)) throw new HttpError(404, "No such section");
  const text = typeof req.body?.text === "string" ? req.body.text.slice(0, 8000) : "";
  db.prepare(`INSERT INTO project_doc (user_id, section, text, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, section) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at`).run(req.userId, key, text, Date.now());
  res.json({ ok: true });
});

/* ---------------- why us + questions to ask ---------------- */
career.get("/whyus", (req, res) => {
  const best = new Map((db.prepare("SELECT ref_id, MAX(score) s FROM ai_grades WHERE user_id = ? AND kind = 'why' GROUP BY ref_id").all(req.userId) as { ref_id: string; s: number }[]).map((r) => [r.ref_id, r.s]));
  res.json(Object.entries(deep.companies).map(([id, c]) => ({ id, name: content.companies.find((x) => x.id === id)?.name ?? id, prompt: c.why.prompt, askThem: c.askThem, best: best.get(id) ?? null })));
});

/* ---------------- estimation drills ---------------- */
career.get("/estimation", (req, res) => {
  const rows = new Map((db.prepare("SELECT drill_id, attempts, solved FROM est_progress WHERE user_id = ?").all(req.userId) as { drill_id: string; attempts: number; solved: number }[]).map((r) => [r.drill_id, r]));
  res.json({ reference: est.reference, drills: est.drills.map((d) => ({ id: d.id, title: d.title, level: d.level, topic: d.topic, company: d.company ?? null, solved: !!rows.get(d.id)?.solved, attempts: rows.get(d.id)?.attempts ?? 0 })) });
});
career.get("/estimation/:id", (req, res) => {
  const d = est.drills.find((x) => x.id === req.params.id);
  if (!d) throw new HttpError(404, "No such drill");
  const r = db.prepare("SELECT attempts, solved, last_answer FROM est_progress WHERE user_id = ? AND drill_id = ?").get(req.userId, d.id) as { attempts: number; solved: number; last_answer: number | null } | undefined;
  const reveal = !!r?.solved || (r?.attempts ?? 0) >= 2;
  res.json({ id: d.id, title: d.title, level: d.level, topic: d.topic, prompt: d.prompt, unit: d.unit, tolerance: d.tolerance, attempts: r?.attempts ?? 0, solved: !!r?.solved, last: r?.last_answer ?? null,
    reveal: reveal ? { answer: d.answer, steps: d.steps, assumptions: d.assumptions, takeaway: d.takeaway } : null });
});
career.post("/estimation/:id", (req, res) => {
  const u = req.userId!;
  const d = est.drills.find((x) => x.id === req.params.id);
  if (!d) throw new HttpError(404, "No such drill");
  const v = Number(req.body?.value);
  if (!(v > 0) || !Number.isFinite(v)) throw new HttpError(400, "Enter a positive number");
  const ratio = Math.max(v / d.answer, d.answer / v);
  const ok = ratio <= d.tolerance;
  const prior = db.prepare("SELECT attempts, solved FROM est_progress WHERE user_id = ? AND drill_id = ?").get(u, d.id) as { attempts: number; solved: number } | undefined;
  db.prepare(`INSERT INTO est_progress (user_id, drill_id, attempts, solved, last_answer, solved_day, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?)
    ON CONFLICT(user_id, drill_id) DO UPDATE SET attempts = attempts + 1, solved = MAX(solved, excluded.solved), last_answer = excluded.last_answer,
      solved_day = COALESCE(solved_day, excluded.solved_day), updated_at = excluded.updated_at`).run(u, d.id, ok ? 1 : 0, v, ok ? localDay() : null, Date.now());
  let xp = 0, badges: string[] = [];
  if (ok && !prior?.solved) { xp = prior?.attempts ? 8 : 15; badges = addXP(u, xp, `estimation:${d.id}`); }
  const attempts = (prior?.attempts ?? 0) + 1;
  const off = v > d.answer ? "high" : "low";
  res.json({ ok, ratio: Math.round(ratio * 10) / 10, off, xp, newBadges: nb(badges), attempts,
    reveal: ok || attempts >= 2 ? { answer: d.answer, steps: d.steps, assumptions: d.assumptions, takeaway: d.takeaway } : null });
});

/* ---------------- application tracker ---------------- */
export const STAGES = ["interested", "applied", "recruiter", "screen", "onsite", "offer", "rejected", "withdrawn"] as const;
type AppRow = { id: number; company: string; role: string; url: string; stage: string; referral: string; recruiter: string; notes: string; created_at: number; updated_at: number };
type RoundRow = { id: number; app_id: number; kind: string; at: string; notes: string; reflection: string; outcome: string };

/** The next scheduled interview round (date string YYYY-MM-DD) and its company, if any. */
export function nextInterview(u: number): { at: string; company: string; kind: string; appId: number } | null {
  const r = db.prepare(`SELECT r.at, r.kind, a.company, a.id appId FROM app_rounds r JOIN applications a ON a.id = r.app_id
    WHERE r.user_id = ? AND r.at >= ? AND a.stage NOT IN ('rejected','withdrawn','offer') ORDER BY r.at LIMIT 1`).get(u, localDay()) as { at: string; kind: string; company: string; appId: number } | undefined;
  return r ?? null;
}

career.get("/applications", (req, res) => {
  const apps = db.prepare("SELECT * FROM applications WHERE user_id = ? ORDER BY updated_at DESC").all(req.userId) as AppRow[];
  const rounds = db.prepare("SELECT * FROM app_rounds WHERE user_id = ? ORDER BY at").all(req.userId) as RoundRow[];
  res.json({ stages: STAGES, next: nextInterview(req.userId!), apps: apps.map((a) => ({ ...a, rounds: rounds.filter((r) => r.app_id === a.id) })) });
});
career.post("/applications", (req, res) => {
  const b = req.body ?? {};
  const company = str(b.company, "company", 1, 60);
  const stage = STAGES.includes(b.stage) ? b.stage : "interested";
  const f = (k: string, n = 500) => (typeof b[k] === "string" ? (b[k] as string).slice(0, n) : "");
  const now = Date.now();
  if (b.id) {
    const r = db.prepare("UPDATE applications SET company=?, role=?, url=?, stage=?, referral=?, recruiter=?, notes=?, updated_at=? WHERE id=? AND user_id=?")
      .run(company, f("role", 120), f("url", 400), stage, f("referral", 120), f("recruiter", 120), f("notes", 4000), now, Number(b.id), req.userId);
    if (!r.changes) throw new HttpError(404, "No such application");
    return res.json({ id: Number(b.id) });
  }
  const r = db.prepare("INSERT INTO applications (user_id, company, role, url, stage, referral, recruiter, notes, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(req.userId, company, f("role", 120), f("url", 400), stage, f("referral", 120), f("recruiter", 120), f("notes", 4000), now, now);
  res.json({ id: Number(r.lastInsertRowid) });
});
career.delete("/applications/:id", (req, res) => {
  db.prepare("DELETE FROM app_rounds WHERE app_id = ? AND user_id = ?").run(Number(req.params.id), req.userId);
  db.prepare("DELETE FROM applications WHERE id = ? AND user_id = ?").run(Number(req.params.id), req.userId);
  res.json({ ok: true });
});
career.post("/applications/:id/rounds", (req, res) => {
  const a = db.prepare("SELECT id FROM applications WHERE id = ? AND user_id = ?").get(Number(req.params.id), req.userId);
  if (!a) throw new HttpError(404, "No such application");
  const b = req.body ?? {};
  const at = String(b.at ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(at)) throw new HttpError(400, "Date must be YYYY-MM-DD");
  const f = (k: string) => (typeof b[k] === "string" ? (b[k] as string).slice(0, 4000) : "");
  const outcome = ["pending", "passed", "failed"].includes(b.outcome) ? b.outcome : "pending";
  if (b.roundId) db.prepare("UPDATE app_rounds SET kind=?, at=?, notes=?, reflection=?, outcome=? WHERE id=? AND user_id=?").run(str(b.kind, "kind", 1, 60), at, f("notes"), f("reflection"), outcome, Number(b.roundId), req.userId);
  else db.prepare("INSERT INTO app_rounds (user_id, app_id, kind, at, notes, reflection, outcome) VALUES (?,?,?,?,?,?,?)").run(req.userId, Number(req.params.id), str(b.kind, "kind", 1, 60), at, f("notes"), f("reflection"), outcome);
  db.prepare("UPDATE applications SET updated_at = ? WHERE id = ?").run(Date.now(), Number(req.params.id));
  res.json({ ok: true });
});
career.delete("/rounds/:id", (req, res) => {
  db.prepare("DELETE FROM app_rounds WHERE id = ? AND user_id = ?").run(Number(req.params.id), req.userId);
  res.json({ ok: true });
});

/* ---------------- six-month roadmap ---------------- */
// Six months, four weeks each. Week goals are cumulative counts, so they tick themselves off from normal practice.
// A month's milestones are its last week's goals; earlier weeks are the stepping stones.
type Check = { label: string; have: number; need: number; to: string };
type Week = { n: number; title: string; checks: Check[] };
type Month = { n: number; phase: string; title: string; target: number; focus: string[]; weeks: Week[] };

function metrics(u: number) {
  const m = masteryByChapter(u);
  const chOk = (ids: number[]) => ids.filter((id) => (m.get(id) ?? 0) >= 80).length;
  const one = (sql: string, ...p: (string | number)[]) => ((db.prepare(sql).get(u, ...p) as { n: number } | undefined)?.n ?? 0);
  const safe = (f: () => number) => { try { return f(); } catch { return 0; } };
  let picked: string[] = [];
  try { const t = (db.prepare("SELECT target_companies t FROM users WHERE id = ?").get(u) as { t: string | null }).t; picked = t ? JSON.parse(t) : []; } catch { /* no column yet */ }
  return {
    chOk, mastery: (id: number) => m.get(id) ?? 0, targets: picked.length, mongoPack: picked.includes("mongodb"),
    coding: safe(() => one("SELECT COUNT(*) n FROM coding_progress WHERE user_id = ? AND solved = 1")),
    designPrompts: safe(() => one(`SELECT COUNT(*) n FROM (SELECT prompt_id FROM design_progress WHERE user_id = ? GROUP BY prompt_id HAVING SUM(best_score >= 7) >= 5)`)),
    practical: safe(() => one("SELECT COUNT(*) n FROM practical_progress WHERE user_id = ? AND solved = 1")),
    mongo: safe(() => one("SELECT COUNT(*) n FROM mongo_progress WHERE user_id = ? AND solved = 1")),
    ladder: safe(() => one("SELECT COUNT(*) n FROM ladder_progress WHERE user_id = ? AND solved = 1")),
    prs: safe(() => one("SELECT COUNT(*) n FROM review_progress WHERE user_id = ? AND passed = 1")),
    repos: safe(() => one("SELECT COUNT(*) n FROM repo_progress WHERE user_id = ? AND solved = 1")),
    verify: safe(() => one("SELECT COUNT(*) n FROM verify_progress WHERE user_id = ? AND solved = 1")),
    compare: safe(() => one("SELECT COUNT(*) n FROM compare_progress WHERE user_id = ? AND correct = 1")),
    specs: safe(() => one("SELECT COUNT(DISTINCT ref_id) n FROM ai_grades WHERE user_id = ? AND kind = 'aispec' AND score >= 7")),
    stories: safe(() => one("SELECT COUNT(*) n FROM stories WHERE user_id = ? AND best_score >= 7")),
    deepdive: safe(() => one("SELECT COUNT(*) n FROM project_doc WHERE user_id = ? AND best_score >= 7")),
    why: safe(() => one("SELECT COUNT(DISTINCT ref_id) n FROM ai_grades WHERE user_id = ? AND kind = 'why' AND score >= 7")),
    estimation: safe(() => one("SELECT COUNT(*) n FROM est_progress WHERE user_id = ? AND solved = 1")),
    mocks: safe(() => one("SELECT COUNT(*) n FROM mock_sessions WHERE user_id = ? AND finished_at IS NOT NULL")),
    goodMocks: safe(() => one("SELECT COUNT(*) n FROM mock_sessions WHERE user_id = ? AND finished_at IS NOT NULL AND total >= 70")),
    apps: safe(() => one("SELECT COUNT(*) n FROM applications WHERE user_id = ? AND stage NOT IN ('interested')")),
  };
}

const CH_NAME: Record<number, string> = { 19: "Networking I", 20: "Networking II", 21: "OS I", 22: "OS II", 13: "MongoDB DB", 14: "MongoDB DB2", 15: "MongoDB DB3", 16: "MongoDB DB4", 17: "MongoDB DB5", 18: "MongoDB DB6", 23: "AI1", 24: "AI2" };
const chName = (id: number) => CH_NAME[id] ?? `DDIA Ch ${id}`;
const chRange = (ids: number[]) => {
  if (ids.length === 1) return chName(ids[0]);
  if (ids.every((id) => id <= 12)) return `DDIA Ch ${ids[0]}-${ids[ids.length - 1]}`;
  return ids.map(chName).join(", ");
};

function months(u: number): Month[] {
  const x = metrics(u);
  const c = (label: string, have: number, need: number, to: string): Check => ({ label, have: Math.min(have, need), need, to });
  // Chapters at 80%: the link goes to the first one still short of it.
  const ch = (ids: number[]): Check => c(`${chRange(ids)} at 80%`, x.chOk(ids), ids.length, `/chapter/${ids.find((id) => x.mastery(id) < 80) ?? ids[ids.length - 1]}`);
  const coding = (n: number) => c("Coding problems solved", x.coding, n, "/coding");
  const est = (n: number) => c("Estimation drills", x.estimation, n, "/estimation");
  const ladder = (n: number) => c("Debugging ladder rungs", x.ladder, n, "/debug");
  const prs = (n: number) => c("Code reviews passed", x.prs, n, "/pr");
  const design = (n: number) => c("Design prompts passed (5+ sections)", x.designPrompts, n, "/design");
  const practical = (n: number) => c("Practical rounds solved", x.practical, n, "/practical");
  const repos = (n: number) => c("Repository challenges solved", x.repos, n, "/repos");
  const verify = (n: number) => c("AI code verified", x.verify, n, "/ai");
  const compare = (n: number) => c("AI implementations compared", x.compare, n, "/ai");
  const specs = (n: number) => c("Agent specs scoring ≥7", x.specs, n, "/ai");
  const stories = (n: number) => c("STAR stories scoring ≥7", x.stories, n, "/behavioral");
  const deep = (n: number) => c("Deep-dive sections ≥7", x.deepdive, n, "/deepdive");
  const mocks = (n: number) => c("Mock interviews", x.mocks, n, "/mock");
  const good = (n: number) => c("Mocks scoring 70+", x.goodMocks, n, "/mock");
  const why = (n: number) => c("'Why us' answers ≥7", x.why, n, "/whyus");
  const apps = (n: number) => c("Applications sent", x.apps, n, "/applications");
  // MongoDB reading and lab only when that company pack is on.
  const mongoCh = (ids: number[]) => (x.mongoPack ? [ch(ids)] : []);
  const mongoLab = (n: number) => (x.mongoPack ? [c("MongoDB lab solved", x.mongo, n, "/mongo")] : []);
  const w = (n: number, title: string, checks: Check[]): Week => ({ n, title, checks });

  return [
    { n: 1, phase: "Foundations", title: "Build the base", target: 15, focus: ["DDIA chapters 1-3", "Networking I", "Easy coding patterns"], weeks: [
      w(1, "Get moving", [ch([1]), coding(2)]),
      w(2, "Data models", [ch([1, 2]), coding(5), est(2)]),
      w(3, "Storage & networks", [ch([1, 2, 3]), ch([19]), coding(8), est(4)]),
      w(4, "Lock in the base", [ch([1, 2, 3]), ch([19]), coding(10), est(5), ladder(2)]),
    ] },
    { n: 2, phase: "Foundations", title: "Storage, replication & OS", target: 30, focus: ["DDIA chapters 4-6", "Networking II & OS", "Debugging"], weeks: [
      w(5, "Encoding", [ch([4]), coding(13), ladder(3)]),
      w(6, "Replication", [ch([4, 5]), ch([20]), coding(17), ladder(4)]),
      w(7, "Partitioning", [ch([4, 5, 6]), ch([21]), coding(21), ladder(5), est(9)]),
      w(8, "Under the hood", [ch([4, 5, 6]), ch([20, 21, 22]), coding(25), est(12), ladder(6)]),
    ] },
    { n: 3, phase: "Depth", title: "Distributed systems & design", target: 45, focus: ["DDIA chapters 7-9", "System design", "Code review"], weeks: [
      w(9, "Transactions", [ch([7]), design(1), coding(28), prs(2)]),
      w(10, "Distributed trouble", [ch([7, 8]), design(2), coding(31), prs(4), ...mongoCh([13])]),
      w(11, "Consensus", [ch([7, 8, 9]), design(3), coding(35), est(17), ...mongoCh([13, 14])]),
      w(12, "Design fluency", [ch([7, 8, 9]), design(4), coding(38), est(20), prs(6), ...mongoCh([13, 14])]),
    ] },
    { n: 4, phase: "Depth", title: "Real codebases & AI-assisted work", target: 60, focus: ["DDIA chapters 10-12", "Practical rounds & repositories", "AI-assisted engineering"], weeks: [
      w(13, "Batch", [ch([10]), practical(2), repos(1), ladder(7)]),
      w(14, "Streams", [ch([10, 11]), practical(3), repos(3), ch([23])]),
      w(15, "Future of data", [ch([10, 11, 12]), practical(5), repos(5), design(6), verify(2)]),
      w(16, "Ship it", [ch([10, 11, 12]), ladder(8), practical(6), repos(6), design(8), ch([23, 24]), verify(4)]),
    ] },
    { n: 5, phase: "Interview mode", title: "Stories, deep dive & mocks", target: 72, focus: ["Behavioural stories", "Project deep dive", "First mocks"], weeks: [
      w(17, "Your stories", [stories(2), deep(2), mocks(1), compare(3)]),
      w(18, "Your project", [stories(4), deep(4), why(1), specs(2)]),
      w(19, "Under pressure", [stories(6), deep(6), mocks(3), why(2), apps(1)]),
      w(20, "Interview-ready", [stories(8), deep(8), mocks(4), why(3), apps(3)]),
    ] },
    { n: 6, phase: "Interview mode", title: "Peak & apply", target: 82, focus: ["Company-specific prep", "Mocks twice a week", "Interviews"], weeks: [
      w(21, "Pick targets", [c("Target companies chosen", x.targets, 1, "/companies"), good(1), coding(45), ...mongoCh([15, 16]), ...mongoLab(5)]),
      w(22, "Apply", [good(3), coding(50), apps(4), ...mongoCh([15, 16, 17, 18]), ...mongoLab(10)]),
      w(23, "Sharpen", [good(4), coding(55), design(10), ladder(10), ...mongoLab(15)]),
      w(24, "Peak", [good(6), coding(60), design(12), apps(6), ...mongoLab(20)]),
    ] },
  ];
}

export function roadmap(u: number) {
  const user = db.prepare("SELECT prep_start, interview_date FROM users WHERE id = ?").get(u) as { prep_start: string | null; interview_date: string | null };
  let start = user.prep_start;
  if (!start) {
    const first = (db.prepare("SELECT MIN(day) d FROM xp_events WHERE user_id = ?").get(u) as { d: string | null }).d;
    start = first ?? localDay();
    db.prepare("UPDATE users SET prep_start = ? WHERE id = ?").run(start, u);
  }
  const startMs = new Date(start + "T00:00:00").getTime();
  // Only the interview date you set reshapes the roadmap; an early screen in the tracker should not squeeze six months into one.
  const target = user.interview_date ?? null;
  const endMs = target ? Math.max(new Date(target + "T00:00:00").getTime(), startMs + 4 * WEEK) : startMs + 24 * WEEK;
  const totalWeeks = Math.round((endMs - startMs) / WEEK);
  const elapsed = Math.max(0, Date.now() - startMs);
  const frac = Math.min(0.999999, elapsed / (endMs - startMs));
  const ms = months(u);
  const curIdx = Math.min(ms.length - 1, Math.floor(frac * ms.length));
  const within = frac * ms.length - curIdx;
  const curWeekIdx = Math.min(3, Math.floor(within * 4));
  const r = computeReadiness(u);
  // Pro-rate the target within the current month for an honest on-track check.
  const prevTarget = curIdx ? ms[curIdx - 1].target : 0;
  const expectedNow = Math.round(prevTarget + (ms[curIdx].target - prevTarget) * within);
  const gap = r.overall - expectedNow;
  const status = gap >= 5 ? "ahead" : gap >= -8 ? "on track" : gap >= -18 ? "slightly behind" : "behind";
  const monthMs = (endMs - startMs) / ms.length, weekMs = monthMs / 4;
  const ok = (c: Check) => c.have >= c.need;
  const out = ms.map((m, i) => {
    const checks = m.weeks[m.weeks.length - 1].checks;
    return {
      n: m.n, phase: m.phase, title: m.title, target: m.target, focus: m.focus, checks,
      from: localDay(startMs + i * monthMs), to: localDay(startMs + (i + 1) * monthMs - DAY),
      done: checks.filter(ok).length, total: checks.length,
      state: (i < curIdx ? "past" : i === curIdx ? "now" : "next") as "past" | "now" | "next",
      weeks: m.weeks.map((wk, j) => ({
        ...wk, from: localDay(startMs + i * monthMs + j * weekMs), to: localDay(startMs + i * monthMs + (j + 1) * weekMs - DAY),
        done: wk.checks.filter(ok).length, total: wk.checks.length,
        state: (i < curIdx || (i === curIdx && j < curWeekIdx) ? "past" : i === curIdx && j === curWeekIdx ? "now" : "next") as "past" | "now" | "next",
      })),
    };
  });
  const thisWeek = out[curIdx].weeks[curWeekIdx];
  // Unfinished goals from earlier weeks carry over, so falling behind stays visible. Goals are cumulative, so keep the latest of each.
  const pastChecks = out.flatMap((m) => m.weeks).filter((wk) => wk.state === "past").flatMap((wk) => wk.checks);
  const carried = pastChecks.filter((c, i) => !ok(c) && !thisWeek.checks.some((t) => t.label === c.label) && !pastChecks.slice(i + 1).some((d) => d.label === c.label));
  return {
    start, end: localDay(endMs), totalWeeks, week: Math.min(totalWeeks, Math.floor(elapsed / WEEK) + 1), progress: Math.round(frac * 100),
    fromTracker: false, readiness: r.overall, expectedNow, status, gap,
    current: curIdx, currentWeek: curWeekIdx, thisWeek, carried,
    months: out,
  };
}
career.get("/roadmap", (req, res) => res.json(roadmap(req.userId!)));
/** The single next thing to do: due reviews first (they decay), then the goal you are furthest behind on this week,
 *  then anything carried over from past weeks, then a head start on next week. */
export function nextStep(u: number) {
  const due = dueCount(u);
  if (due > 0) return { kind: "review", label: `Review ${due} due`, to: "/review", sub: "Spaced repetition works best when you review on time.", goal: null };
  const cdue = codingDue(u);
  if (cdue > 0) return { kind: "review", label: `Re-solve ${cdue} coding ${cdue === 1 ? "problem" : "problems"}`, to: "/coding?due=1", sub: "From memory, so they stick.", goal: null };
  const r = roadmap(u);
  const open = (cs: Check[]) => cs.filter((c) => c.have < c.need).sort((a, b) => a.have / a.need - b.have / b.need);
  const wk = r.thisWeek;
  const VERB: [string, string][] = [["/chapter", "Study"], ["/coding", "Solve a coding problem"], ["/estimation", "Do an estimation drill"], ["/debug", "Climb the debugging ladder"],
    ["/pr", "Review a pull request"], ["/design", "Practise a design"], ["/practical", "Do a practical round"], ["/repos", "Take on a repository challenge"], ["/ai", "AI-assisted practice"],
    ["/behavioral", "Work on a STAR story"], ["/deepdive", "Write up your project"], ["/mock", "Do a mock interview"], ["/whyus", "Answer 'why us'"], ["/applications", "Send an application"],
    ["/companies", "Choose target companies"], ["/mongo", "MongoDB query lab"]];
  const verb = (c: Check) => { const v = VERB.find(([p]) => c.to.startsWith(p))?.[1]; return v === "Study" ? `Study ${c.label.replace(/ at 80%$/, "")}` : v ?? c.label; };
  const pick = (c: Check, sub: string) => ({ kind: "goal", label: verb(c), to: c.to, sub, goal: c });
  const now = open(wk.checks)[0];
  if (now) return pick(now, `Week ${wk.n} · ${wk.title}: ${now.have}/${now.need}`);
  const late = open(r.carried)[0];
  if (late) return pick(late, `Catching up from an earlier week: ${late.have}/${late.need}`);
  const after = r.months.flatMap((m) => m.weeks).find((w) => w.state === "next" && open(w.checks).length);
  if (after) { const c = open(after.checks)[0]; return pick(c, `Week ${wk.n} done. Head start on week ${after.n}: ${c.have}/${c.need}`); }
  return { kind: "done", label: "Practise", to: "/practise", sub: "Every roadmap goal is done. Keep your skills sharp.", goal: null };
}
/** First-run setup: interview date (or the default six months) and target companies, then the roadmap starts today. */
career.post("/onboarding", (req, res) => {
  const date = req.body?.date ? String(req.body.date) : null;
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "Date must be YYYY-MM-DD");
  if (date && date <= localDay()) throw new HttpError(400, "Pick a date in the future");
  const raw: unknown[] = Array.isArray(req.body?.companies) ? req.body.companies : [];
  const companies = raw.filter((x): x is string => typeof x === "string" && content.companies.some((c) => c.id === x));
  db.prepare("UPDATE users SET interview_date = ?, target_companies = ?, prep_start = ?, onboarded_at = ? WHERE id = ?")
    .run(date, JSON.stringify(companies), localDay(), Date.now(), req.userId);
  res.json(roadmap(req.userId!));
});
career.get("/next", (req, res) => res.json(nextStep(req.userId!)));

career.put("/roadmap/start", (req, res) => {
  const d = String(req.body?.start ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new HttpError(400, "Date must be YYYY-MM-DD");
  db.prepare("UPDATE users SET prep_start = ? WHERE id = ?").run(d, req.userId);
  res.json(roadmap(req.userId!));
});
