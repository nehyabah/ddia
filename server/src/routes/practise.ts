import { Router } from "express";
import { db } from "../db.js";
import { HttpError } from "../http.js";
import { masteryByChapter } from "../progress.js";
import { CHAPTER_SKILLS, COMPETENCIES, KIND_SKILLS, SKILLS, codingSkills, designSkills, javaSkills, practicalSkills, puzzleSkills } from "../skills.js";
import { content, practical } from "./prep.js";
import { ladder, ladderSkills, prSkills, prs } from "./debugging.js";
import { CATEGORY_LABEL, repoSkills, repos } from "./repos.js";
import { ai as aiContent } from "./aipath.js";
import { proficiency } from "./proficiency.js";
import { targetCompanies } from "./readiness.js";
import { chapterLocks } from "./study.js";

/* ============================================================
   Practise: every exercise, grouped by the skill it trains.
   Quick = short revision you can do on a phone.
   Deep  = real engineering exercises (code, designs, write-ups).
   Company-specific material (the MongoDB track and lab) only
   appears when that company pack is switched on.
   ============================================================ */

export type Item = { kind: string; id: string; title: string; to: string; mode: "quick" | "deep"; done: boolean; level?: string; skills: string[] };

const cols = (db.prepare("PRAGMA table_info(users)").all() as { name: string }[]).map((c) => c.name);
if (!cols.includes("track")) db.exec("ALTER TABLE users ADD COLUMN track TEXT NOT NULL DEFAULT 'backend'");
if (!cols.includes("weekly_hours")) db.exec("ALTER TABLE users ADD COLUMN weekly_hours INTEGER NOT NULL DEFAULT 8");
if (!cols.includes("lang")) db.exec("ALTER TABLE users ADD COLUMN lang TEXT NOT NULL DEFAULT 'ts'");

export const TRACKS = [
  { id: "backend", name: "Backend engineering" }, { id: "fullstack", name: "Full-stack engineering" }, { id: "frontend", name: "Frontend engineering" },
  { id: "distributed", name: "Distributed systems" }, { id: "platform", name: "Platform engineering" }, { id: "ai", name: "AI application engineering" },
];
/** Pack switches: company-specific content is hidden unless you target that company. */
export const packOn = (u: number, id: string) => targetCompanies(u).includes(id);
const isMongoChapter = (tag: string | null) => !!tag && /^DB\d*$/.test(tag);
const mongoPuzzle = (topic: string) => /mongodb/i.test(topic);

