import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

// Deliberately buggy practical code can leave rejected promises behind; they are not test failures.
process.on("unhandledRejection", () => {});

// Isolated database for every run.
process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ddia-test-")), "t.sqlite");

const { db, seedContent } = await import("../src/db.js");
const { levelInfo, schedule, masteryByChapter } = await import("../src/progress.js");
const { content, loadPrep, sameResult } = await import("../src/routes/prep.js");
const { chapterLocks } = await import("../src/routes/study.js");
const { computeReadiness } = await import("../src/routes/readiness.js");
const { buildPlan } = await import("../src/routes/plan.js");
const { summary: commit } = await import("../src/routes/accountability.js");
const { practical, loadPractical } = await import("../src/routes/prep.js");
const { Aggregator, Query } = await import("mingo");

seedContent(); loadPrep(); loadPractical();
const newUser = (name: string) => Number(db.prepare("INSERT INTO users (username, pw_hash) VALUES (?, 'x')").run(name).lastInsertRowid);

test("levels grow by 35% per level", () => {
  assert.deepEqual(levelInfo(0), { level: 1, into: 0, need: 100 });
  assert.equal(levelInfo(100).level, 2);
  assert.equal(levelInfo(100).need, 135);
});

test("spaced repetition: correct answers climb boxes, a miss resets", () => {
  const u = newUser("srs");
  const q = (db.prepare("SELECT id FROM questions LIMIT 1").get() as { id: number }).id;
  schedule(u, q, true, "quiz"); schedule(u, q, true, "quiz");
  assert.equal((db.prepare("SELECT box FROM question_srs WHERE user_id = ? AND question_id = ?").get(u, q) as { box: number }).box, 2);
  schedule(u, q, false, "quiz");
  assert.equal((db.prepare("SELECT box FROM question_srs WHERE user_id = ? AND question_id = ?").get(u, q) as { box: number }).box, 0);
});

test("chapter locks: only the first chapter of each track is open for a new user", () => {
  const u = newUser("locks");
  const locks = chapterLocks(u);
  assert.equal(locks.get(1)?.locked, false);
  assert.equal(locks.get(2)?.locked, true);
  assert.equal(locks.get(13)?.locked, false, "MongoDB track starts unlocked");
});

test("chapter locks: 80% mastery on a chapter unlocks the next", () => {
  const u = newUser("unlock");
  const now = Date.now();
  for (const { id } of db.prepare("SELECT id FROM questions WHERE chapter_id = 1").all() as { id: number }[])
    db.prepare("INSERT INTO question_srs (user_id, question_id, box, due_at, reps, lapses, updated_at) VALUES (?, ?, 3, ?, 3, 0, ?)").run(u, id, now, now);
  assert.equal(masteryByChapter(u).get(1), 100);
  assert.equal(chapterLocks(u).get(2)?.locked, false);
});

test("readiness: a new user is 0 and 'Not started'", () => {
  const r = computeReadiness(newUser("fresh"));
  assert.equal(r.overall, 0);
  assert.equal(r.band, "Not started");
  for (const id of ["design", "coding", "behavioral"]) assert.ok(r.areas.some((a) => a.id === id), `area ${id}`);
});

test("readiness: evidence raises the right area and respects the weakest-area cap", () => {
  const u = newUser("evidence");
  const now = Date.now(), day = new Date().toISOString().slice(0, 10);
  for (const { id } of db.prepare("SELECT id FROM questions WHERE chapter_id IN (5, 14)").all() as { id: number }[]) {
    db.prepare("INSERT INTO question_srs (user_id, question_id, box, due_at, reps, lapses, updated_at) VALUES (?, ?, 3, ?, 3, 0, ?)").run(u, id, now, now);
    db.prepare("INSERT INTO attempts (user_id, question_id, correct, mode, day, created_at) VALUES (?, ?, 1, 'quiz', ?, ?)").run(u, id, day, now);
  }
  const r = computeReadiness(u);
  const rep = r.areas.find((a) => a.id === "replication")!;
  assert.ok(rep.score >= 50, `replication ${rep.score}`);
  assert.equal(r.areas.find((a) => a.id === "sharding")!.score, 0);
  assert.ok(r.overall <= 20, "capped near the weakest core area");
  assert.ok(r.uncapped >= r.overall);
});

