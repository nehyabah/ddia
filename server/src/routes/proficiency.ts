import { Router } from "express";
import { db } from "../db.js";
import { HttpError } from "../http.js";
import { localDay } from "../progress.js";
import { CHAPTER_SKILLS, COMPETENCIES, KIND_SKILLS, SKILL, SKILLS, codingSkills, designSkills, javaSkills, practicalSkills, puzzleSkills, type CompetencyId } from "../skills.js";
import { content, practical } from "./prep.js";
import { ladder, ladderSkills, prSkills, prs } from "./debugging.js";
import { repoSkills, repos } from "./repos.js";
import { ai as aiContent, aiModeItems } from "./aipath.js";

/* ============================================================
   Evidence ledger + competency proficiency (levels 0-6).

   Evidence is derived from what you actually did, incrementally,
   from the existing activity tables (nothing is deleted or changed).
   Each evidence row says: which skill, in which mode
   (independent / AI-assisted), what kind of proof it is, and how well.

   Kinds of proof, weakest to strongest:
     recall      multiple-choice / recognition        → can reach level 1 only
     explain     reviewed written/spoken explanation   → level 2
     scaffold    solved with structure or hints        → level 3
     apply       solved after several tries / reveal   → level 3
     solo        solved independently, first time      → level 4 (2+ distinct items)
     pressure    performed inside a timed mock         → level 5
     defend      answered interviewer follow-ups well  → level 6 (with unseen solo + pressure)
   Reading cards or flashcards never creates evidence above level 1.
   ============================================================ */

