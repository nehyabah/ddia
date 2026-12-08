import { RoadmapCard } from "./Career";
import { HomePlan } from "./Prep";
import { CommitCard } from "./Commitment";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useLoad, useProfile } from "../state";
import { Icon } from "../components/ui";
import { Achievements } from "./Home";

type LevelInfo = { level: number; peak: number; why: string; confidence: "none" | "low" | "medium" | "high"; evidence: number; lastAt: number | null; recallAccuracy: number | null; reassessAt: number | null; reassessDue: boolean; next: string };
type SkillP = { id: string; name: string; competency: string; prereqs: string[]; hasContent: boolean; independent: LevelInfo; ai: LevelInfo };
type CompP = { id: string; name: string; independent: number | null; ai: number | null; skills: number; totalSkills: number; evidence: number };
type Forecast = { ready: boolean; reason?: string; endDay: string; perWeek?: number; projected?: number; low?: number; high?: number; note?: string; history: { day: string; avg: number }[] };
export type Prof = {
  levels: string[]; competencies: CompP[]; skills: SkillP[];
  allocation: { basis: string; total: number; rows: { id: string; name: string; target: number; actual: number }[] };
  forecast: Forecast; interviews: { day: string; score: number }[]; aiEvidence: number;
};

const SHORT: Record<string, string> = { practical: "Practical", debugging: "Debugging", fundamentals: "Fundamentals", design: "Design", ai: "AI-assisted", testing: "Testing", communication: "Communication" };
const lvlColor = (l: number) => ["var(--surface3)", "#C9D6F5", "#9DB5EE", "#6E92E4", "#3F6FD9", "#2457D6", "#173C9E"][Math.max(0, Math.min(6, Math.round(l)))];
const fmtDay = (t: number) => new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/** Compact Home card. */
export function CompetencyCard() {
  const { data } = useLoad(() => api.get<Prof>("/proficiency"), []);
  if (!data) return null;
  const withData = data.competencies.filter((c) => c.independent != null);
  const avg = withData.length ? withData.reduce((a, c) => a + (c.independent ?? 0), 0) / withData.length : 0;
  const weakest = [...data.skills].filter((s) => s.hasContent).sort((a, b) => a.independent.level - b.independent.level || b.independent.evidence - a.independent.evidence)[0];
  return (
    <Link to="/progress" className="panel compcard">
      <div className="cc2-l">
        <span className="eyebrow">Engineering level</span>
        <b>{avg.toFixed(1)}<small> / 6</small></b>
        <small className="muted">{data.levels[Math.floor(avg)]}{weakest ? ` · next: ${weakest.name}` : ""}</small>
      </div>
      <Radar comps={data.competencies} size={92} labels={false} />
    </Link>
  );
}