export function allItems(u: number): Item[] {
  const items: Item[] = [];
  const mongo = packOn(u, "mongodb");
  const locks = chapterLocks(u);
  const mastery = masteryByChapter(u);
  for (const c of db.prepare("SELECT id, tag, title FROM chapters ORDER BY position").all() as { id: number; tag: string | null; title: string }[]) {
    if (isMongoChapter(c.tag) && !mongo) continue;
    if (locks.get(c.id)?.locked) continue;
    const label = c.tag ?? `Ch ${c.id}`;
    items.push({ kind: "chapter", id: String(c.id), title: `${label}: ${c.title}`, to: `/chapter/${c.id}`, mode: "quick", done: (mastery.get(c.id) ?? 0) >= 80, skills: CHAPTER_SKILLS[c.id] ?? [] });
  }
  const jSolved = new Set((db.prepare("SELECT DISTINCT challenge_id id FROM java_attempts WHERE user_id = ? AND correct = 1").all(u) as { id: string }[]).map((r) => r.id));
  const byTopic = new Map<string, { n: number; solved: number }>();
  for (const r of db.prepare("SELECT id, topic FROM java_challenges").all() as { id: string; topic: string }[]) {
    const t = byTopic.get(r.topic) ?? { n: 0, solved: 0 }; t.n++; if (jSolved.has(r.id)) t.solved++; byTopic.set(r.topic, t);
  }
  for (const [topic, t] of byTopic) items.push({ kind: "java", id: topic, title: `Java bugs: ${topic} (${t.solved}/${t.n})`, to: `/java/play?topic=${encodeURIComponent(topic)}`, mode: "quick", done: t.solved === t.n, skills: javaSkills(topic) });
  const pz = new Map((db.prepare("SELECT puzzle_id, solved FROM puzzle_progress WHERE user_id = ?").all(u) as { puzzle_id: string; solved: number }[]).map((r) => [r.puzzle_id, r.solved]));
  for (const p of db.prepare("SELECT id, track, topic, level, data FROM puzzles ORDER BY position").all() as { id: string; track: string; topic: string; level: string; data: string }[]) {
    if (mongoPuzzle(p.topic) && !mongo) continue;
    items.push({ kind: "puzzle", id: p.id, title: (JSON.parse(p.data) as { title: string }).title, to: `/puzzles/p/${p.id}`, mode: "quick", done: !!pz.get(p.id), level: p.level, skills: puzzleSkills(p.track, p.topic) });
  }
  const est = new Map((db.prepare("SELECT drill_id, solved FROM est_progress WHERE user_id = ?").all(u) as { drill_id: string; solved: number }[]).map((r) => [r.drill_id, r.solved]));
  try {
    const drills = (JSON.parse(require_("estimation.json")) as { drills: { id: string; title: string; level: string }[] }).drills;
    for (const d of drills) items.push({ kind: "estimation", id: d.id, title: d.title, to: `/estimation/${d.id}`, mode: "quick", done: !!est.get(d.id), level: d.level, skills: KIND_SKILLS.estimation });
  } catch { /* no estimation content */ }

  const coded = new Map((db.prepare("SELECT problem_id, solved FROM coding_progress WHERE user_id = ?").all(u) as { problem_id: string; solved: number }[]).map((r) => [r.problem_id, r.solved]));
  for (const p of content.coding) items.push({ kind: "coding", id: p.id, title: p.title, to: `/coding/${p.id}`, mode: "deep", done: !!coded.get(p.id), level: p.level, skills: codingSkills(p as never) });
  const dsg = new Map((db.prepare("SELECT prompt_id, SUM(best_score >= 7) ok FROM design_progress WHERE user_id = ? GROUP BY prompt_id").all(u) as { prompt_id: string; ok: number }[]).map((r) => [r.prompt_id, r.ok]));
  for (const p of content.design) items.push({ kind: "design", id: p.id, title: p.title, to: `/design/${p.id}`, mode: "deep", done: (dsg.get(p.id) ?? 0) >= p.sections.length, level: p.level, skills: designSkills(p.type) });
  const prac = new Map((db.prepare("SELECT item_id, solved FROM practical_progress WHERE user_id = ?").all(u) as { item_id: string; solved: number }[]).map((r) => [r.item_id, r.solved]));
  for (const p of practical) items.push({ kind: "practical", id: p.id, title: p.title, to: `/practical/${p.id}`, mode: "deep", done: !!prac.get(p.id), level: p.level, skills: practicalSkills(p.kind) });
  if (mongo) {
    const mx = new Map((db.prepare("SELECT ex_id, solved FROM mongo_progress WHERE user_id = ?").all(u) as { ex_id: string; solved: number }[]).map((r) => [r.ex_id, r.solved]));
    for (const e of content.mongo) items.push({ kind: "mongo", id: e.id, title: `MongoDB: ${e.title}`, to: `/mongo/${e.id}`, mode: e.kind === "choice" ? "quick" : "deep", done: !!mx.get(e.id), level: e.level, skills: KIND_SKILLS.mongo });
  }
  const ld = new Map((db.prepare("SELECT item_id, solved FROM ladder_progress WHERE user_id = ?").all(u) as { item_id: string; solved: number }[]).map((r) => [r.item_id, r.solved]));
  const solvedLevels = ladder.filter((l) => ld.get(l.id)).map((l) => l.level);
  const openLevel = Math.max(2, Math.max(0, ...solvedLevels) + 1);
  for (const l of ladder) if (l.level <= openLevel) items.push({ kind: "ladder", id: l.id, title: `L${l.level}: ${l.title}`, to: `/debug/${l.id}`, mode: "deep", done: !!ld.get(l.id), level: l.difficulty, skills: ladderSkills(l) });
  const rv = new Map((db.prepare("SELECT pr_id, passed FROM review_progress WHERE user_id = ?").all(u) as { pr_id: string; passed: number }[]).map((r) => [r.pr_id, r.passed]));
  for (const p of prs) items.push({ kind: "pr", id: p.id, title: p.title, to: `/pr/${p.id}`, mode: "deep", done: !!rv.get(p.id), level: p.level, skills: prSkills(p) });
  const rps = new Map((db.prepare("SELECT repo_id, solved FROM repo_progress WHERE user_id = ?").all(u) as { repo_id: string; solved: number }[]).map((r) => [r.repo_id, r.solved]));
  for (const r of repos) items.push({ kind: "repo", id: r.id, title: `${CATEGORY_LABEL[r.category] ?? r.category}: ${r.title}`, to: `/repo/${r.id}`, mode: "deep", done: !!rps.get(r.id), level: r.level, skills: repoSkills(r) });
  const vp = new Map((db.prepare("SELECT ex_id, solved FROM verify_progress WHERE user_id = ?").all(u) as { ex_id: string; solved: number }[]).map((r) => [r.ex_id, r.solved]));
  for (const v of aiContent.verify) items.push({ kind: "verify", id: v.id, title: v.title, to: `/ai/verify/${v.id}`, mode: "deep", done: !!vp.get(v.id), level: v.level, skills: ["ai.verification", "test.design"] });
  const sp = new Set((db.prepare("SELECT ref_id FROM ai_grades WHERE user_id = ? AND kind = 'aispec' AND score >= 7").all(u) as { ref_id: string }[]).map((r) => r.ref_id));
  for (const s of aiContent.specs) items.push({ kind: "aispec", id: s.id, title: s.title, to: `/ai/spec/${s.id}`, mode: "deep", done: sp.has(s.id), level: s.level, skills: ["ai.context", "ai.agents"] });
  const cp = new Set((db.prepare("SELECT ex_id FROM compare_progress WHERE user_id = ?").all(u) as { ex_id: string }[]).map((r) => r.ex_id));
  for (const c of aiContent.compares) items.push({ kind: "aicompare", id: c.id, title: c.title, to: `/ai/compare/${c.id}`, mode: "quick", done: cp.has(c.id), level: c.level, skills: ["ai.verification"] });
  items.push({ kind: "behavioral", id: "stories", title: "STAR story bank", to: "/behavioral", mode: "deep", done: false, skills: KIND_SKILLS.story });
  items.push({ kind: "deepdive", id: "deepdive", title: "Project deep dive", to: "/deepdive", mode: "deep", done: false, skills: KIND_SKILLS.project });
  items.push({ kind: "why", id: "whyus", title: "Why this company", to: "/whyus", mode: "deep", done: false, skills: KIND_SKILLS.why });
  return items;
}