db.exec(`
CREATE TABLE IF NOT EXISTS evidence (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source TEXT NOT NULL,          -- unique per user: where this evidence came from (e.g. "a:123")
  skill_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'independent',
  kind TEXT NOT NULL,
  item TEXT NOT NULL,            -- the content item (for "distinct items" rules)
  score REAL NOT NULL,           -- 0..1
  unseen INTEGER NOT NULL DEFAULT 0,
  hints INTEGER,
  at INTEGER NOT NULL,
  UNIQUE (user_id, source, skill_id)
);
CREATE INDEX IF NOT EXISTS evidence_user_skill ON evidence(user_id, skill_id, at);
CREATE TABLE IF NOT EXISTS proficiency_snapshots (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (user_id, day)
);
`);
{
  const cols = (db.prepare("PRAGMA table_info(users)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("allocations")) db.exec("ALTER TABLE users ADD COLUMN allocations TEXT");
}

const DAY = 86400000;
type Kind = "recall" | "explain" | "scaffold" | "apply" | "solo" | "pressure" | "defend";
type Ev = { source: string; skills: string[]; kind: Kind; item: string; score: number; at: number; unseen?: boolean; mode?: "independent" | "ai" };

const ins = db.prepare(`INSERT INTO evidence (user_id, source, skill_id, mode, kind, item, score, unseen, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(user_id, source, skill_id) DO UPDATE SET mode = excluded.mode, kind = excluded.kind, score = excluded.score, unseen = excluded.unseen, at = excluded.at`);
function put(u: number, e: Ev) {
  for (const s of new Set(e.skills)) if (SKILL.has(s)) ins.run(u, e.source, s, e.mode ?? "independent", e.kind, e.item, Math.max(0, Math.min(1, e.score)), e.unseen ? 1 : 0, e.at);
}
const safeAll = <T,>(sql: string, ...p: (string | number)[]): T[] => { try { return db.prepare(sql).all(...p) as T[]; } catch { return []; } };
const maxSrc = (u: number, prefix: string) => {
  const r = db.prepare("SELECT MAX(CAST(substr(source, ?) AS INTEGER)) m FROM evidence WHERE user_id = ? AND source LIKE ?").get(prefix.length + 1, u, `${prefix}%`) as { m: number | null };
  return r.m ?? 0;
};

/** Pull any new activity into the evidence ledger. Idempotent; safe to call on every request. */
export function ingest(u: number) {
  const aiItems = aiModeItems(u);
  const modeOf = (kind: string, id: string) => (aiItems.has(`${kind}:${id}`) ? "ai" as const : "independent" as const);
  db.exec("BEGIN");
  try {
    // Quiz / review / warm-up answers: recognition.
    for (const r of safeAll<{ id: number; correct: number; created_at: number; ch: number; qid: number }>(
      "SELECT a.id, a.correct, a.created_at, q.chapter_id ch, q.id qid FROM attempts a JOIN questions q ON q.id = a.question_id WHERE a.user_id = ? AND a.id > ?", u, maxSrc(u, "a:")))
      put(u, { source: `a:${r.id}`, skills: CHAPTER_SKILLS[r.ch] ?? [], kind: "recall", item: `q${r.qid}`, score: r.correct, at: r.created_at });

    // Java bug-finding: pick root cause + line from options → scaffolded debugging.
    const topics = new Map(safeAll<{ id: string; topic: string }>("SELECT id, topic FROM java_challenges").map((x) => [x.id, x.topic]));
    for (const r of safeAll<{ id: number; challenge_id: string; correct: number; lines_exact: number; created_at: number }>(
      "SELECT id, challenge_id, correct, lines_exact, created_at FROM java_attempts WHERE user_id = ? AND id > ?", u, maxSrc(u, "j:")))
      put(u, { source: `j:${r.id}`, skills: javaSkills(topics.get(r.challenge_id) ?? ""), kind: "scaffold", item: r.challenge_id, score: r.correct ? (r.lines_exact ? 1 : 0.8) : 0, at: r.created_at });

    // Reviewed answers (AI grader judges YOUR answer; still independent work).
    const mocks = safeAll<{ started_at: number; ends_at: number; finished_at: number | null }>("SELECT started_at, ends_at, finished_at FROM mock_sessions WHERE user_id = ?", u);
    const inMock = (t: number) => mocks.some((m) => t >= m.started_at && t <= Math.max(m.ends_at, m.finished_at ?? 0));
    for (const r of safeAll<{ id: number; kind: string; ref_id: string; score: number; created_at: number }>(
      "SELECT id, kind, ref_id, score, created_at FROM ai_grades WHERE user_id = ? AND id > ?", u, maxSrc(u, "g:"))) {
      const skills = gradeSkills(r.kind, r.ref_id);
      const kind: Kind = r.kind === "followup" ? "defend" : inMock(r.created_at) ? "pressure" : r.kind === "coding" ? "solo" : r.kind === "aiuse" ? "apply" : "explain";
      const extra = r.kind === "followup" ? ["comm.explain"] : [];
      put(u, { source: `g:${r.id}`, skills: [...skills, ...extra], kind, item: `${r.kind}:${r.ref_id}`, score: r.score / 10, at: r.created_at, mode: r.kind === "aiuse" ? "ai" : "independent" });
    }

    // State-based sources (one row per item, updated as it changes).
    for (const r of safeAll<{ problem_id: string; solved: number; first_try: number; attempts: number; best_passed: number; total: number; updated_at: number }>(
      "SELECT problem_id, solved, first_try, attempts, best_passed, total, updated_at FROM coding_progress WHERE user_id = ? AND (attempts > 0)", u)) {
      const p = content.coding.find((x) => x.id === r.problem_id);
      if (!p) continue;
      const kind: Kind = r.solved ? (r.first_try ? "solo" : "apply") : "apply";
      put(u, { source: `c:${r.problem_id}`, skills: codingSkills(p as never), kind, item: r.problem_id, score: r.solved ? 1 : (r.total ? r.best_passed / r.total : 0), unseen: !!r.first_try, at: r.updated_at, mode: modeOf("coding", r.problem_id) });
    }
    // Coding re-solves from memory (spaced review): each successful review is independent, retained skill.
    for (const r of safeAll<{ problem_id: string; box: number; reps: number; updated_at: number }>("SELECT problem_id, box, reps, updated_at FROM coding_srs WHERE user_id = ? AND reps > 1", u)) {
      const p = content.coding.find((x) => x.id === r.problem_id);
      if (p) put(u, { source: `cr:${r.problem_id}:${r.reps}`, skills: codingSkills(p as never), kind: "solo", item: `${r.problem_id}#review`, score: r.box >= 2 ? 1 : 0, at: r.updated_at });
    }
    for (const r of safeAll<{ item_id: string; attempts: number; best_passed: number; solved: number; updated_at: number }>(
      "SELECT item_id, attempts, best_passed, solved, updated_at FROM practical_progress WHERE user_id = ? AND attempts > 0", u)) {
      const p = practical.find((x) => x.id === r.item_id);
      if (!p) continue;
      put(u, { source: `p:${r.item_id}`, skills: practicalSkills(p.kind), kind: r.solved ? (r.attempts <= 3 ? "solo" : "apply") : "apply", item: r.item_id,
        score: r.solved ? 1 : r.best_passed / Math.max(1, p.tests.length), unseen: r.solved === 1 && r.attempts === 1, at: r.updated_at, mode: modeOf("practical", r.item_id) });
    }
    for (const r of safeAll<{ ex_id: string; attempts: number; solved: number; updated_at: number }>("SELECT ex_id, attempts, solved, updated_at FROM mongo_progress WHERE user_id = ?", u))
      put(u, { source: `m:${r.ex_id}`, skills: KIND_SKILLS.mongo, kind: r.solved && r.attempts <= 2 ? "solo" : "apply", item: r.ex_id, score: r.solved, unseen: r.solved === 1 && r.attempts === 1, at: r.updated_at });
    for (const r of safeAll<{ drill_id: string; attempts: number; solved: number; updated_at: number }>("SELECT drill_id, attempts, solved, updated_at FROM est_progress WHERE user_id = ?", u))
      put(u, { source: `e:${r.drill_id}`, skills: KIND_SKILLS.estimation, kind: r.solved && r.attempts === 1 ? "solo" : "apply", item: r.drill_id, score: r.solved, unseen: r.solved === 1 && r.attempts === 1, at: r.updated_at });
    for (const r of safeAll<{ puzzle_id: string; track: string; topic: string; solved_day: string | null; revealed: number }>(
      "SELECT pp.puzzle_id, p.track, p.topic, pp.solved_day, pp.revealed FROM puzzle_progress pp JOIN puzzles p ON p.id = pp.puzzle_id WHERE pp.user_id = ? AND pp.solved = 1", u))
      put(u, { source: `z:${r.puzzle_id}`, skills: puzzleSkills(r.track, r.topic), kind: r.revealed ? "recall" : "scaffold", item: r.puzzle_id, score: r.revealed ? 0.5 : 1,
        at: r.solved_day ? new Date(r.solved_day + "T12:00:00").getTime() : Date.now() });
    // Debugging ladder: solved with no hints in ≤2 runs = independent; hints = assisted; many runs = applied.
    for (const r of safeAll<{ item_id: string; runs: number; hints: number; best_passed: number; solved: number; solved_runs: number | null; updated_at: number }>(
      "SELECT item_id, runs, hints, best_passed, solved, solved_runs, updated_at FROM ladder_progress WHERE user_id = ? AND runs > 0", u)) {
      const l = ladder.find((x) => x.id === r.item_id);
      if (!l) continue;
      const kind: Kind = r.solved ? (r.hints === 0 && (r.solved_runs ?? 99) <= 2 ? "solo" : r.hints > 0 ? "scaffold" : "apply") : "apply";
      put(u, { source: `l:${r.item_id}`, skills: ladderSkills(l), kind, item: r.item_id, score: r.solved ? 1 : r.best_passed / Math.max(1, l.tests.length),
        unseen: !!r.solved && r.hints === 0 && r.solved_runs === 1, at: r.updated_at, mode: modeOf("ladder", r.item_id) });
    }
    // PR reviews: deterministic score; passing on the first attempt counts as independent.
    for (const r of safeAll<{ pr_id: string; attempts: number; best_score: number; passed: number; first_score: number | null; updated_at: number }>(
      "SELECT pr_id, attempts, best_score, passed, first_score, updated_at FROM review_progress WHERE user_id = ? AND attempts > 0", u)) {
      const p = prs.find((x) => x.id === r.pr_id);
      if (!p) continue;
      const firstPass = (r.first_score ?? 0) >= 0.7 && r.passed === 1 && r.attempts >= 1;
      put(u, { source: `r:${r.pr_id}`, skills: prSkills(p), kind: r.passed ? (firstPass ? "solo" : "apply") : "apply", item: r.pr_id,
        score: r.passed ? 1 : r.best_score, unseen: firstPass, at: r.updated_at });
    }
    // Repository challenges: passing all hidden acceptance tests on the first submit = independent.
    for (const r of safeAll<{ repo_id: string; submits: number; best_visible: number; best_hidden: number; solved: number; solved_submits: number | null; updated_at: number }>(
      "SELECT repo_id, submits, best_visible, best_hidden, solved, solved_submits, updated_at FROM repo_progress WHERE user_id = ? AND submits > 0", u)) {
      const rp = repos.find((x) => x.id === r.repo_id);
      if (!rp) continue;
      const total = rp.visibleTests.length + rp.hiddenTests.length;
      put(u, { source: `rp:${r.repo_id}`, skills: repoSkills(rp), kind: r.solved ? (r.solved_submits === 1 ? "solo" : "apply") : "apply", item: r.repo_id,
        score: r.solved ? 1 : (r.best_visible + r.best_hidden) / Math.max(1, total), unseen: r.solved === 1 && r.solved_submits === 1, at: r.updated_at, mode: modeOf("repo", r.repo_id) });
    }
    // Verify-the-AI-code: every planted defect exposed with tests, on the first check = independent.
    for (const r of safeAll<{ ex_id: string; attempts: number; exposed: number; total: number; first_exposed: number | null; solved: number; updated_at: number }>(
      "SELECT ex_id, attempts, exposed, total, first_exposed, solved, updated_at FROM verify_progress WHERE user_id = ?", u)) {
      const firstTry = r.solved === 1 && (r.first_exposed ?? 0) === r.total;
      put(u, { source: `v:${r.ex_id}`, skills: ["ai.verification", "test.design"], kind: r.solved ? (firstTry ? "solo" : "apply") : "apply", item: r.ex_id, score: r.total ? r.exposed / r.total : 0, unseen: firstTry, at: r.updated_at });
    }
    // Comparing competing AI implementations: a judgement call (recognition-level unless explained in a review).
    for (const r of safeAll<{ ex_id: string; correct: number; updated_at: number }>("SELECT ex_id, correct, updated_at FROM compare_progress WHERE user_id = ?", u))
      put(u, { source: `cmp:${r.ex_id}`, skills: ["ai.verification"], kind: "recall", item: r.ex_id, score: r.correct, at: r.updated_at });
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
}

function gradeSkills(kind: string, ref: string): string[] {
  if (kind === "card") { const r = db.prepare("SELECT chapter_id ch FROM cards WHERE id = ?").get(Number(ref)) as { ch: number } | undefined; return CHAPTER_SKILLS[r?.ch ?? 0] ?? []; }
  if (kind === "drill") { const r = db.prepare("SELECT chapter_id ch FROM drills WHERE id = ?").get(Number(ref)) as { ch: number } | undefined; return [...(CHAPTER_SKILLS[r?.ch ?? 0] ?? []), "comm.explain"]; }
  if (kind === "java") { const r = db.prepare("SELECT topic FROM java_challenges WHERE id = ?").get(ref) as { topic: string } | undefined; return [...javaSkills(r?.topic ?? ""), "comm.explain"]; }
  if (kind === "puzzle") { const r = db.prepare("SELECT track, topic FROM puzzles WHERE id = ?").get(ref) as { track: string; topic: string } | undefined; return r ? puzzleSkills(r.track, r.topic) : []; }
  if (kind === "design") { const p = content.design.find((x) => x.id === ref.split(":")[0]); return designSkills(p?.type); }
  if (kind === "coding") { const p = content.coding.find((x) => x.id === ref); return p ? codingSkills(p as never) : []; }
  if (kind === "followup") { const i = ref.indexOf(":"); return gradeSkills(ref.slice(0, i), ref.slice(i + 1)); }
  if (kind === "aispec") return ["ai.context", "ai.agents"];
  if (kind === "aicompare") return ["ai.verification", "comm.explain"];
  if (kind === "aiuse") return ["ai.context", "ai.verification", "ai.agents"];
  if (kind === "repo") { const r = repos.find((x) => x.id === ref); return r ? [...repoSkills(r), "comm.explain"] : []; }
  if (kind === "ladder") { const l = ladder.find((x) => x.id === ref); return l ? ladderSkills(l) : []; }
  return KIND_SKILLS[kind] ?? [];
}

/* ---------------- proficiency ---------------- */
type Row = { skill_id: string; mode: string; kind: Kind; item: string; score: number; unseen: number; at: number };
export const LEVELS = ["Unfamiliar", "Recognises", "Can explain", "Applies with help", "Applies independently", "Under pressure", "Unfamiliar variations & defends"];

function levelFor(rows: Row[], now: number) {
  const ok = (r: Row, min = 0.7) => r.score >= min;
  const recall = rows.filter((r) => r.kind === "recall").slice(-20);
  const recallAcc = recall.length ? recall.reduce((s, r) => s + r.score, 0) / recall.length : 0;
  const explain = rows.filter((r) => (r.kind === "explain" || r.kind === "defend") && ok(r));
  const applied = rows.filter((r) => ["scaffold", "apply", "solo", "pressure"].includes(r.kind) && ok(r, r.kind === "scaffold" ? 0.8 : 0.99));
  const solo = rows.filter((r) => (r.kind === "solo") && ok(r, 0.99));
  const soloItems = new Set(solo.map((r) => r.item.replace(/#review$/, "")));
  const pressure = rows.filter((r) => r.kind === "pressure" && ok(r));
  const defend = rows.filter((r) => r.kind === "defend" && ok(r));
  const unseenSolo = solo.some((r) => r.unseen);

  const reached: { level: number; at: number; why: string }[] = [{ level: 0, at: 0, why: "No evidence yet" }];
  const last = (xs: Row[]) => Math.max(0, ...xs.map((x) => x.at));
  if (recall.length >= 3 && recallAcc >= 0.6) reached.push({ level: 1, at: last(recall), why: `${Math.round(recallAcc * 100)}% on recent recall questions` });
  if (explain.length) reached.push({ level: 2, at: last(explain), why: "A reviewed explanation scored 7+/10" });
  if (applied.length) reached.push({ level: 3, at: last(applied), why: "Solved with structure, hints or several tries" });
  if (soloItems.size >= 2) reached.push({ level: 4, at: last(solo), why: `${soloItems.size} different items solved independently` });
  if (soloItems.size >= 2 && pressure.length) reached.push({ level: 5, at: last(pressure), why: "Performed well inside a timed mock" });
  if (soloItems.size >= 2 && pressure.length && defend.length && unseenSolo) reached.push({ level: 6, at: Math.max(last(defend), last(pressure)), why: "First-attempt success, under pressure, and defended follow-ups" });
  const top = reached.reduce((a, b) => (b.level > a.level ? b : a));

  // Decay: proof older than 45 days counts one level lower per 45 days (min: the level below it).
  const ageDays = top.at ? (now - top.at) / DAY : 0;
  const decayed = top.level > 0 && ageDays > 45 ? Math.max(top.level - Math.floor(ageDays / 45), Math.max(0, top.level - 2)) : top.level;
  const evidence = rows.length;
  const confidence = evidence >= 12 ? "high" : evidence >= 4 ? "medium" : evidence > 0 ? "low" : "none";
  const lastAt = rows.length ? rows[rows.length - 1].at : null;
  // Reassess sooner for low levels, later for strong ones; overdue if no recent proof.
  const reassessAt = top.at ? top.at + (14 + top.level * 7) * DAY : null;
  return {
    level: decayed, peak: top.level, why: top.why, confidence, evidence, lastAt,
    recallAccuracy: recall.length ? Math.round(recallAcc * 100) : null,
    reassessAt, reassessDue: !!reassessAt && reassessAt <= now,
    next: nextStep(top.level, { recall: recall.length, explain: explain.length, applied: applied.length, solo: soloItems.size, pressure: pressure.length, defend: defend.length, unseenSolo }),
  };
}

/** What stands between you and the next level, in plain words. */
function nextStep(level: number, c: { recall: number; explain: number; applied: number; solo: number; pressure: number; defend: number; unseenSolo: boolean }) {
  if (level < 1) return "Answer a few recall questions to show you recognise the concept.";
  if (level < 2) return "Explain it in your own words and get a 7+/10 review.";
  if (level < 3) return "Solve a practical exercise on it (hints allowed).";
  if (level < 4) return `Solve ${Math.max(1, 2 - c.solo)} more exercise${2 - c.solo > 1 ? "s" : ""} on your own, first try, no hints.`;
  if (level < 5) return "Show it under time pressure: a mock interview or timed exercise.";
  if (level < 6) return [!c.unseenSolo && "solve an unseen variation first try", !c.defend && "defend your answer through interviewer follow-ups"].filter(Boolean).join(" and ").replace(/^./, (x) => x.toUpperCase()) + ".";
  return "Top level. Keep it fresh with periodic reassessment.";
}

export function proficiency(u: number) {
  ingest(u);
  const now = Date.now();
  const rows = db.prepare("SELECT skill_id, mode, kind, item, score, unseen, at FROM evidence WHERE user_id = ? ORDER BY at").all(u) as Row[];
  const byKey = new Map<string, Row[]>();
  for (const r of rows) { const k = `${r.skill_id}|${r.mode}`; (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(r); }
  const contentSkills = skillsWithContent();
  const recallSkills = new Set(Object.values(CHAPTER_SKILLS).flat());
  const skills = SKILLS.map((s) => {
    const ind = levelFor(byKey.get(`${s.id}|independent`) ?? [], now);
    // Skills with no recall questions start by doing, not by quizzing.
    if (ind.level === 0 && !recallSkills.has(s.id)) ind.next = "Solve one of its exercises (hints are fine) to get started.";
    const ai = levelFor(byKey.get(`${s.id}|ai`) ?? [], now);
    return { id: s.id, name: s.name, competency: s.competency, prereqs: s.prereqs ?? [], hasContent: contentSkills.has(s.id), independent: ind, ai };
  });
  const comps = COMPETENCIES.map((c) => {
    const mine = skills.filter((s) => s.competency === c.id && s.hasContent);
    const avg = (f: (s: (typeof skills)[number]) => number) => (mine.length ? Math.round((mine.reduce((a, s) => a + f(s), 0) / mine.length) * 10) / 10 : null);
    const ev = skills.filter((s) => s.competency === c.id).reduce((a, s) => a + s.independent.evidence, 0);
    return { id: c.id, name: c.name, independent: avg((s) => s.independent.level), ai: avg((s) => s.ai.level), skills: mine.length, totalSkills: skills.filter((s) => s.competency === c.id).length, evidence: ev };
  });
  snapshot(u, comps);
  return { levels: LEVELS, competencies: comps, skills, allocation: allocation(u, rows), forecast: forecast(u), interviews: interviews(u), aiEvidence: rows.filter((r) => r.mode === "ai").length };
}

/** Which skills currently have exercises/questions mapped to them. */
let contentCache: Set<string> | null = null;
function skillsWithContent() {
  if (contentCache) return contentCache;
  const s = new Set<string>();
  Object.values(CHAPTER_SKILLS).flat().forEach((x) => s.add(x));
  for (const r of safeAll<{ topic: string }>("SELECT DISTINCT topic FROM java_challenges")) javaSkills(r.topic).forEach((x) => s.add(x));
  for (const r of safeAll<{ track: string; topic: string }>("SELECT DISTINCT track, topic FROM puzzles")) puzzleSkills(r.track, r.topic).forEach((x) => s.add(x));
  content.coding.forEach((p) => codingSkills(p as never).forEach((x) => s.add(x)));
  content.design.forEach((p) => designSkills(p.type).forEach((x) => s.add(x)));
  practical.forEach((p) => practicalSkills(p.kind).forEach((x) => s.add(x)));
  Object.values(KIND_SKILLS).flat().forEach((x) => s.add(x));
  s.add("comm.explain");
  ladder.forEach((l) => ladderSkills(l).forEach((x) => s.add(x)));
  prs.forEach((p) => prSkills(p).forEach((x) => s.add(x)));
  repos.forEach((r) => repoSkills(r).forEach((x) => s.add(x)));
  if (aiContent.verify.length) { s.add("ai.verification"); s.add("test.design"); }
  if (aiContent.specs.length) { s.add("ai.context"); s.add("ai.agents"); }
  contentCache = s;
  return s;
}

/* ---------------- allocation: target vs what you actually practised ---------------- */
export function targetAllocation(u: number): Record<CompetencyId, number> {
  const r = db.prepare("SELECT allocations FROM users WHERE id = ?").get(u) as { allocations: string | null };
  const def = Object.fromEntries(COMPETENCIES.map((c) => [c.id, c.allocation])) as Record<CompetencyId, number>;
  try { return { ...def, ...(r.allocations ? JSON.parse(r.allocations) : {}) }; } catch { return def; }
}
function allocation(u: number, rows: Row[]) {
  const since = Date.now() - 7 * DAY;
  const recent = rows.filter((r) => r.at >= since);
  const items = new Map<string, Set<string>>();
  for (const r of recent) { const c = SKILL.get(r.skill_id)!.competency; (items.get(c) ?? items.set(c, new Set()).get(c)!).add(`${r.item}|${r.kind}`); }
  const total = [...items.values()].reduce((a, s) => a + s.size, 0);
  const target = targetAllocation(u);
  return {
    basis: "Share of distinct exercises practised in the last 7 days (time per exercise isn't measured yet)",
    total,
    rows: COMPETENCIES.map((c) => ({ id: c.id, name: c.name, target: target[c.id], actual: total ? Math.round(((items.get(c.id)?.size ?? 0) / total) * 100) : 0 })),
  };
}

/* ---------------- trend & forecast (honest about uncertainty) ---------------- */
function snapshot(u: number, comps: { id: string; independent: number | null }[]) {
  const overall = comps.filter((c) => c.independent != null);
  const avg = overall.length ? overall.reduce((a, c) => a + (c.independent ?? 0), 0) / overall.length : 0;
  db.prepare("INSERT INTO proficiency_snapshots (user_id, day, data) VALUES (?, ?, ?) ON CONFLICT(user_id, day) DO UPDATE SET data = excluded.data")
    .run(u, localDay(), JSON.stringify({ avg: Math.round(avg * 100) / 100, comps: Object.fromEntries(comps.map((c) => [c.id, c.independent])) }));
}
function forecast(u: number) {
  const rows = (db.prepare("SELECT day, data FROM proficiency_snapshots WHERE user_id = ? ORDER BY day").all(u) as { day: string; data: string }[])
    .map((r) => ({ t: new Date(r.day + "T12:00:00").getTime(), avg: (JSON.parse(r.data) as { avg: number }).avg }));
  const user = db.prepare("SELECT interview_date, prep_start FROM users WHERE id = ?").get(u) as { interview_date: string | null; prep_start: string | null };
  const start = user.prep_start ? new Date(user.prep_start + "T00:00:00").getTime() : rows[0]?.t ?? Date.now();
  const end = user.interview_date ? new Date(user.interview_date + "T12:00:00").getTime() : start + 182 * DAY;
  const spanDays = rows.length ? (rows[rows.length - 1].t - rows[0].t) / DAY : 0;
  const history = rows.slice(-90).map((r) => ({ day: localDay(r.t), avg: r.avg }));
  if (rows.length < 3 || spanDays < 14) return { ready: false, reason: `Needs at least 2 weeks of history (have ${Math.floor(spanDays)} day${Math.floor(spanDays) === 1 ? "" : "s"}).`, history, endDay: localDay(end) };
  // Least-squares line over the last 60 days; uncertainty from residual spread and distance into the future.
  const recent = rows.filter((r) => r.t >= rows[rows.length - 1].t - 60 * DAY);
  const n = recent.length, mx = recent.reduce((a, r) => a + r.t, 0) / n, my = recent.reduce((a, r) => a + r.avg, 0) / n;
  const sxx = recent.reduce((a, r) => a + (r.t - mx) ** 2, 0) || 1;
  const slope = recent.reduce((a, r) => a + (r.t - mx) * (r.avg - my), 0) / sxx;
  const resid = Math.sqrt(recent.reduce((a, r) => a + (r.avg - (my + slope * (r.t - mx))) ** 2, 0) / Math.max(1, n - 2));
  const at = (t: number) => my + slope * (t - mx);
  const ahead = Math.max(0, (end - Date.now()) / DAY);
  const spread = Math.min(2, resid * 2 + 0.15 + (ahead / 182) * 0.6);
  const mid = Math.max(0, Math.min(6, at(end)));
  return { ready: true, endDay: localDay(end), perWeek: Math.round(slope * 7 * DAY * 100) / 100, projected: Math.round(mid * 10) / 10,
    low: Math.round(Math.max(0, mid - spread) * 10) / 10, high: Math.round(Math.min(6, mid + spread) * 10) / 10, history,
    note: "Straight-line projection of your average independent level; the range widens the further ahead it looks. Treat it as a direction, not a promise." };
}
function interviews(u: number) {
  return safeAll<{ finished_at: number; total: number }>("SELECT finished_at, total FROM mock_sessions WHERE user_id = ? AND finished_at IS NOT NULL ORDER BY finished_at", u)
    .map((m) => ({ day: localDay(m.finished_at), score: m.total }));
}

export const prof = Router();
prof.get("/proficiency", (req, res) => res.json(proficiency(req.userId!)));
prof.put("/me/allocations", (req, res) => {
  const b = req.body?.allocations as Record<string, unknown> | undefined;
  if (!b || typeof b !== "object") throw new HttpError(400, "allocations required");
  const clean: Record<string, number> = {};
  for (const c of COMPETENCIES) { const v = Number(b[c.id]); if (!(v >= 0 && v <= 100)) throw new HttpError(400, `${c.name}: 0-100`); clean[c.id] = Math.round(v); }
  const sum = Object.values(clean).reduce((a, x) => a + x, 0);
  if (sum !== 100) throw new HttpError(400, `Allocations must add up to 100 (now ${sum})`);
  db.prepare("UPDATE users SET allocations = ? WHERE id = ?").run(JSON.stringify(clean), req.userId);
  res.json({ allocations: clean });
});
