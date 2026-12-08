import { Router } from "express";
import { db } from "../db.js";
import { HttpError } from "../http.js";
import { addXP, dueCount, localDay } from "../progress.js";
import { javaDueCount } from "./java.js";
import { computeReadiness } from "./readiness.js";
import { content } from "./prep.js";
import { getPuzzle } from "./puzzles.js";
import { nextInterview } from "./career.js";
import { codingDue } from "./prep.js";
import { chapterLocks } from "./study.js";
import { proficiency } from "./proficiency.js";
import { allItems } from "./practise.js";

/* ============================================================
   Interview date, daily plan, readiness history, mock interviews.
   ============================================================ */

const cols = (db.prepare("PRAGMA table_info(users)").all() as { name: string }[]).map((c) => c.name);
if (!cols.includes("interview_date")) db.exec("ALTER TABLE users ADD COLUMN interview_date TEXT");
if (!cols.includes("reminder_hour")) db.exec("ALTER TABLE users ADD COLUMN reminder_hour INTEGER NOT NULL DEFAULT 19");
db.exec(`
CREATE TABLE IF NOT EXISTS readiness_snapshots (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL, overall INTEGER NOT NULL, areas TEXT NOT NULL,
  PRIMARY KEY (user_id, day)
);
CREATE TABLE IF NOT EXISTS mock_sessions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, finished_at INTEGER,
  items TEXT NOT NULL, scores TEXT, total INTEGER
);
`);

export const plan = Router();
const DAY = 86400000;

/** Save today's readiness so the trend has one point per day (latest value wins). */
export function snapshot(u: number) {
  const r = computeReadiness(u);
  db.prepare(`INSERT INTO readiness_snapshots (user_id, day, overall, areas) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, day) DO UPDATE SET overall = excluded.overall, areas = excluded.areas`)
    .run(u, localDay(), r.overall, JSON.stringify(Object.fromEntries(r.areas.map((a) => [a.id, a.score]))));
  return r;
}

plan.get("/readiness/history", (req, res) => {
  snapshot(req.userId!);
  const rows = db.prepare("SELECT day, overall, areas FROM readiness_snapshots WHERE user_id = ? ORDER BY day DESC LIMIT 90").all(req.userId) as { day: string; overall: number; areas: string }[];
  res.json(rows.reverse().map((r) => ({ day: r.day, overall: r.overall, areas: JSON.parse(r.areas) as Record<string, number> })));
});

/* ---------- interview date ---------- */
plan.get("/me/interview", (req, res) => {
  const r = db.prepare("SELECT interview_date, reminder_hour FROM users WHERE id = ?").get(req.userId) as { interview_date: string | null; reminder_hour: number };
  res.json({ date: r.interview_date, reminderHour: r.reminder_hour });
});
plan.put("/me/interview", (req, res) => {
  const date = req.body?.date ? String(req.body.date) : null;
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "Date must be YYYY-MM-DD");
  const hour = req.body?.reminderHour == null ? null : Number(req.body.reminderHour);
  if (hour != null && !(hour >= 0 && hour <= 23)) throw new HttpError(400, "Reminder hour must be 0-23");
  db.prepare("UPDATE users SET interview_date = ? WHERE id = ?").run(date, req.userId);
  if (hour != null) db.prepare("UPDATE users SET reminder_hour = ? WHERE id = ?").run(hour, req.userId);
  res.json({ ok: true });
});

/* ---------- daily plan ---------- */
type Task = { id: string; label: string; detail: string; to: string; done: boolean; progress: number; target: number };

