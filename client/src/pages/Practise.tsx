import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useLoad } from "../state";
import { Pic } from "../components/Art";
import { Icon } from "../components/ui";
import { Library } from "./Home";

type It = { kind: string; id: string; title: string; to: string; done: boolean; level?: string };
type Sk = { id: string; name: string; competency: string; level: number; next: string; quick: It[]; deep: It[]; counts: { quick: number; deep: number; done: number } };
type Data = { competencies: { id: string; name: string; level: number | null }[]; skills: Sk[] };
const KIND_LABEL: Record<string, string> = { chapter: "Reading & quiz", java: "Mini debugging", puzzle: "Puzzle", estimation: "Estimation", coding: "Coding", design: "Design", practical: "Practical", mongo: "MongoDB", ladder: "Debugging", pr: "Code review", repo: "Repository", verify: "Verify AI code", aispec: "Agent spec", aicompare: "Compare", behavioral: "Behavioural", deepdive: "Deep dive", why: "Why us" };
const lvlColor = (l: number) => ["var(--surface3)", "#C9D6F5", "#9DB5EE", "#6E92E4", "#3F6FD9", "#2457D6", "#173C9E"][Math.max(0, Math.min(6, l))];

/** Practise: everything organised by competency and skill, split into quick revision and deep engineering work. */
export function PractisePage() {
  const { data } = useLoad(() => api.get<Data>("/practise"), []);
  const [mode, setMode] = useState<"deep" | "quick">("deep");
  const [open, setOpen] = useState<string | null>(null);
  const [tab, setTab] = useState<"skills" | "library">("skills");
  if (!data) return <div className="center">Loading…</div>;
  return (
    <>
      <h2>Practise</h2>
      <p className="lede">Organised by engineering skill. <b>Deep</b> work builds real proficiency (coding, debugging, design, practical rounds). <b>Quick</b> revision keeps things fresh on your phone.</p>
      <div className="quickgrid">
        <Link to="/coding" className="qg"><span className="pt-ic"><Pic name="computer" plain /></span><b>Coding</b></Link>
        <Link to="/ai" className="qg"><span className="pt-ic"><img src="/art/orb.webp" alt="" style={{ width: "100%" }} /></span><b>AI-assisted</b></Link>
        <Link to="/repos" className="qg"><span className="pt-ic"><Pic name="folder" plain /></span><b>Repositories</b></Link>
        <Link to="/practical" className="qg"><span className="pt-ic"><Pic name="lock" plain /></span><b>Practical</b></Link>
        <Link to="/design" className="qg"><span className="pt-ic"><Pic name="chart" plain /></span><b>Design</b></Link>
        <Link to="/debug" className="qg"><span className="pt-ic"><Pic name="fire" plain /></span><b>Debugging</b></Link>
        <Link to="/pr" className="qg"><span className="pt-ic"><Pic name="file-text" plain /></span><b>Code review</b></Link>
        <Link to="/java" className="qg"><span className="pt-ic"><Pic name="flash" plain /></span><b>Mini bugs</b></Link>
        <Link to="/puzzles" className="qg"><span className="pt-ic"><Pic name="bulb" plain /></span><b>Puzzles</b></Link>
        <Link to="/estimation" className="qg"><span className="pt-ic"><Pic name="calender" plain /></span><b>Estimation</b></Link>
      </div>
      <div className="seg">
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
