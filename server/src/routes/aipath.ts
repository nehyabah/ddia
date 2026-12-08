import fs from "node:fs";
import path from "node:path";
import { Router } from "express";
import { ROOT, db } from "../db.js";
import { HttpError, str } from "../http.js";
import { BADGES, addXP, localDay } from "../progress.js";
import { aiEnabled, chatText, registerReference } from "./ai.js";

/* ============================================================
   Phase 5: AI-assisted engineering.

   1) An in-app coding assistant. It sees only the files you choose to
      attach (context engineering is part of the skill), never hidden
      tests or reference solutions. Every exchange is logged. Using it on
      an exercise marks that attempt as AI-assisted, so it is scored on
      the separate AI-assisted track, never as independent work.
   2) An AI-use review built from the server-side transcript (so it can't
      be edited): instruction quality, context, verification, defects
      caught, ownership. A working result alone does not score well.
   3) The AI engineering path: agent specs, verify-the-AI-code (write
      tests that expose planted defects, scored deterministically) and
      comparing competing implementations.
   ============================================================ */

db.exec(`
CREATE TABLE IF NOT EXISTS ai_item_mode (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, item_kind TEXT NOT NULL, item_id TEXT NOT NULL, started_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, item_kind, item_id)
);
CREATE TABLE IF NOT EXISTS assist_messages (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, item_kind TEXT NOT NULL, item_id TEXT NOT NULL,
  role TEXT NOT NULL, content TEXT NOT NULL, context TEXT NOT NULL DEFAULT '[]', tokens INTEGER NOT NULL DEFAULT 0, day TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS assist_item ON assist_messages(user_id, item_kind, item_id, id);
CREATE TABLE IF NOT EXISTS verify_progress (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, ex_id TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  exposed INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0, first_exposed INTEGER, solved INTEGER NOT NULL DEFAULT 0,
  tests TEXT NOT NULL DEFAULT '[]', solved_day TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, ex_id)
);
CREATE TABLE IF NOT EXISTS compare_progress (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, ex_id TEXT NOT NULL, choice INTEGER, correct INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, ex_id)
);
`);

const DAILY_ASSIST = Number(process.env.ASSIST_DAILY_LIMIT ?? 80);
const ITEM_KINDS = ["repo", "ladder", "coding", "practical"] as const;
const nb = (b: string[]) => b.map((id) => ({ id, label: BADGES[id] ?? id }));

/** Which item attempts used the assistant (their evidence is recorded as AI-assisted). */
export function aiModeItems(u: number) {
  return new Set((db.prepare("SELECT item_kind || ':' || item_id k FROM ai_item_mode WHERE user_id = ?").all(u) as { k: string }[]).map((r) => r.k));
}

/* ---------------- content ---------------- */
type PFile = { path: string; code: string };
type Test = { name: string; call: string; expected: unknown };
export type VerifyEx = { id: string; title: string; level: string; task: string; agentNote: string; aiFiles: PFile[]; agentTests: Test[]; fn: string; reference: PFile[];
  defects: { id: string; title: string; category: string; explanation: string; variant: PFile[] }[]; exampleTests: Test[] };
export type SpecEx = { id: string; title: string; level: string; task: string; goal: string; keyPoints: string[]; pitfalls: string[] };
export type CompareEx = { id: string; title: string; level: string; task: string; options: { label: string; author: string; code: string }[]; best: number; reasons: string[]; keyPoints: string[] };
export const ai = { verify: [] as VerifyEx[], specs: [] as SpecEx[], compares: [] as CompareEx[] };
const C = path.join(ROOT, "server", "content", "ai");
const load = <T,>(f: string, d: T): T => { try { return JSON.parse(fs.readFileSync(path.join(C, f), "utf8")) as T; } catch { return d; } };
export function loadAiPath() {
  ai.verify = load<VerifyEx[]>("verify.json", []);
  const p = load<{ specs: SpecEx[]; compares: CompareEx[] }>("path.json", { specs: [], compares: [] });
  ai.specs = p.specs; ai.compares = p.compares;
  console.log(`[ai-path] verify ${ai.verify.length}, specs ${ai.specs.length}, compares ${ai.compares.length}`);
}