test("readiness: company weights change the overall", () => {
  const u = newUser("company");
  const now = Date.now();
  for (const { id } of db.prepare("SELECT id FROM questions WHERE chapter_id IN (5, 6, 7, 9)").all() as { id: number }[])
    db.prepare("INSERT INTO question_srs (user_id, question_id, box, due_at, reps, lapses, updated_at) VALUES (?, ?, 3, ?, 3, 0, ?)").run(u, id, now, now);
  const ids = content.companies.map((c) => c.id);
  assert.ok(ids.includes("mongodb") && ids.includes("microsoft") && ids.includes("stripe"), ids.join());
  const m = computeReadiness(u, "mongodb"), s = computeReadiness(u, "stripe");
  const w = (r: typeof m, id: string) => r.areas.find((a) => a.id === id)!.weight;
  assert.equal(w(m, "mongodb"), content.companies.find((c) => c.id === "mongodb")!.weights.mongodb);
  assert.equal(w(s, "mongodb"), content.companies.find((c) => c.id === "stripe")!.weights.mongodb);
  assert.notEqual(w(m, "mongodb"), w(s, "mongodb"));
});

test("plan: produces tasks and a countdown when an interview date is set", () => {
  const u = newUser("plan");
  const d = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
  db.prepare("UPDATE users SET interview_date = ? WHERE id = ?").run(d, u);
  const p = buildPlan(u);
  assert.ok(p.total >= 1);
  assert.ok(p.daysLeft! >= 9 && p.daysLeft! <= 11);
  assert.equal(p.intensity, "push");
});

test("content: every coding reference solution passes its tests", () => {
  assert.ok(content.coding.length >= 30, `coding ${content.coding.length}`);
  const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
  for (const p of content.coding) for (const t of p.tests) {
    const got = new Function(`${p.solution.js}\nreturn (${t.call});`)();
    assert.equal(canon(got), canon(t.expected), `${p.id} / ${t.name}`);
  }
});

test("content: every MongoDB lab solution produces its expected result", () => {
  const data = content.datasets as Record<string, Record<string, unknown>[]>;
  const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
  const opts = { collectionResolver: (n: string) => clone(data[n] ?? []) };
  for (const e of content.mongo) {
    if (e.kind === "choice") { assert.ok(e.options![e.answer!], e.id); continue; }
    const docs = clone(data[e.collection!]);
    let out: unknown[];
    if (e.kind === "aggregate") out = new Aggregator(e.solution as never[], opts).run(docs) as unknown[];
    else {
      const s = e.solution as { filter?: object; projection?: object | null; sort?: object | null; limit?: number | null };
      let c = new Query((s.filter ?? {}) as never, opts).find(docs as never[], (s.projection ?? undefined) as never);
      if (s.sort) c = c.sort(s.sort as never);
      if (s.limit) c = c.limit(s.limit);
      out = c.all() as unknown[];
    }
    assert.ok(sameResult(out, e.expected!, !!e.orderMatters), e.id);
  }
});

test("content: design prompts all have 7 sections with key points", () => {
  assert.ok(content.design.length >= 24);
  const KEYS: Record<string, string[]> = {
    system: ["requirements", "api", "data", "architecture", "scale", "failures", "tradeoffs"],
    ood: ["requirements", "entities", "relationships", "methods", "patterns", "concurrency"],
    api: ["resources", "endpoints", "requests", "pagination", "versioning", "security"],
  };
  for (const p of content.design) {
    assert.deepEqual(p.sections.map((s) => s.key), KEYS[p.type ?? "system"], p.id);
    for (const s of p.sections) assert.ok(s.keyPoints.length >= 3, `${p.id}:${s.key}`);
  }
});