function todayCounts(u: number) {
  const day = localDay();
  const one = (sql: string, ...p: (string | number)[]) => ((db.prepare(sql).get(u, ...p) as { n: number } | undefined)?.n ?? 0);
  return {
    reviews: one("SELECT COUNT(*) n FROM attempts WHERE user_id = ? AND day = ? AND mode = 'review'", day),
    quiz: (chs: number[]) => chs.length ? one(`SELECT COUNT(*) n FROM attempts a JOIN questions q ON q.id = a.question_id WHERE a.user_id = ? AND a.day = ? AND q.chapter_id IN (${chs.map(Number).join(",")})`, day) : 0,
    java: one("SELECT COUNT(*) n FROM java_attempts WHERE user_id = ? AND day = ?", day),
    puzzles: (track?: string) => one(`SELECT COUNT(*) n FROM puzzle_progress pp JOIN puzzles p ON p.id = pp.puzzle_id WHERE pp.user_id = ? AND pp.solved_day = ?${track ? " AND p.track = ?" : ""}`, ...(track ? [day, track] : [day])),
    design: one("SELECT COUNT(*) n FROM ai_grades WHERE user_id = ? AND day = ? AND kind = 'design'", day),
    coding: one("SELECT COUNT(*) n FROM coding_progress WHERE user_id = ? AND solved_day = ?", day),
    story: one("SELECT COUNT(*) n FROM ai_grades WHERE user_id = ? AND day = ? AND kind = 'story'", day),
    mongo: one("SELECT COUNT(*) n FROM mongo_progress WHERE user_id = ? AND solved_day = ?", day),
    mock: one("SELECT COUNT(*) n FROM mock_sessions WHERE user_id = ? AND finished_at >= ?", new Date(day + "T00:00:00").getTime()),
  };
}

const AREA_CHAPTERS: Record<string, number[]> = {
  fundamentals: [19, 20, 21, 22], consistency: [7, 9, 17], replication: [5, 14], sharding: [6, 15], distributed: [8, 10, 11, 12], storage: [3, 16], modeling: [1, 2, 4, 18], mongodb: [13],
};