export function ProgressPage() {
  const { data, setData } = useLoad(() => api.get<Prof>("/proficiency"), []);
  const [open, setOpen] = useState<string | null>(null);
  const [editAlloc, setEditAlloc] = useState(false);
  if (!data) return <div className="center">Loading…</div>;
  const skills = data.skills.filter((s) => s.hasContent);
  const forgetting = skills.filter((s) => s.independent.level < s.independent.peak || s.independent.reassessDue);
  // Most useful next: skills whose prerequisites you have started, lowest level first, ones you have begun before untouched ones.
  const lvl = new Map(data.skills.map((s) => [s.id, s.independent.level]));
  const ready = (s: SkillP) => s.prereqs.every((p) => (lvl.get(p) ?? 0) >= 1 || !data.skills.find((x) => x.id === p)?.hasContent);
  const blockers = [...skills].filter((s) => s.independent.level < 6)
    .sort((a, b) => Number(ready(b)) - Number(ready(a)) || a.independent.level - b.independent.level || b.independent.evidence - a.independent.evidence).slice(0, 4);
  const sel = data.skills.find((s) => s.id === open);
  const withData = data.competencies.filter((c) => c.independent != null);
  const avg = withData.length ? withData.reduce((a, c) => a + (c.independent ?? 0), 0) / withData.length : 0;
  const upcoming = skills.filter((s) => s.independent.reassessAt && !s.independent.reassessDue).sort((a, b) => (a.independent.reassessAt ?? 0) - (b.independent.reassessAt ?? 0)).slice(0, 5);

  return (
    <>
      <h2>Progress</h2>
      <RoadmapCard />
      <HomePlan />
      <CommitCard />
      <p className="lede">Levels come only from what you’ve actually done. Reading and flashcards show recognition (level 1); higher levels need explaining, solving on your own, performing under time pressure and defending decisions.</p>

      <section className="panel radarbox">
        <Radar comps={data.competencies} size={260} labels />
        <div className="rb-side">
          <div className="eyebrow">Average independent level</div>
          <div className="rb-big">{avg.toFixed(1)}<small> / 6</small></div>
          <div className="small muted">{data.levels[Math.floor(avg)]}</div>
          <div className="rlegend"><span><i className="ind" />Independent</span><span><i className="ai" />AI-assisted</span></div>
        </div>
      </section>

      <h3 className="section-h">Independent vs AI-assisted</h3>
      <section className="panel">
        {data.competencies.map((c) => (
          <div key={c.id} className="modes-row">
            <span className="mr-n">{SHORT[c.id]}<small>{c.skills ? `${c.skills} skill${c.skills === 1 ? "" : "s"} with exercises` : "exercises coming"}</small></span>
            <span className="mr-bars">
              <i className="ind" style={{ width: `${((c.independent ?? 0) / 6) * 100}%` }} />
              <i className="ai" style={{ width: `${((c.ai ?? 0) / 6) * 100}%` }} />
            </span>
            <span className="mr-v">{c.independent == null ? "–" : c.independent.toFixed(1)}</span>
          </div>
        ))}
        {data.aiEvidence === 0 && <p className="small muted" style={{ marginBottom: 0 }}>No AI-assisted evidence yet. AI-assisted mode (using a coding assistant inside the app, with your prompts and verification assessed) arrives in a later phase, and it will be scored separately.</p>}
      </section>

      <h3 className="section-h">What’s blocking the next level</h3>
      <div className="list">
        {blockers.map((s) => (
          <button key={s.id} className="listrow" onClick={() => setOpen(s.id)}>
            <span className="lvchip" style={{ background: lvlColor(s.independent.level), color: s.independent.level >= 4 ? "#fff" : "var(--ink)" }}>{s.independent.level}</span>
            <span className="lr-t"><b>{s.name}</b><small>{s.independent.next}</small></span><Icon name="arrow" />
          </button>
        ))}
      </div>

      <h3 className="section-h">Skill map <span className="small muted">tap a skill</span></h3>
      <section className="panel skillmap">
        {data.competencies.map((c) => {
          const mine = data.skills.filter((s) => s.competency === c.id);
          return (
            <div key={c.id} className="heat-row">
              <div className="heat-h">{SHORT[c.id]}</div>
              <div className="heat-cells">
                {mine.map((s) => (
                  <button key={s.id} className={`hc ${open === s.id ? "on" : ""} ${!s.hasContent ? "empty" : ""}`} title={`${s.name}: level ${s.independent.level}`}
                    style={{ background: s.hasContent ? lvlColor(s.independent.level) : undefined }} onClick={() => setOpen(s.id)}>
                    {s.hasContent ? s.independent.level : ""}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
        <div className="heat-legend">{[0, 1, 2, 3, 4, 5, 6].map((l) => <span key={l}><i style={{ background: lvlColor(l) }} />{l}</span>)}<span><i className="dashed" />no exercises yet</span></div>
        {sel && <SkillDetail s={sel} levels={data.levels} onClose={() => setOpen(null)} />}
      </section>

      <h3 className="section-h">Retention</h3>
      <section className="panel">
        {forgetting.length === 0 ? <p className="small muted" style={{ margin: 0 }}>Nothing slipping yet. Skills lose a level after 45 days without fresh proof, and each one is scheduled for reassessment.</p> : (
          <>
            <p className="small muted" style={{ marginTop: 0 }}>Slipping or due for a check:</p>
            {forgetting.slice(0, 8).map((s) => <button key={s.id} className="pw-row asbtn" onClick={() => setOpen(s.id)}><span>{s.name}</span><b>{s.independent.level < s.independent.peak ? `level ${s.independent.peak} → ${s.independent.level}` : "reassess due"}</b></button>)}
          </>
        )}
        {upcoming.length > 0 && <><div className="steplabel"><span>Upcoming reassessments</span></div>{upcoming.map((s) => <div key={s.id} className="pw-row"><span>{s.name}</span><b>{fmtDay(s.independent.reassessAt!)}</b></div>)}</>}
      </section>

      <h3 className="section-h">This week’s practice mix</h3>
      <section className="panel">
        {data.allocation.rows.map((r) => (
          <div key={r.id} className="alloc-row">
            <span className="mr-n">{SHORT[r.id]}</span>
            <span className="alloc-bar"><i style={{ width: `${r.actual}%` }} /><b style={{ left: `${r.target}%` }} title={`Target ${r.target}%`} /></span>
            <span className="mr-v">{r.actual}%<small> / {r.target}</small></span>
          </div>
        ))}
        <p className="small muted">{data.allocation.total ? `${data.allocation.basis}.` : "No practice recorded in the last 7 days."} The tick marks your target.</p>
        {editAlloc ? <AllocForm rows={data.allocation.rows} onDone={(r) => { if (r) setData({ ...data, allocation: { ...data.allocation, rows: data.allocation.rows.map((x) => ({ ...x, target: r[x.id] ?? x.target })) } }); setEditAlloc(false); }} />
          : <button className="linkbtn" onClick={() => setEditAlloc(true)}>Change target split</button>}
      </section>

      <h3 className="section-h">Interview performance</h3>
      <section className="panel">
        {data.interviews.length === 0 ? <p className="small muted" style={{ margin: 0 }}>No mock interviews yet. <Link to="/mock">Take one</Link> to start a trend.</p> : <Spark points={data.interviews.map((i) => i.score)} max={100} labels={data.interviews.map((i) => i.day)} />}
      </section>

      <div className="morelinks" style={{ marginTop: 18 }}>
        <Link to="/roadmap" className="listrow"><span className="lr-t"><b>Six-month roadmap</b><small>Monthly focus and milestones</small></span><Icon name="arrow" /></Link>
        <Link to="/history" className="listrow"><span className="lr-t"><b>History</b><small>Every reviewed answer</small></span><Icon name="arrow" /></Link>
        <Link to="/stats" className="listrow"><span className="lr-t"><b>Activity & weekly report</b><small>Time, XP, streaks</small></span><Icon name="arrow" /></Link>
      </div>

      <h3 className="section-h">Readiness forecast</h3>
      <section className="panel">
        {!data.forecast.ready ? (
          <p className="small muted" style={{ margin: 0 }}>Not enough history to forecast honestly. {data.forecast.reason}</p>
        ) : (
          <>
            <p style={{ margin: "0 0 6px" }}>By <b>{new Date(data.forecast.endDay + "T12:00:00").toLocaleDateString(undefined, { day: "numeric", month: "long" })}</b>: average level about <b>{data.forecast.projected}</b>, likely between {data.forecast.low} and {data.forecast.high}.</p>
            <p className="small muted" style={{ margin: 0 }}>Trend: {data.forecast.perWeek! >= 0 ? "+" : ""}{data.forecast.perWeek} levels/week. {data.forecast.note}</p>
          </>
        )}
        {data.forecast.history.length > 1 && <Spark points={data.forecast.history.map((h) => h.avg)} max={6} labels={data.forecast.history.map((h) => h.day)} />}
      </section>
      <Achievements />
    </>
  );
}

function SkillDetail({ s, levels, onClose }: { s: SkillP; levels: string[]; onClose: () => void }) {
  const i = s.independent;
  return (
    <div className="skilldetail">
      <div className="sd-h"><b>{s.name}</b><button className="linkbtn" onClick={onClose}>Close</button></div>
      <div className="sd-levels">{levels.map((l, n) => <span key={n} className={n <= i.level ? "on" : n <= i.peak ? "lost" : ""} title={l}>{n}</span>)}</div>
      <p className="small" style={{ margin: "8px 0 4px" }}><b>Level {i.level}: {levels[i.level]}</b>{i.peak > i.level ? ` (was ${i.peak}, fading)` : ""}</p>
      <p className="small muted" style={{ margin: 0 }}>Why: {i.why}. Evidence: {i.evidence} · confidence {i.confidence}{i.recallAccuracy != null ? ` · recall ${i.recallAccuracy}%` : ""}{i.lastAt ? ` · last ${fmtDay(i.lastAt)}` : ""}.</p>
      <div className="coach-tip" style={{ marginTop: 10 }}><b>Next level</b><span>{i.next}</span></div>
      {s.prereqs.length > 0 && <p className="small muted" style={{ marginBottom: 0 }}>Builds on: {s.prereqs.join(", ")}</p>}
    </div>
  );
}

function AllocForm({ rows, onDone }: { rows: { id: string; target: number }[]; onDone: (r: Record<string, number> | null) => void }) {
  const { toast } = useProfile();
  const [v, setV] = useState<Record<string, number>>(Object.fromEntries(rows.map((r) => [r.id, r.target])));
  const sum = Object.values(v).reduce((a, x) => a + (Number(x) || 0), 0);
  async function save(e: FormEvent) {
    e.preventDefault();
    try { await api.put("/me/allocations", { allocations: v }); toast("Target split saved"); onDone(v); } catch (err) { toast((err as Error).message); }
  }
  return (
    <form onSubmit={save} className="allocform">
      {rows.map((r) => (
        <label key={r.id}><span>{SHORT[r.id]}</span><input className="field" type="number" min={0} max={100} value={v[r.id]} onChange={(e) => setV({ ...v, [r.id]: Number(e.target.value) })} /></label>
      ))}
      <div className="row" style={{ gap: 8, alignItems: "center" }}>
        <button className="primary" style={{ marginTop: 6 }} disabled={sum !== 100}>Save</button>
        <button type="button" className="ghost" style={{ marginTop: 6 }} onClick={() => onDone(null)}>Cancel</button>
        <span className={`small ${sum === 100 ? "muted" : "err"}`}>Total {sum}%{sum !== 100 ? " (must be 100)" : ""}</span>
      </div>
    </form>
  );
}

/* ---------- charts (inline SVG, no dependencies) ---------- */
export function Radar({ comps, size, labels }: { comps: CompP[]; size: number; labels: boolean }) {
  const n = comps.length, cx = size / 2, cy = size / 2, R = size / 2 - (labels ? 46 : 8);
  const pt = (i: number, v: number) => { const a = -Math.PI / 2 + (i / n) * Math.PI * 2; return [cx + Math.cos(a) * R * (v / 6), cy + Math.sin(a) * R * (v / 6)]; };
  const poly = (f: (c: CompP) => number | null) => comps.map((c, i) => pt(i, f(c) ?? 0).join(",")).join(" ");
  return (
    <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} className="radar" role="img" aria-label="Competency radar">
      {[2, 4, 6].map((r) => <polygon key={r} points={comps.map((_, i) => pt(i, r).join(",")).join(" ")} className="grid" />)}
      {comps.map((_, i) => { const [x, y] = pt(i, 6); return <line key={i} x1={cx} y1={cy} x2={x} y2={y} className="grid" />; })}
      {comps.some((c) => (c.ai ?? 0) > 0) && <polygon points={poly((c) => c.ai)} className="ai" />}
      <polygon points={poly((c) => c.independent)} className="ind" />
      {labels && comps.map((c, i) => {
        const [x, y] = pt(i, 7.4);
        return <text key={c.id} x={x} y={y} textAnchor={Math.abs(x - cx) < 6 ? "middle" : x > cx ? "start" : "end"} dominantBaseline="middle" className={c.independent == null ? "muted" : ""}>{SHORT[c.id]}</text>;
      })}
    </svg>
  );
}

function Spark({ points, max, labels }: { points: number[]; max: number; labels: string[] }) {
  if (points.length < 2) return <p className="small muted">{points.length === 1 ? `One data point so far: ${points[0]}.` : "No data yet."}</p>;
  const W = 320, H = 80, P = 6;
  const x = (i: number) => P + (i / (points.length - 1)) * (W - 2 * P), y = (v: number) => H - P - (v / max) * (H - 2 * P);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="trend-svg" preserveAspectRatio="none" role="img" aria-label={`From ${points[0]} to ${points[points.length - 1]}, ${labels[0]} to ${labels[labels.length - 1]}`}>
      <path d={points.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(" ")} className="line" />
      <circle cx={x(points.length - 1)} cy={y(points[points.length - 1])} r={3.5} className="dot" />
    </svg>
  );
}