test("accountability: kept vs missed planned days and the kept streak", () => {
  const u = newUser("commit");
  const DAY = 86400000;
  const day = (n: number) => { const d = new Date(Date.now() - n * DAY); const p = (x: number) => String(x).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
  db.prepare("UPDATE users SET study_days = ?, weekly_minutes = 700, commit_set_at = ? WHERE id = ?").run(JSON.stringify([0, 1, 2, 3, 4, 5, 6]), Date.now() - 10 * DAY, u);
  // 100 min/day target; kept yesterday and the day before, missed 3 days ago
  for (const [n, min] of [[1, 120], [2, 100], [3, 5]] as const) db.prepare("INSERT INTO activity (user_id, day, seconds) VALUES (?, ?, ?)").run(u, day(n), min * 60);
  const c = commit(u);
  assert.equal(c.perDay, 100);
  assert.equal(c.keptStreak, 2);
  assert.equal(c.days.find((d) => d.day === day(3))!.status, "missed");
  assert.ok(c.needsReflection, "a recent missed day asks for a reflection");
});

test("content: practical rounds - fixed files and solutions pass", async () => {
  const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
  const runAll = async (code: string, tests: { call: string; expected: unknown }[]) => {
    let ok = 0;
    for (const t of tests) { try { let g = new Function(`${code}
return (${t.call});`)(); if (g && typeof g.then === "function") g = await g; if (canon(g) === canon(t.expected)) ok++; } catch { /* fails */ } }
    return ok;
  };
  for (const p of practical) {
    if (p.kind === "bugsquash") {
      const join = (fs: { code: string }[]) => fs.map((f) => f.code).join("\n");
      assert.equal(await runAll(join(p.fixedFiles!), p.tests), p.tests.length, `${p.id} fixed`);
    } else {
      assert.equal(await runAll(`${p.fakeApi}\n${p.solution}`, p.tests), p.tests.length, `${p.id} solution`);
    }
  }
});

test("voice: delivery stats count pace and filler words", async () => {
  const { delivery, readSpoken } = await import("../src/delivery.js");
  assert.equal(readSpoken({ seconds: 1, words: 2 }), null);
  const text = "Um so basically you know the leader like replicates the oplog um to secondaries";
  const d = delivery(text, { seconds: 6, words: 14 });
  assert.equal(d.wpm, 140);
  assert.equal(d.fillers, 5);
  assert.equal(d.topFillers[0].word, "um");
  assert.ok(d.notes.some((n) => /filler/i.test(n)));
});

test("plan and readiness never send you to a locked chapter", () => {
  const u = newUser("locked-plan");
  const locks = chapterLocks(u);
  const locked = (to: string) => { const m = /^\/chapter\/(\d+)/.exec(to); return !!m && !!locks.get(Number(m[1]))?.locked; };
  const p = buildPlan(u);
  assert.ok(p.tasks.length > 0);
  for (const t of p.tasks) assert.ok(!locked(t.to), `plan task ${t.id} -> ${t.to}`);
  assert.ok(p.tasks.some((t) => t.id === "unlock-1"), "the chapter you are unlocking is on the plan");
  for (const a of computeReadiness(u).areas) assert.ok(!locked(a.action.to), `readiness ${a.id} -> ${a.action.to}`);
});

test("coding reviews: solving schedules a re-solve; passing pushes it out, failing brings it back", async () => {
  const { scheduleCoding, codingDue } = await import("../src/routes/prep.js");
  const u = newUser("code-srs");
  const s1 = scheduleCoding(u, "code-01", true);
  assert.equal(s1.box, 1);
  assert.equal(codingDue(u), 0, "not due until tomorrow");
  db.prepare("UPDATE coding_srs SET due_at = ? WHERE user_id = ?").run(Date.now() - 1000, u);
  assert.equal(codingDue(u), 1);
  const s2 = scheduleCoding(u, "code-01", true);
  assert.equal(s2.box, 2);
  assert.ok(s2.due - Date.now() > 2.5 * 86400000, "next review ~3 days out");
  const s3 = scheduleCoding(u, "code-01", false);
  assert.equal(s3.box, 1, "a failed re-solve resets");
});

test("roadmap: six months with targets, milestones and an honest status", async () => {
  const { roadmap } = await import("../src/routes/career.js");
  const u = newUser("roadmap");
  const r = roadmap(u);
  assert.equal(r.months.length, 6);
  assert.equal(r.totalWeeks, 24);
  assert.ok(r.months.every((m, i) => i === 0 || m.target > r.months[i - 1].target), "targets rise");
  assert.equal(r.current, 0);
  assert.ok(["ahead", "on track", "slightly behind", "behind"].includes(r.status));
  for (const m of r.months) for (const c of m.checks) assert.ok(c.have <= c.need && c.need > 0, `${m.title}: ${c.label}`);
  // Four weeks a month, numbered 1-24, each goal growing or holding from one week to the next.
  const weeks = r.months.flatMap((m) => m.weeks);
  assert.deepEqual(weeks.map((w) => w.n), Array.from({ length: 24 }, (_, i) => i + 1));
  const seen = new Map<string, number>();
  for (const w of weeks) for (const c of w.checks) { assert.ok(c.need >= (seen.get(c.label) ?? 0), `${c.label} shrinks in week ${w.n}`); seen.set(c.label, c.need); assert.ok(c.to.startsWith("/") && !c.to.includes("#"), c.to); }
  assert.equal(r.currentWeek, 0);
  assert.equal(r.thisWeek.n, 1);
  assert.equal(r.thisWeek.state, "now");
  assert.deepEqual(r.carried, []);
  // MongoDB goals only appear when that company pack is on.
  assert.ok(!weeks.some((w) => w.checks.some((c) => c.label.includes("MongoDB"))));
  db.prepare("UPDATE users SET target_companies = ? WHERE id = ?").run(JSON.stringify(["mongodb"]), u);
  assert.ok(roadmap(u).months.flatMap((m) => m.weeks).some((w) => w.checks.some((c) => c.label.includes("MongoDB"))));
});

test("roadmap: unfinished goals from past weeks carry into this week", async () => {
  const { roadmap } = await import("../src/routes/career.js");
  const u = newUser("roadmap-carry");
  const d = new Date(Date.now() - 23 * 86400000); const p = (x: number) => String(x).padStart(2, "0");
  db.prepare("UPDATE users SET prep_start = ? WHERE id = ?").run(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, u);
  const r = roadmap(u);
  assert.equal(r.thisWeek.n, 4);
  // Week 2's chapter goal is not repeated in week 4, so it carries over, once.
  const ch = r.carried.filter((c) => c.label === "DDIA Ch 1-2 at 80%");
  assert.equal(ch.length, 1);
  assert.equal(ch[0].need, 2);
  assert.equal(ch[0].to, "/chapter/1");
  assert.ok(!r.carried.some((c) => r.thisWeek.checks.some((t) => t.label === c.label)));
});

test("applications: the next interview round drives the plan countdown and a prep task", async () => {
  const { nextInterview } = await import("../src/routes/career.js");
  const u = newUser("apps");
  const now = Date.now();
  const app = Number(db.prepare("INSERT INTO applications (user_id, company, role, stage, created_at, updated_at) VALUES (?, 'Stripe', 'SWE', 'screen', ?, ?)").run(u, now, now).lastInsertRowid);
  const day = (n: number) => { const d = new Date(now + n * 86400000); const p = (x: number) => String(x).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
  db.prepare("INSERT INTO app_rounds (user_id, app_id, kind, at) VALUES (?, ?, 'Phone screen', ?)").run(u, app, day(5));
  assert.equal(nextInterview(u)?.company, "Stripe");
  const p = buildPlan(u);
  assert.ok(p.daysLeft! >= 4 && p.daysLeft! <= 6, `daysLeft ${p.daysLeft}`);
  assert.ok(p.tasks.some((t) => t.id === "interview-prep" && t.to === "/companies/stripe"));
});

test("content: estimation answers, deep dive and networking/OS chapters load", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const est = JSON.parse(fs.readFileSync(path.join(process.cwd(), "server/content/estimation.json"), "utf8"));
  assert.ok(est.drills.length >= 30);
  for (const d of est.drills) assert.ok(d.answer > 0 && d.tolerance >= 1.5 && d.steps.length >= 2, d.id);
  const dd = JSON.parse(fs.readFileSync(path.join(process.cwd(), "server/content/deepdive.json"), "utf8"));
  assert.equal(dd.sections.length, 8);
  for (const c of ["mongodb", "microsoft", "stripe"]) assert.ok(dd.companies[c].askThem.length >= 8, c);
  if (fs.existsSync(path.join(process.cwd(), "server/content/fundamentals.json"))) {
    const u = newUser("net-track");
    const locks = chapterLocks(u);
    assert.equal(locks.get(19)?.locked, false, "Networking I opens its own track");
    assert.equal(locks.get(21)?.locked, false, "OS I opens its own track");
    assert.equal(locks.get(20)?.locked, true, "Networking II waits for Networking I");
  }
});

test("proficiency: recall alone caps at level 1; levels follow real evidence", async () => {
  const { proficiency } = await import("../src/routes/proficiency.js");
  const u = newUser("prof");
  const now = Date.now(), day = new Date().toISOString().slice(0, 10);
  // 25 correct recall answers on replication (Ch 5)
  for (const { id } of db.prepare("SELECT id FROM questions WHERE chapter_id = 5 LIMIT 25").all() as { id: number }[])
    db.prepare("INSERT INTO attempts (user_id, question_id, correct, mode, day, created_at) VALUES (?, ?, 1, 'quiz', ?, ?)").run(u, id, day, now);
  let p = proficiency(u);
  const rep = () => p.skills.find((s) => s.id === "dist.replication")!.independent;
  assert.equal(rep().level, 1, "flashcards/quizzes never exceed level 1");
  // A reviewed explanation scoring 8/10 on a replication card → level 2
  const card = db.prepare("SELECT id FROM cards WHERE chapter_id = 5 LIMIT 1").get() as { id: number };
  db.prepare("INSERT INTO ai_grades (user_id, kind, ref_id, answer, score, result, day, created_at) VALUES (?, 'card', ?, 'x', 8, '{}', ?, ?)").run(u, String(card.id), day, now);
  p = proficiency(u);
  assert.equal(rep().level, 2);
  // Two DP problems solved first try, independently → dsa.dp level 4
  for (const pid of ["code-25", "code-26"]) db.prepare("INSERT INTO coding_progress (user_id, problem_id, attempts, best_passed, total, solved, first_try, updated_at) VALUES (?, ?, 1, 5, 5, 1, 1, ?)").run(u, pid, now);
  p = proficiency(u);
  const dp = p.skills.find((s) => s.id === "dsa.dp")!.independent;
  assert.ok(dp.level >= 4, `dp level ${dp.level} (${dp.why})`);
  assert.equal(p.skills.find((s) => s.id === "ai.agents")!.independent.level, 0, "no evidence → level 0, not a guess");
  assert.equal(p.aiEvidence, 0);
});

test("proficiency: ingesting twice never duplicates evidence", async () => {
  const { ingest } = await import("../src/routes/proficiency.js");
  const u = newUser("ingest");
  const q = db.prepare("SELECT id FROM questions LIMIT 3").all() as { id: number }[];
  for (const { id } of q) db.prepare("INSERT INTO attempts (user_id, question_id, correct, mode, day, created_at) VALUES (?, ?, 1, 'quiz', '2026-01-01', ?)").run(u, id, Date.now());
  ingest(u); const n1 = (db.prepare("SELECT COUNT(*) n FROM evidence WHERE user_id = ?").get(u) as { n: number }).n;
  ingest(u); const n2 = (db.prepare("SELECT COUNT(*) n FROM evidence WHERE user_id = ?").get(u) as { n: number }).n;
  assert.ok(n1 > 0); assert.equal(n2, n1);
});

test("taxonomy: every content item maps to known skills", async () => {
  const { SKILL, CHAPTER_SKILLS, codingSkills, designSkills } = await import("../src/skills.js");
  const known = (xs: string[], what: string) => { assert.ok(xs.length > 0, what); for (const x of xs) assert.ok(SKILL.has(x), `${what}: unknown skill ${x}`); };
  for (const { id } of db.prepare("SELECT id FROM chapters").all() as { id: number }[]) known(CHAPTER_SKILLS[id] ?? [], `chapter ${id}`);
  for (const p of content.coding) known(codingSkills(p as never), `coding ${p.id}`);
  for (const p of content.design) known(designSkills(p.type), `design ${p.id}`);
});

test("practise: company packs are opt-in; plan picks skill tasks you can open", async () => {
  const { allItems } = await import("../src/routes/practise.js");
  const u = newUser("packs");
  const has = (pred: (i: { kind: string; title: string }) => boolean) => allItems(u).some(pred);
  assert.ok(!has((i) => i.kind === "mongo"), "MongoDB lab hidden by default");
  assert.ok(!has((i) => i.kind === "chapter" && /^DB/.test(i.title)), "MongoDB track hidden by default");
  assert.ok(has((i) => i.kind === "coding") && has((i) => i.kind === "chapter"), "core content present");
  db.prepare("UPDATE users SET target_companies = ? WHERE id = ?").run(JSON.stringify(["mongodb"]), u);
  assert.ok(has((i) => i.kind === "mongo"), "MongoDB pack switched on");
  const p = buildPlan(u);
  const skillTasks = p.tasks.filter((t) => t.id.startsWith("skill-"));
  assert.ok(skillTasks.length >= 2, `skill tasks: ${p.tasks.map((t) => t.id).join(",")}`);
  const locks = chapterLocks(u);
  for (const t of p.tasks) { const m = /^\/chapter\/(\d+)/.exec(t.to); assert.ok(!m || !locks.get(Number(m[1]))?.locked, t.to); }
});

test("PR review scoring: finds, misses, severity judgement and false alarms", async () => {
  const { scoreReview } = await import("../src/routes/debugging.js");
  const pr = {
    id: "t", title: "t", level: "medium", author: "human" as const, description: "", files: [], verdict: "request-changes" as const,
    issues: [
      { id: "a", file: "x.ts", from: 10, to: 12, severity: "critical" as const, category: "security", title: "", why: "", consequence: "", fix: "" },
      { id: "b", file: "x.ts", from: 30, to: 30, severity: "minor" as const, category: "edge-case", title: "", why: "", consequence: "", fix: "" },
    ],
    fine: [{ file: "x.ts", from: 50, to: 50, note: "fine" }],
  };
  const perfect = scoreReview(pr, [{ file: "x.ts", line: 11, severity: "critical", category: "security", text: "" }, { file: "x.ts", line: 30, severity: "minor", category: "edge-case", text: "" }], "request-changes");
  assert.ok(perfect.passed && perfect.score >= 0.95);
  const missedCritical = scoreReview(pr, [{ file: "x.ts", line: 30, severity: "minor", category: "edge-case", text: "" }], "request-changes");
  assert.equal(missedCritical.passed, false); assert.ok(missedCritical.missedCritical);
  const underrated = scoreReview(pr, [{ file: "x.ts", line: 11, severity: "nit", category: "style", text: "" }, { file: "x.ts", line: 30, severity: "minor", category: "edge-case", text: "" }], "request-changes");
  assert.ok(underrated.score < perfect.score, "calling a critical bug a nit loses credit");
  const noisy = scoreReview(pr, [{ file: "x.ts", line: 11, severity: "critical", category: "security", text: "" }, { file: "x.ts", line: 30, severity: "minor", category: "edge-case", text: "" }, { file: "x.ts", line: 50, severity: "critical", category: "logic", text: "" }], "request-changes");
  assert.ok(noisy.score < perfect.score && noisy.falseAlarms[0].decoy === "fine", "flagging fine code as critical costs credit");
});

test("debugging ladder: hints and runs decide what a solve proves", async () => {
  const { ladder } = await import("../src/routes/debugging.js");
  const { ingest } = await import("../src/routes/proficiency.js");
  ladder.push({ id: "t-solo", level: 1, title: "t", difficulty: "easy", ticket: "", evidence: [], files: [], tests: [{ name: "a", call: "1", expected: 1 }], fixedFiles: [], rootCause: "", keyPoints: [], hints: ["h"], skills: [] },
              { id: "t-hint", level: 1, title: "t", difficulty: "easy", ticket: "", evidence: [], files: [], tests: [{ name: "a", call: "1", expected: 1 }], fixedFiles: [], rootCause: "", keyPoints: [], hints: ["h"], skills: [] });
  const u = newUser("ladder");
  const now = Date.now();
  db.prepare("INSERT INTO ladder_progress (user_id, item_id, runs, hints, best_passed, solved, solved_runs, updated_at) VALUES (?, 't-solo', 1, 0, 1, 1, 1, ?)").run(u, now);
  db.prepare("INSERT INTO ladder_progress (user_id, item_id, runs, hints, best_passed, solved, solved_runs, updated_at) VALUES (?, 't-hint', 2, 2, 1, 1, 2, ?)").run(u, now);
  ingest(u);
  const kind = (item: string) => (db.prepare("SELECT kind FROM evidence WHERE user_id = ? AND item = ? LIMIT 1").get(u, item) as { kind: string }).kind;
  assert.equal(kind("t-solo"), "solo");
  assert.equal(kind("t-hint"), "scaffold", "hints make it assisted, not independent");
  ladder.splice(ladder.findIndex((l) => l.id === "t-solo"), 2);
});

test("content: PR reviews are well-formed and a perfect review passes each one", async () => {
  const { prs, loadDebugging, scoreReview } = await import("../src/routes/debugging.js");
  loadDebugging();
  assert.ok(prs.length >= 20, `PRs: ${prs.length}`);
  for (const p of prs) {
    for (const i of [...p.issues, ...p.fine]) {
      const f = p.files.find((x) => x.path === i.file);
      assert.ok(f, `${p.id}: file ${i.file}`);
      assert.ok(f!.lines.some((l) => l.n >= i.from && l.n <= i.to && l.type !== "del"), `${p.id}: ${i.file}:${i.from}-${i.to} not in diff`);
    }
    const perfect = p.issues.map((i) => ({ file: i.file, line: i.from, severity: i.severity, category: i.category, text: "x" }));
    const r = scoreReview(p, perfect, p.verdict);
    assert.ok(r.passed, `${p.id}: perfect review should pass (score ${r.score})`);
  }
});

test("content: every debugging ladder exercise is broken as shipped and fixed by its solution", async () => {
  const { ladder, loadDebugging } = await import("../src/routes/debugging.js");
  const { transform } = await import("sucrase");
  loadDebugging();
  assert.equal(ladder.length, 30);
  for (let lv = 1; lv <= 10; lv++) assert.ok(ladder.some((l) => l.level === lv), `level ${lv}`);
  const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
  const run = async (files: { code: string }[], tests: { call: string; expected: unknown }[]) => {
    const code = transform(files.map((f) => f.code).join("\n\n"), { transforms: ["typescript"], disableESTransforms: true }).code;
    let ok = 0;
    for (const t of tests) { try { let g = new Function(`${code}\nreturn (${t.call});`)(); if (g && typeof g.then === "function") g = await g; if (canon(g) === canon(t.expected)) ok++; } catch { /* fail */ } }
    return ok;
  };
  for (const l of ladder) {
    assert.equal(await run(l.fixedFiles, l.tests), l.tests.length, `${l.id} fixed`);
    // Buggy async code can leave rejections the runner would blame on this test; re-check the buggy side only for sync levels.
    if (l.level <= 3) assert.ok(await run(l.files, l.tests) < l.tests.length, `${l.id} buggy`);
  }
  await new Promise((r) => setTimeout(r, 300));
});

test("repository challenges: first-submit acceptance counts as independent work", async () => {
  const { repos } = await import("../src/routes/repos.js");
  const { ingest } = await import("../src/routes/proficiency.js");
  const t = { name: "a", call: "1", expected: 1 };
  repos.push({ id: "t-r1", category: "feature", title: "t", level: "medium", timebox: 30, issue: "", docs: [], files: [], visibleTests: [t], hiddenTests: [t], solutionFiles: [], acceptance: [], rubricNotes: "", skills: [] },
             { id: "t-r2", category: "refactor", title: "t", level: "medium", timebox: 30, issue: "", docs: [], files: [], visibleTests: [t], hiddenTests: [t], solutionFiles: [], acceptance: [], rubricNotes: "", skills: [] });
  const u = newUser("repo-ev");
  db.prepare("INSERT INTO repo_progress (user_id, repo_id, submits, best_visible, best_hidden, solved, solved_submits, updated_at) VALUES (?, 't-r1', 1, 1, 1, 1, 1, ?)").run(u, Date.now());
  db.prepare("INSERT INTO repo_progress (user_id, repo_id, submits, best_visible, best_hidden, solved, solved_submits, updated_at) VALUES (?, 't-r2', 3, 1, 1, 1, 3, ?)").run(u, Date.now());
  ingest(u);
  const ev = (item: string) => db.prepare("SELECT kind, skill_id FROM evidence WHERE user_id = ? AND item = ?").all(u, item) as { kind: string; skill_id: string }[];
  assert.ok(ev("t-r1").every((e) => e.kind === "solo") && ev("t-r1").some((e) => e.skill_id === "practical.feature"));
  assert.ok(ev("t-r2").every((e) => e.kind === "apply") && ev("t-r2").some((e) => e.skill_id === "practical.refactor"));
  repos.splice(repos.findIndex((r) => r.id === "t-r1"), 2);
});

test("content: verify-the-AI exercises — each defect is exposable and the AI code really is wrong", async () => {
  const { ai, loadAiPath } = await import("../src/routes/aipath.js");
  const { transform } = await import("sucrase");
  loadAiPath();
  assert.ok(ai.verify.length >= 10 && ai.specs.length >= 6 && ai.compares.length >= 6);
  const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
  const passes = async (files: { code: string }[], t: { call: string; expected: unknown }) => {
    const code = transform(files.map((f) => f.code).join("\n\n"), { transforms: ["typescript"], disableESTransforms: true }).code;
    try { let g = new Function(`${code}\nreturn (${t.call});`)(); if (g && typeof g.then === "function") g = await g; return canon(g) === canon(t.expected); } catch { return false; }
  };
  for (const v of ai.verify) {
    for (const t of v.agentTests) assert.ok(await passes(v.aiFiles, t), `${v.id}: agent test should pass on AI code`);
    for (const t of v.exampleTests) assert.ok(await passes(v.reference, t), `${v.id}: example passes on reference`);
    for (const d of v.defects) {
      let caught = false;
      for (const t of v.exampleTests) if (!(await passes(d.variant, t))) { caught = true; break; }
      assert.ok(caught, `${v.id}/${d.id}: some example test exposes it`);
    }
  }
  for (const c of ai.compares) assert.ok(c.best >= 0 && c.best < c.options.length, c.id);
});

test("AI-assisted attempts are scored on the AI track, never as independent", async () => {
  const { ingest } = await import("../src/routes/proficiency.js");
  const u = newUser("aimode");
  const now = Date.now();
  db.prepare("INSERT INTO coding_progress (user_id, problem_id, attempts, best_passed, total, solved, first_try, updated_at) VALUES (?, 'code-25', 1, 5, 5, 1, 1, ?)").run(u, now);
  db.prepare("INSERT INTO coding_progress (user_id, problem_id, attempts, best_passed, total, solved, first_try, updated_at) VALUES (?, 'code-26', 1, 5, 5, 1, 1, ?)").run(u, now);
  db.prepare("INSERT INTO ai_item_mode (user_id, item_kind, item_id, started_at) VALUES (?, 'coding', 'code-26', ?)").run(u, now);
  ingest(u);
  const mode = (item: string) => (db.prepare("SELECT DISTINCT mode FROM evidence WHERE user_id = ? AND item = ?").get(u, item) as { mode: string }).mode;
  assert.equal(mode("code-25"), "independent");
  assert.equal(mode("code-26"), "ai");
});

test("content: every repository challenge is solved by its reference and not by the starting code", async () => {
  const { repos, loadRepos } = await import("../src/routes/repos.js");
  const { transform } = await import("sucrase");
  loadRepos();
  assert.ok(repos.length >= 8, `repos: ${repos.length}`);
  const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
  const passed = async (files: { code: string }[], tests: { call: string; expected: unknown }[]) => {
    const code = transform(files.map((f) => f.code).join("\n\n"), { transforms: ["typescript"], disableESTransforms: true }).code;
    let ok = 0;
    for (const t of tests) { try { let g = new Function(`${code}\nreturn (${t.call});`)(); if (g && typeof g.then === "function") g = await Promise.race([g, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 3000))]); if (canon(g) === canon(t.expected)) ok++; } catch { /* fail */ } }
    return ok;
  };
  for (const r of repos) {
    // Reference solutions may list only changed files; they replace originals by path.
    const merged = r.files.map((f) => r.solutionFiles.find((s) => s.path === f.path) ?? f).concat(r.solutionFiles.filter((s) => !r.files.some((f) => f.path === s.path)));
    const all = [...r.visibleTests, ...r.hiddenTests];
    assert.equal(await passed(merged, all), all.length, `${r.id}: reference passes everything`);
  }
  await new Promise((res) => setTimeout(res, 300));
});