export function buildPlan(u: number) {
  const user = db.prepare("SELECT interview_date FROM users WHERE id = ?").get(u) as { interview_date: string | null };
  const r = snapshot(u);
  const t = todayCounts(u);
  // Interview date: the one you set, otherwise the next round in your application tracker.
  const next = nextInterview(u);
  const when = user.interview_date ?? next?.at ?? null;
  const daysLeft = when ? Math.ceil((new Date(when + "T09:00:00").getTime() - Date.now()) / DAY) : null;
  const intensity = daysLeft == null ? "steady" : daysLeft <= 7 ? "final" : daysLeft <= 21 ? "push" : "steady";
  const tasks: Task[] = [];
  const add = (id: string, label: string, detail: string, to: string, progress: number, target: number) =>
    tasks.push({ id, label, detail, to, progress: Math.min(progress, target), target, done: progress >= target });

  const due = dueCount(u), jdue = javaDueCount(u);
  if (due > 0 || t.reviews > 0) add("review", "Clear your reviews", `${due} due now`, "/review", t.reviews, Math.max(1, Math.min(20, t.reviews + due)));
  if (jdue > 0) add("java-review", "Fix Java bugs you missed", `${jdue} due`, "/java/play?mode=review", t.java, Math.min(5, jdue));
  const cdue = codingDue(u);
  const cReviewed = (db.prepare("SELECT COUNT(*) n FROM coding_srs WHERE user_id = ? AND updated_at >= ?").get(u, new Date(localDay() + "T00:00:00").getTime()) as { n: number }).n;
  if (cdue > 0 || cReviewed > 0) add("code-review", "Re-solve coding problems from memory", `${cdue} due · keeps them from fading`, "/coding?due=1", cReviewed, Math.max(1, Math.min(3, cReviewed + cdue)));
  // An interview in the next two weeks gets its own prep task.
  if (next) {
    const d = Math.ceil((new Date(next.at + "T09:00:00").getTime() - Date.now()) / DAY);
    const co = content.companies.find((c) => c.name.toLowerCase() === next.company.toLowerCase() || c.id === next.company.toLowerCase());
    if (d >= 0 && d <= 14) add("interview-prep", `Prep for ${next.company} ${next.kind}`, d === 0 ? "Today. Good luck!" : `in ${d} day${d === 1 ? "" : "s"}`, co ? `/companies/${co.id}` : "/applications", 0, 1);
  }

  const nFocus = intensity === "final" ? 2 : 3;
  // Only suggest what you can actually open: skip locked chapters.
  const locks = chapterLocks(u);
  const open = (chs: number[]) => chs.filter((c) => !locks.get(c)?.locked);
  // The chapter you're working to unlock (first open book chapter under 80%) is always on the plan.
  const chs = db.prepare("SELECT c.id, c.tag, c.title FROM chapters c ORDER BY c.position").all() as { id: number; tag: string | null; title: string }[];
  const byCh = new Map((db.prepare(`SELECT q.chapter_id ch, COUNT(*) n, COALESCE(SUM(MIN(COALESCE(s.box,0),3)),0) pts FROM questions q
    LEFT JOIN question_srs s ON s.question_id = q.id AND s.user_id = ? GROUP BY q.chapter_id`).all(u) as { ch: number; n: number; pts: number }[]).map((x) => [x.ch, Math.round((x.pts / (x.n * 3)) * 100)]));
  const current = chs.find((c) => !c.tag && !locks.get(c.id)?.locked && (byCh.get(c.id) ?? 0) < 80);
  const chapterTasks = new Set<number>();
  if (current) {
    const nextLocked = chs.find((c) => !c.tag && locks.get(c.id)?.locked);
    add(`unlock-${current.id}`, `Ch ${current.id}: ${current.title}`, `${byCh.get(current.id) ?? 0}% → 80%${nextLocked ? ` unlocks Ch ${nextLocked.id}` : ""}`, `/chapter/${current.id}`, t.quiz([current.id]), 10);
    chapterTasks.add(current.id);
  }
  // Focus: the skills that most need work, chosen from real evidence (proficiency levels),
  // weighted by how far each competency is behind your target study split, with prerequisites respected
  // and competencies interleaved so a day is never three of the same thing.
  void open; void chapterTasks;
  const prof = proficiency(u);
  const levelOf = new Map(prof.skills.map((x) => [x.id, x.independent.level]));
  const deficit = new Map(prof.allocation.rows.map((x) => [x.id, x.target - x.actual]));
  const evToday = new Map((db.prepare("SELECT skill_id, COUNT(*) n FROM evidence WHERE user_id = ? AND at >= ? GROUP BY skill_id").all(u, new Date(localDay() + "T00:00:00").getTime()) as { skill_id: string; n: number }[]).map((x) => [x.skill_id, x.n]));
  const items = allItems(u);
  const candidates = prof.skills
    .filter((x) => x.hasContent && x.independent.level < 6)
    .filter((x) => x.prereqs.every((pr) => (levelOf.get(pr) ?? 0) >= 1 || !prof.skills.find((y) => y.id === pr)?.hasContent))
    .map((x) => ({ x, score: (6 - x.independent.level) + Math.max(0, deficit.get(x.competency) ?? 0) / 8 + (x.independent.reassessDue ? 2 : 0) + (x.independent.evidence > 0 ? 0.5 : 0) }))
    .sort((a, b) => b.score - a.score);
  const usedComp = new Set<string>(), usedTo = new Set(tasks.map((x) => x.to));
  let added = 0;
  for (const { x } of candidates) {
    if (added >= nFocus) break;
    if (usedComp.has(x.competency)) continue;
    // Below level 3 you need to apply it: prefer deep exercises; otherwise quick revision is fine.
    const pool = items.filter((i) => i.skills.includes(x.id) && !i.done && !usedTo.has(i.to));
    const pick = (x.independent.level >= 1 ? pool.find((i) => i.mode === "deep") : undefined) ?? pool.find((i) => i.mode === "quick") ?? pool[0];
    if (!pick) continue;
    add(`skill-${x.id}`, x.name, `Level ${x.independent.level} · ${pick.title}`, pick.to, evToday.get(x.id) ?? 0, 1);
    usedComp.add(x.competency); usedTo.add(pick.to); added++;
  }
  const lastMock = (db.prepare("SELECT MAX(finished_at) t FROM mock_sessions WHERE user_id = ?").get(u) as { t: number | null }).t;
  const mockEvery = intensity === "final" ? 2 : intensity === "push" ? 4 : 7;
  if (!lastMock || Date.now() - lastMock >= mockEvery * DAY || t.mock > 0) add("mock", "Mock interview", "45 minutes, timed", "/mock", t.mock, 1);

  const done = tasks.filter((x) => x.done).length;
  return { date: when, fromTracker: !user.interview_date && !!next, daysLeft, intensity, readiness: r.overall, band: r.band, tasks, done, total: tasks.length };
}
plan.get("/plan", (req, res) => res.json(buildPlan(req.userId!)));

/* ---------- mock interview ---------- */
type MockItem = { kind: "card" | "puzzle" | "design" | "story"; id: string; title: string; question: string; minutes: number };
const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];