/* ---------------- references for reviews ---------------- */
registerReference("aispec", (id) => {
  const s = ai.specs.find((x) => x.id === id); if (!s) throw new HttpError(404, "No such exercise");
  return { question: `Write a spec/prompt for a coding agent.\nTask: ${s.task}\nGoal: ${s.goal}\nJudge it as a senior engineer delegating to an agent: would an agent produce a correct, scoped, verifiable change from this?`,
    reference: `A strong spec includes:\n${s.keyPoints.map((k) => `- ${k}`).join("\n")}\nCommon weak-spec mistakes:\n${s.pitfalls.map((k) => `- ${k}`).join("\n")}` };
});
registerReference("aicompare", (id) => {
  const c = ai.compares.find((x) => x.id === id); if (!c) throw new HttpError(404, "No such exercise");
  return { question: `Compare competing AI-generated implementations and justify which to merge.\nTask: ${c.task}\nOptions: ${c.options.map((o) => o.label).join(", ")}. The best is ${c.options[c.best].label}.`,
    reference: `Why ${c.options[c.best].label} wins and what is wrong with the others:\n${c.reasons.map((k) => `- ${k}`).join("\n")}\nA strong justification mentions:\n${c.keyPoints.map((k) => `- ${k}`).join("\n")}` };
});
// The AI-use review reads the real transcript from the database (it can't be edited by the client).
registerReference("aiuse", (id, u) => {
  const [kind, ...rest] = id.split(":"); const item = rest.join(":");
  const msgs = db.prepare("SELECT role, content, context FROM assist_messages WHERE user_id = ? AND item_kind = ? AND item_id = ? ORDER BY id").all(u, kind, item) as { role: string; content: string; context: string }[];
  if (!msgs.length) throw new HttpError(400, "You haven't used the assistant on this exercise yet");
  const transcript = msgs.map((m) => m.role === "user"
    ? `USER (attached: ${(JSON.parse(m.context) as string[]).join(", ") || "nothing"}):\n${m.content.slice(0, 1500)}`
    : `ASSISTANT:\n${m.content.slice(0, 1200)}`).join("\n\n").slice(0, 14000);
  return {
    question: `Assess how well the engineer USED an AI coding assistant on a ${kind} exercise. Below is the full transcript. Their own answer is a reflection on how they verified and owned the result.\nScore: quality and specificity of instructions 25%, context provided (relevant files, constraints; not dumping everything) 20%, understanding of requirements 15%, verification of generated code (tests run, edge cases checked, defects caught) 25%, ownership (could explain/defend; didn't blindly paste) 15%.\nA working end result alone is NOT enough for a high score. Penalise blind copy-paste, vague prompts, and missing verification.\n\nTRANSCRIPT:\n${transcript}`,
    reference: "Strong AI-assisted engineering: states the goal and constraints precisely; attaches only relevant files; asks for a plan or small steps; questions suspicious output; runs tests and adds edge-case checks; corrects the assistant when wrong; can explain every line kept.",
  };
});

/* ---------------- assistant ---------------- */
const SYSTEM = `You are an AI coding assistant pairing with an engineer on a training exercise, like a coding agent in their editor.
You can ONLY see the files and text the engineer attaches. Do not invent file contents you were not shown; say what you need instead.
Be genuinely helpful and concise: explain, propose code, suggest tests. Like real assistants you are not infallible; never claim certainty you don't have.
You do not know the exercise's hidden tests or reference solution.`;