// Read a content JSON file relative to the content folder (kept tiny to avoid another import cycle).
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../db.js";
function require_(f: string) { return fs.readFileSync(path.join(ROOT, "server", "content", f), "utf8"); }

export const practise = Router();
practise.get("/practise", (req, res) => {
  const u = req.userId!;
  const items = allItems(u);
  const p = proficiency(u);
  const level = new Map(p.skills.map((s) => [s.id, s.independent]));
  res.json({
    competencies: COMPETENCIES.map((c) => ({ id: c.id, name: c.name, level: p.competencies.find((x) => x.id === c.id)?.independent ?? null })),
    skills: SKILLS.map((s) => {
      const mine = items.filter((i) => i.skills.includes(s.id));
      const lv = level.get(s.id)!;
      const pick = (mode: "quick" | "deep") => mine.filter((i) => i.mode === mode).sort((a, b) => Number(a.done) - Number(b.done)).slice(0, 12)
        .map(({ kind, id, title, to, done, level: l }) => ({ kind, id, title, to, done, level: l }));
      return { id: s.id, name: s.name, competency: s.competency, level: lv.level, next: lv.next, quick: pick("quick"), deep: pick("deep"),
        counts: { quick: mine.filter((i) => i.mode === "quick").length, deep: mine.filter((i) => i.mode === "deep").length, done: mine.filter((i) => i.done).length } };
    }),
  });
});

practise.get("/me/prefs", (req, res) => {
  const r = db.prepare("SELECT track, weekly_hours, lang FROM users WHERE id = ?").get(req.userId) as { track: string; weekly_hours: number; lang: string };
  res.json({ track: r.track, weeklyHours: r.weekly_hours, lang: r.lang, tracks: TRACKS, packs: targetCompanies(req.userId!) });
});
practise.put("/me/prefs", (req, res) => {
  const b = req.body ?? {};
  if (b.track != null && !TRACKS.some((t) => t.id === b.track)) throw new HttpError(400, "Unknown track");
  if (b.weeklyHours != null && !(Number(b.weeklyHours) >= 1 && Number(b.weeklyHours) <= 60)) throw new HttpError(400, "Weekly hours: 1-60");
  if (b.lang != null && !["ts", "js", "java"].includes(b.lang)) throw new HttpError(400, "Language: ts, js or java");
  const cur = db.prepare("SELECT track, weekly_hours, lang FROM users WHERE id = ?").get(req.userId) as { track: string; weekly_hours: number; lang: string };
  db.prepare("UPDATE users SET track = ?, weekly_hours = ?, lang = ? WHERE id = ?").run(b.track ?? cur.track, b.weeklyHours != null ? Number(b.weeklyHours) : cur.weekly_hours, b.lang ?? cur.lang, req.userId);
  res.json({ ok: true });
});
