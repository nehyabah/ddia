import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useLoad } from "../state";
import { Pic } from "../components/Art";
import { Icon } from "../components/ui";
import { Library } from "./Home";
import { CheckRow, type Roadmap } from "./Career";

type It = { kind: string; id: string; title: string; to: string; done: boolean; level?: string };
type Sk = { id: string; name: string; competency: string; level: number; next: string; quick: It[]; deep: It[]; counts: { quick: number; deep: number; done: number } };
type Data = { competencies: { id: string; name: string; level: number | null }[]; skills: Sk[] };
const KIND_LABEL: Record<string, string> = { chapter: "Reading & quiz", estimation: "Estimation", coding: "Coding", design: "Design", practical: "Practical", mongo: "MongoDB", ladder: "Debugging", pr: "Code review", repo: "Repository", verify: "Verify AI code", aispec: "Agent spec", aicompare: "Compare", behavioral: "Behavioural", deepdive: "Deep dive", why: "Why us" };
const lvlColor = (l: number) => ["var(--surface3)", "#C9D6F5", "#9DB5EE", "#6E92E4", "#3F6FD9", "#2457D6", "#173C9E"][Math.max(0, Math.min(6, l))];

type Tile = { to: string; label: string; pic: string; img?: string };
const GROUPS: { name: string; tiles: Tile[] }[] = [
  { name: "Foundations", tiles: [{ to: "/chapter", label: "Reading", pic: "file-text" }, { to: "/estimation", label: "Estimation", pic: "calender" }] },
  { name: "Coding", tiles: [{ to: "/coding", label: "Coding", pic: "computer" }, { to: "/debug", label: "Debugging", pic: "fire" }] },
  { name: "Systems", tiles: [{ to: "/design", label: "Design", pic: "chart" }, { to: "/practical", label: "Practical", pic: "lock" }] },
  { name: "Real-world", tiles: [{ to: "/repos", label: "Repositories", pic: "folder" }, { to: "/pr", label: "Code review", pic: "copy" }] },
  { name: "AI", tiles: [{ to: "/ai", label: "AI-assisted", pic: "orb", img: "/art/orb.webp" }] },
];
const sameTrack = (tile: string, goal: string) => (tile === "/chapter" ? goal.startsWith("/chapter") : goal === tile);

/** This month's roadmap goals first, then every track grouped, tagged with the month it is due. */
function MonthFocus() {
  const { data } = useLoad(() => api.get<Roadmap>("/roadmap"), []);
  if (!data) return null;
  const m = data.months[data.current];
  // First month (from now) whose goals use a track; tracks the plan never needs again get no tag.
  const dueMonth = (to: string) => data.months.slice(data.current).find((x) => x.weeks.some((w) => w.checks.some((c) => sameTrack(to, c.to))))?.n;
  const goals = [...m.checks, ...data.carried.filter((c) => !m.checks.some((x) => x.label === c.label))];
  return (
    <>
      <section className="panel monthfocus">
        <div className="eyebrow">This month · Month {m.n}: {m.title}</div>
        <p className="small muted" style={{ margin: "4px 0 8px" }}>{m.done}/{m.total} month goals done. Week {data.thisWeek.n} is <Link to="/">on Today</Link>.</p>
        <div className="checks">{goals.map((c) => <CheckRow key={c.label} c={c} />)}</div>
      </section>
      {GROUPS.map((g) => (
        <div key={g.name}>
          <div className="steplabel"><span>{g.name}</span></div>
          <div className="quickgrid">
            {g.tiles.map((t) => {
              const n = dueMonth(t.to);
              const now = n === m.n;
              const to = t.to === "/chapter" ? "/practise?tab=library" : t.to;
              return (
                <Link key={t.to} to={to} className={`qg ${now ? "now" : ""}`} onClick={t.to === "/chapter" ? (e) => { e.preventDefault(); window.dispatchEvent(new Event("ddia:library")); } : undefined}>
                  <span className="pt-ic">{t.img ? <img src={t.img} alt="" style={{ width: "100%" }} /> : <Pic name={t.pic} plain />}</span>
                  <b>{t.label}</b>
                  {n && <small className={`qg-tag ${now ? "now" : ""}`}>{now ? "This month" : `Month ${n}`}</small>}
                </Link>
              );
            })}
          </div>
        </div>
      ))}
    </>
  );
}