export const assist = Router();
assist.get("/assist/:kind/:id", (req, res) => {
  const kind = String(req.params.kind), id = String(req.params.id);
  const msgs = db.prepare("SELECT role, content, context, created_at FROM assist_messages WHERE user_id = ? AND item_kind = ? AND item_id = ? ORDER BY id").all(req.userId, kind, id) as { role: string; content: string; context: string; created_at: number }[];
  const used = (db.prepare("SELECT COUNT(*) n FROM assist_messages WHERE user_id = ? AND role = 'user' AND day = ?").get(req.userId, localDay()) as { n: number }).n;
  res.json({ enabled: aiEnabled(), aiMode: msgs.length > 0, used, limit: DAILY_ASSIST, messages: msgs.map((m) => ({ role: m.role, content: m.content, context: JSON.parse(m.context), at: m.created_at })) });
});
assist.post("/assist/:kind/:id", async (req, res) => {
  const u = req.userId!; const kind = String(req.params.kind), id = String(req.params.id);
  if (!ITEM_KINDS.includes(kind as never)) throw new HttpError(400, "The assistant isn't available here");
  if (!aiEnabled()) throw new HttpError(503, "AI isn't configured on the server");
  const message = str(req.body?.message, "message", 1, 6000);
  const files = Array.isArray(req.body?.context) ? (req.body.context as { path: string; code: string }[]).filter((f) => f && typeof f.path === "string" && typeof f.code === "string").slice(0, 12) : [];
  const used = (db.prepare("SELECT COUNT(*) n FROM assist_messages WHERE user_id = ? AND role = 'user' AND day = ?").get(u, localDay()) as { n: number }).n;
  if (used >= DAILY_ASSIST) throw new HttpError(429, `Daily assistant limit reached (${DAILY_ASSIST}).`);
  const history = db.prepare("SELECT role, content FROM assist_messages WHERE user_id = ? AND item_kind = ? AND item_id = ? ORDER BY id DESC LIMIT 12").all(u, kind, id).reverse() as { role: "user" | "assistant"; content: string }[];
  const attached = files.map((f) => `<file path="${f.path}">\n${f.code.slice(0, 12000)}\n</file>`).join("\n").slice(0, 40000);
  const userTurn = `${attached ? `${attached}\n\n` : ""}${message}`;
  const out = await chatText(SYSTEM, [...history.map((h) => ({ role: h.role, content: h.content })), { role: "user", content: userTurn }]);
  const now = Date.now(), day = localDay();
  db.prepare("INSERT OR IGNORE INTO ai_item_mode (user_id, item_kind, item_id, started_at) VALUES (?, ?, ?, ?)").run(u, kind, id, now);
  db.prepare("INSERT INTO assist_messages (user_id, item_kind, item_id, role, content, context, tokens, day, created_at) VALUES (?, ?, ?, 'user', ?, ?, ?, ?, ?)")
    .run(u, kind, id, message, JSON.stringify(files.map((f) => f.path)), out.inTok, day, now);
  db.prepare("INSERT INTO assist_messages (user_id, item_kind, item_id, role, content, tokens, day, created_at) VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?)")
    .run(u, kind, id, out.text, out.outTok, day, now + 1);
  res.json({ reply: out.text, tokens: out.inTok + out.outTok, used: used + 1, limit: DAILY_ASSIST });
});