test("reset clears every kind of progress but keeps the login and job applications", async () => {
  const { resetUser } = await import("../src/routes/account.js");
  const { ingest } = await import("../src/routes/proficiency.js");
  const u = newUser("reset");
  const now = Date.now();
  db.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)").run(`tok-${u}`, u, now + 1e9);
  db.prepare("INSERT INTO coding_progress (user_id, problem_id, attempts, best_passed, total, solved, first_try, updated_at) VALUES (?, 'code-25', 1, 5, 5, 1, 1, ?)").run(u, now);
  db.prepare("INSERT INTO ladder_progress (user_id, item_id, runs, solved, updated_at) VALUES (?, 'dbg-01', 1, 1, ?)").run(u, now);
  db.prepare("INSERT INTO applications (user_id, company, created_at, updated_at) VALUES (?, 'Stripe', ?, ?)").run(u, now, now);
  db.prepare("UPDATE users SET xp = 500, streak = 3, prep_start = '2026-01-01' WHERE id = ?").run(u);
  ingest(u);
  const count = (t: string) => (db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE user_id = ?`).get(u) as { n: number }).n;
  assert.ok(count("evidence") > 0);
  resetUser(u);
  for (const t of ["evidence", "coding_progress", "ladder_progress", "proficiency_snapshots"]) assert.equal(count(t), 0, `${t} cleared`);
  assert.equal(count("sessions"), 1, "still logged in");
  assert.equal(count("applications"), 1, "job applications kept");
  const user = db.prepare("SELECT xp, streak, prep_start FROM users WHERE id = ?").get(u) as { xp: number; streak: number; prep_start: string | null };
  assert.deepEqual([user.xp, user.streak, user.prep_start], [0, 0, null]);
});

test("next step: due reviews first, then this week's least-done goal", async () => {
  const { nextStep } = await import("../src/routes/career.js");
  const u = newUser("next");
  const first = nextStep(u);
  assert.equal(first.kind, "goal");
  assert.ok(first.sub.startsWith("Week 1"), first.sub);
  assert.ok(first.goal && first.goal.have < first.goal.need);
  const q = (db.prepare("SELECT id FROM questions LIMIT 1").get() as { id: number }).id;
  db.prepare("INSERT INTO question_srs (user_id, question_id, box, due_at, reps, lapses, updated_at) VALUES (?, ?, 1, ?, 1, 0, ?)").run(u, q, Date.now() - 1000, Date.now());
  const r = nextStep(u);
  assert.equal(r.kind, "review");
  assert.equal(r.to, "/review");
});

test("mock interview: concept, distributed-systems drill, design, behavioural", async () => {
  const { composeMock } = await import("../src/routes/plan.js");
  const u = newUser("mock-drill");
  const kinds = composeMock(u).map((i) => i.kind);
  assert.deepEqual(kinds, ["card", "drill", "design", "story"]);
});