/** Practise: everything organised by competency and skill, split into quick revision and deep engineering work. */
export function PractisePage() {
  const { data } = useLoad(() => api.get<Data>("/practise"), []);
  const [mode, setMode] = useState<"deep" | "quick">("deep");
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [tab, setTab] = useState<"skills" | "library">(() => (new URLSearchParams(location.search).get("tab") === "library" ? "library" : "skills"));
  useEffect(() => {
    const go = () => { setTab("library"); document.getElementById("practise-tabs")?.scrollIntoView({ behavior: "smooth" }); };
    window.addEventListener("ddia:library", go);
    return () => window.removeEventListener("ddia:library", go);
  }, []);
  if (!data) return <div className="center">Loading…</div>;
  return (
    <>
      <h2>Practise</h2>
      <p className="lede">Start with this month’s goals. Every track is below, tagged with the month the roadmap gets to it.</p>
      <MonthFocus />
      {!all && tab !== "library" ? (
        <button className="ghost" id="practise-tabs" style={{ width: "100%", marginTop: 8 }} onClick={() => setAll(true)}>Browse every exercise by skill</button>
      ) : (<>
      <div className="seg" id="practise-tabs">
        <button className={tab === "skills" ? "on" : ""} onClick={() => setTab("skills")}>By skill</button>
        <button className={tab === "library" ? "on" : ""} onClick={() => setTab("library")}>Reading library</button>
      </div>
      {tab === "library" ? <Library /> : (
        <>
          <div className="seg">
            <button className={mode === "deep" ? "on" : ""} onClick={() => setMode("deep")}>Deep work</button>
            <button className={mode === "quick" ? "on" : ""} onClick={() => setMode("quick")}>Quick revision</button>
          </div>
          {data.competencies.map((c) => {
            const skills = data.skills.filter((s) => s.competency === c.id);
            const withItems = skills.filter((s) => s.counts[mode] > 0);
            return (
              <section key={c.id} className="comp">
                <h3 className="section-h">{c.name} <span className="small muted">{c.level == null ? "no exercises yet" : `level ${c.level.toFixed(1)}`}</span></h3>
                {withItems.length === 0 ? <p className="small muted" style={{ marginTop: -4 }}>{mode === "deep" ? "Deep exercises for this competency are coming in a later phase." : "No quick revision here yet."}</p> : (
                  <div className="list">
                    {withItems.map((s) => {
                      const items = s[mode];
                      const isOpen = open === `${s.id}|${mode}`;
                      return (
                        <div key={s.id} className={`panel skillrow ${isOpen ? "open" : ""}`}>
                          <button className="qrow-h" onClick={() => setOpen(isOpen ? null : `${s.id}|${mode}`)} aria-expanded={isOpen}>
                            <span className="lvchip" style={{ background: lvlColor(s.level), color: s.level >= 4 ? "#fff" : "var(--ink)" }}>{s.level}</span>
                            <span className="lr-t"><b>{s.name}</b><small>{s.counts[mode]} {mode === "deep" ? "exercises" : "revision sets"} · {s.next}</small></span>
                          </button>
                          {isOpen && (
                            <div className="qrow-b">
                              {items.map((it) => (
                                <Link key={`${it.kind}-${it.id}`} to={it.to} className={`exrow ${it.done ? "done" : ""}`}>
                                  <span className="ex-k">{KIND_LABEL[it.kind] ?? it.kind}</span>
                                  <span className="ex-t">{it.title}{it.level ? <small> · {it.level}</small> : null}</span>
                                  {it.done ? <span className="donemark"><Icon name="check" size={12} /></span> : <Icon name="arrow" size={14} />}
                                </Link>
                              ))}
                              {s.counts[mode] > items.length && <p className="small muted" style={{ margin: "6px 0 0" }}>Showing {items.length} of {s.counts[mode]}, unfinished first.</p>}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </>
      )}
      </>)}
    </>
  );
}

/** Interview: formats you'll face, mocks, and the optional company layer. */
export function InterviewPage() {
  const tiles: { to: string; title: string; sub: string; icon: string }[] = [
    { to: "/mock", title: "Mock interview", sub: "Timed, mixed formats", icon: "target" },
    { to: "/behavioral", title: "Behavioural", sub: "STAR story bank", icon: "boy" },
    { to: "/deepdive", title: "Project deep dive", sub: "Your strongest project", icon: "file-text" },
    { to: "/design", title: "System design", sub: "System, OOD & API", icon: "chart" },
    { to: "/whyus", title: "Why us", sub: "And questions to ask", icon: "bulb" },
    { to: "/applications", title: "Applications", sub: "Roles, rounds, reflections", icon: "mail" },
  ];
  return (
    <>
      <h2>Interview</h2>
      <p className="lede">Interview formats and preparation. Company-specific material is an optional final layer: switch packs on under Companies.</p>
      <div className="preptiles">
        {tiles.map((t) => (
          <Link key={t.to} to={t.to} className="preptile"><span className="pt-ic"><Pic name={t.icon} plain /></span><b>{t.title}</b><small>{t.sub}</small></Link>
        ))}
      </div>
      <h3 className="section-h">Company packs <span className="small muted">optional</span></h3>
      <Link to="/companies" className="listrow"><span className="lr-t"><b>MongoDB · Microsoft · Stripe</b><small>Loops, values, company-flavoured questions; the MongoDB pack also unlocks its database track and query lab</small></span><Icon name="arrow" /></Link>
      <Link to="/readiness" className="listrow"><span className="lr-t"><b>Interview readiness (legacy score)</b><small>The older 0–100 score; Progress now tracks real skill levels</small></span><Icon name="arrow" /></Link>
    </>
  );
}