/* ---------------- AI path: specs, verify, compare ---------------- */
assist.get("/aipath", (req, res) => {
  const u = req.userId!;
  const vp = new Map((db.prepare("SELECT ex_id, solved, exposed, total FROM verify_progress WHERE user_id = ?").all(u) as { ex_id: string; solved: number; exposed: number; total: number }[]).map((r) => [r.ex_id, r]));
  const cp = new Map((db.prepare("SELECT ex_id, correct FROM compare_progress WHERE user_id = ?").all(u) as { ex_id: string; correct: number }[]).map((r) => [r.ex_id, r.correct]));
  const sp = new Map((db.prepare("SELECT ref_id, MAX(score) s FROM ai_grades WHERE user_id = ? AND kind = 'aispec' GROUP BY ref_id").all(u) as { ref_id: string; s: number }[]).map((r) => [r.ref_id, r.s]));
  res.json({
    verify: ai.verify.map((v) => ({ id: v.id, title: v.title, level: v.level, defects: v.defects.length, solved: !!vp.get(v.id)?.solved, exposed: vp.get(v.id)?.exposed ?? 0 })),
    specs: ai.specs.map((s) => ({ id: s.id, title: s.title, level: s.level, best: sp.get(s.id) ?? null })),
    compares: ai.compares.map((c) => ({ id: c.id, title: c.title, level: c.level, done: cp.has(c.id), correct: !!cp.get(c.id) })),
  });
});
assist.get("/aipath/spec/:id", (req, res) => {
  const s = ai.specs.find((x) => x.id === req.params.id); if (!s) throw new HttpError(404, "No such exercise");
  res.json({ id: s.id, title: s.title, level: s.level, task: s.task, goal: s.goal });
});
assist.get("/aipath/compare/:id", (req, res) => {
  const c = ai.compares.find((x) => x.id === req.params.id); if (!c) throw new HttpError(404, "No such exercise");
  const r = db.prepare("SELECT choice, correct FROM compare_progress WHERE user_id = ? AND ex_id = ?").get(req.userId, c.id) as { choice: number; correct: number } | undefined;
  // Show options in a per-user shuffled order (labels stay with their code) so position never gives the answer away.
  let seed = [...`${req.userId}:${c.id}`].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const order = c.options.map((_, i) => i).sort(() => { seed = (seed * 1103515245 + 12345) >>> 0; return (seed % 3) - 1; });
  res.json({ id: c.id, title: c.title, level: c.level, task: c.task, options: order.map((i) => ({ ...c.options[i], i })), choice: r?.choice ?? null, reveal: r ? { best: c.best, reasons: c.reasons } : null });
});
assist.post("/aipath/compare/:id", (req, res) => {
  const u = req.userId!; const c = ai.compares.find((x) => x.id === req.params.id); if (!c) throw new HttpError(404, "No such exercise");
  const choice = Number(req.body?.choice);
  if (!(choice >= 0 && choice < c.options.length)) throw new HttpError(400, "Pick an option");
  const prior = db.prepare("SELECT attempts FROM compare_progress WHERE user_id = ? AND ex_id = ?").get(u, c.id) as { attempts: number } | undefined;
  const ok = choice === c.best;
  db.prepare(`INSERT INTO compare_progress (user_id, ex_id, choice, correct, attempts, updated_at) VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT(user_id, ex_id) DO UPDATE SET attempts = attempts + 1, updated_at = excluded.updated_at`).run(u, c.id, choice, ok ? 1 : 0, Date.now());
  const xp = !prior && ok ? 15 : 0; const badges = xp ? addXP(u, xp, `compare:${c.id}`) : [];
  res.json({ correct: ok, best: c.best, reasons: c.reasons, xp, newBadges: nb(badges) });
});
assist.get("/aipath/verify/:id", (req, res) => {
  const v = ai.verify.find((x) => x.id === req.params.id); if (!v) throw new HttpError(404, "No such exercise");
  const r = db.prepare("SELECT attempts, exposed, total, solved, tests FROM verify_progress WHERE user_id = ? AND ex_id = ?").get(req.userId, v.id) as { attempts: number; exposed: number; total: number; solved: number; tests: string } | undefined;
  const reveal = !!r?.solved || (r?.attempts ?? 0) >= 4;
  res.json({ id: v.id, title: v.title, level: v.level, task: v.task, agentNote: v.agentNote, aiFiles: v.aiFiles, agentTests: v.agentTests, fn: v.fn, defectCount: v.defects.length,
    attempts: r?.attempts ?? 0, exposed: r?.exposed ?? 0, solved: !!r?.solved, tests: r ? JSON.parse(r.tests) : [],
    reveal: reveal ? { defects: v.defects.map((d) => ({ id: d.id, title: d.title, category: d.category, explanation: d.explanation })), exampleTests: v.exampleTests } : null });
});
/** Checking hands the client the reference and the single-defect variants so it can run your tests against each. */
assist.post("/aipath/verify/:id/kit", (req, res) => {
  const v = ai.verify.find((x) => x.id === req.params.id); if (!v) throw new HttpError(404, "No such exercise");
  res.json({ reference: v.reference, variants: v.defects.map((d) => ({ id: d.id, files: d.variant })) });
});
assist.post("/aipath/verify/:id/result", (req, res) => {
  const u = req.userId!; const v = ai.verify.find((x) => x.id === req.params.id); if (!v) throw new HttpError(404, "No such exercise");
  const exposedIds = Array.isArray(req.body?.exposed) ? (req.body.exposed as string[]).filter((x) => v.defects.some((d) => d.id === x)) : [];
  const brokenOnReference = Number(req.body?.failingOnReference) | 0;
  const exposed = new Set(exposedIds).size;
  const solved = exposed === v.defects.length && brokenOnReference === 0;
  const prior = db.prepare("SELECT attempts, solved FROM verify_progress WHERE user_id = ? AND ex_id = ?").get(u, v.id) as { attempts: number; solved: number } | undefined;
  db.prepare(`INSERT INTO verify_progress (user_id, ex_id, attempts, exposed, total, first_exposed, solved, tests, solved_day, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, ex_id) DO UPDATE SET attempts = attempts + 1, exposed = MAX(exposed, excluded.exposed), solved = MAX(solved, excluded.solved),
      tests = excluded.tests, solved_day = COALESCE(solved_day, excluded.solved_day), updated_at = excluded.updated_at`)
    .run(u, v.id, exposed, v.defects.length, exposed, solved ? 1 : 0, JSON.stringify(req.body?.tests ?? []).slice(0, 20000), solved ? localDay() : null, Date.now());
  let xp = 0, badges: string[] = [];
  if (solved && !prior?.solved) { xp = Math.round((v.level === "hard" ? 50 : 35) * (prior?.attempts ? 0.6 : 1)); badges = addXP(u, xp, `verify:${v.id}`); }
  const attempts = (prior?.attempts ?? 0) + 1;
  res.json({ exposed, total: v.defects.length, solved, xp, newBadges: nb(badges),
    reveal: solved || attempts >= 4 ? { defects: v.defects.map((d) => ({ id: d.id, title: d.title, category: d.category, explanation: d.explanation })), exampleTests: v.exampleTests } : null });
});