function composeMock(u: number): MockItem[] {
  const r = computeReadiness(u);
  const items: MockItem[] = [];
  // 1) theory: a card from a weak DDIA chapter that is unlocked/started (fallback: any chapter 1-9)
  const locks = chapterLocks(u);
  const openChs = (db.prepare("SELECT id FROM chapters").all() as { id: number }[]).map((c) => c.id).filter((id) => !locks.get(id)?.locked);
  const weakCh = r.focus.flatMap((f) => AREA_CHAPTERS[f.id] ?? []).filter((c) => openChs.includes(c));
  const ch = weakCh[0] ?? pick(openChs.length ? openChs : [1]);
  const card = db.prepare("SELECT k.id, k.title, c.title chapter FROM cards k JOIN chapters c ON c.id = k.chapter_id WHERE k.chapter_id = ? ORDER BY RANDOM() LIMIT 1").get(ch) as { id: number; title: string; chapter: string } | undefined;
  if (card) items.push({ kind: "card", id: String(card.id), title: card.title, question: `Explain "${card.title}" (${card.chapter}) as you would to an interviewer.`, minutes: 8 });
  // 2) theory puzzle: concurrency / resilience / distributed
  const tp = db.prepare("SELECT id FROM puzzles ORDER BY RANDOM()").all() as { id: string }[];
  const theory = tp.map((x) => getPuzzle(x.id)).find((p) => p.kind === "theory");
  if (theory) items.push({ kind: "puzzle", id: theory.id, title: theory.title, question: `${theory.prompt}\n\n${(theory as { question?: string }).question ?? ""}`.trim(), minutes: 8 });
  // 3) system design section (architecture or failures)
  if (content.design.length) {
    const p = pick(content.design);
    const s = p.sections.find((x) => x.key === pick(["architecture", "failures", "scale"])) ?? p.sections[0];
    items.push({ kind: "design", id: `${p.id}:${s.key}`, title: `${p.title}: ${s.title}`, question: `${p.brief}\n\nConstraints: ${p.constraints.join("; ")}\n\n${s.prompt}`, minutes: 17 });
  }
  // 4) behavioural
  if (content.behavioral.questions.length) {
    const q = pick(content.behavioral.questions.filter((x) => x.level === "senior").concat(content.behavioral.questions).slice(0, 40));
    items.push({ kind: "story", id: q.id, title: "Behavioural", question: `${q.text}\n\nAnswer with a STAR story: situation, task, what YOU did, and the measurable result.`, minutes: 10 });
  }
  return items;
}

plan.post("/mock/start", (req, res) => {
  const u = req.userId!;
  const open = db.prepare("SELECT id FROM mock_sessions WHERE user_id = ? AND finished_at IS NULL AND ends_at > ?").get(u, Date.now()) as { id: number } | undefined;
  if (open) return res.json(mockOut(open.id, u));
  const items = composeMock(u);
  const mins = items.reduce((s, i) => s + i.minutes, 0);
  const now = Date.now();
  const r = db.prepare("INSERT INTO mock_sessions (user_id, started_at, ends_at, items) VALUES (?, ?, ?, ?)").run(u, now, now + mins * 60000, JSON.stringify(items));
  res.json(mockOut(Number(r.lastInsertRowid), u));
});

function mockScores(u: number, started: number, items: MockItem[]) {
  return items.map((i) => (db.prepare("SELECT MAX(score) s FROM ai_grades WHERE user_id = ? AND kind = ? AND ref_id = ? AND created_at >= ?").get(u, i.kind, i.id, started) as { s: number | null }).s);
}
function mockOut(id: number, u: number) {
  const m = db.prepare("SELECT * FROM mock_sessions WHERE id = ? AND user_id = ?").get(id, u) as { id: number; started_at: number; ends_at: number; finished_at: number | null; items: string; scores: string | null; total: number | null } | undefined;
  if (!m) throw new HttpError(404, "No such mock");
  const items = JSON.parse(m.items) as MockItem[];
  const scores = m.scores ? (JSON.parse(m.scores) as (number | null)[]) : mockScores(u, m.started_at, items);
  return { id: m.id, startedAt: m.started_at, endsAt: m.ends_at, finishedAt: m.finished_at, items, scores, total: m.total };
}
plan.get("/mock/:id", (req, res) => res.json(mockOut(Number(req.params.id), req.userId!)));
plan.post("/mock/:id/finish", (req, res) => {
  const u = req.userId!;
  const m = mockOut(Number(req.params.id), u);
  if (m.finishedAt) return res.json(m);
  const scores = mockScores(u, m.startedAt, m.items);
  const total = Math.round((scores.reduce<number>((s, x) => s + (x ?? 0), 0) / Math.max(1, scores.length)) * 10);
  const now = Date.now();
  db.prepare("UPDATE mock_sessions SET finished_at = ?, scores = ?, total = ? WHERE id = ?").run(now, JSON.stringify(scores), total, m.id);
  addXP(u, 25 + Math.round(total / 4), "mock");
  res.json({ ...mockOut(m.id, u), overtime: now > m.endsAt });
});
plan.get("/mock", (req, res) => {
  const rows = db.prepare("SELECT id, started_at, finished_at, total FROM mock_sessions WHERE user_id = ? AND finished_at IS NOT NULL ORDER BY id DESC LIMIT 20").all(req.userId) as { id: number; started_at: number; finished_at: number; total: number }[];
  const open = db.prepare("SELECT id, ends_at FROM mock_sessions WHERE user_id = ? AND finished_at IS NULL AND ends_at > ? ORDER BY id DESC LIMIT 1").get(req.userId, Date.now() - 3 * 3600000) as { id: number; ends_at: number } | undefined;
  res.json({ history: rows.map((r) => ({ id: r.id, startedAt: r.started_at, finishedAt: r.finished_at, total: r.total })), open: open ?? null });
});

/* ---------- warm-up: one quick question on Home to get going ---------- */
import { schedule as srsSchedule } from "../progress.js";

plan.get("/warmup", (req, res) => {
  const u = req.userId!;
  const locks = chapterLocks(u);
  const open = [...locks.entries()].filter(([, l]) => !l.locked).map(([id]) => id);
  if (!open.length) return res.json(null);
  const inOpen = `q.chapter_id IN (${open.map(Number).join(",")})`;
  const skip = String(req.query.skip ?? "").split(",").map(Number).filter(Boolean);
  const notSkipped = skip.length ? ` AND q.id NOT IN (${skip.join(",")})` : "";
  // due first, then never-seen, then anything in an unlocked chapter
  const q = (db.prepare(`SELECT q.id, q.prompt, q.options, c.title chapter, c.tag, c.id cid FROM questions q JOIN chapters c ON c.id = q.chapter_id
      JOIN question_srs s ON s.question_id = q.id AND s.user_id = ? WHERE ${inOpen} AND s.due_at <= ?${notSkipped} ORDER BY RANDOM() LIMIT 1`).get(u, Date.now())
    ?? db.prepare(`SELECT q.id, q.prompt, q.options, c.title chapter, c.tag, c.id cid FROM questions q JOIN chapters c ON c.id = q.chapter_id
      WHERE ${inOpen} AND q.boss = 0${notSkipped} AND NOT EXISTS (SELECT 1 FROM question_srs s WHERE s.user_id = ? AND s.question_id = q.id) ORDER BY RANDOM() LIMIT 1`).get(u)
    ?? db.prepare(`SELECT q.id, q.prompt, q.options, c.title chapter, c.tag, c.id cid FROM questions q JOIN chapters c ON c.id = q.chapter_id WHERE ${inOpen}${notSkipped} ORDER BY RANDOM() LIMIT 1`).get()) as
    { id: number; prompt: string; options: string; chapter: string; tag: string | null; cid: number } | undefined;
  if (!q) return res.json(null);
  const today = (db.prepare("SELECT COUNT(*) n FROM attempts WHERE user_id = ? AND day = ? AND mode = 'warmup'").get(u, localDay()) as { n: number }).n;
  res.json({ id: q.id, prompt: q.prompt, options: JSON.parse(q.options), chapter: q.tag ?? `Ch ${q.cid}`, chapterTitle: q.chapter, answeredToday: today });
});
plan.post("/warmup/:id", (req, res) => {
  const u = req.userId!;
  const q = db.prepare("SELECT id, answer, explanation, chapter_id FROM questions WHERE id = ?").get(Number(req.params.id)) as { id: number; answer: number; explanation: string; chapter_id: number } | undefined;
  if (!q) throw new HttpError(404, "No such question");
  if (chapterLocks(u).get(q.chapter_id)?.locked) throw new HttpError(403, "That chapter is locked");
  const correct = Number(req.body?.choice) === q.answer;
  srsSchedule(u, q.id, correct, "warmup");
  const xp = correct ? 5 : 1;
  const badges = addXP(u, xp, "warmup");
  res.json({ correct, answer: q.answer, explanation: q.explanation, xp, newBadges: badges.map((b) => ({ id: b, label: b })) });
});
