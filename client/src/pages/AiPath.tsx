import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, type Badge } from "../api";
import { useLoad, useProfile } from "../state";
import { runWorker } from "../components/Editor";
import { Prose } from "../components/CodeView";
import { GradeBox } from "../components/GradeBox";
import { Icon } from "../components/ui";

type PFile = { path: string; code: string };
type Test = { name: string; call: string; expected: unknown };
type Run = { results: { name: string; ok: boolean; got?: string; expected: string; error?: string }[]; logs: string[] };
const worker = () => new Worker(new URL("../workers/codeRunner.ts", import.meta.url), { type: "module" });
const program = (files: PFile[]) => files.map((f) => `// ---- ${f.path}\n${f.code}`).join("\n\n");

type Hub = { verify: { id: string; title: string; level: string; defects: number; solved: boolean; exposed: number }[]; specs: { id: string; title: string; level: string; best: number | null }[]; compares: { id: string; title: string; level: string; done: boolean; correct: boolean }[] };

export function AiHub() {
  const { data } = useLoad(() => api.get<Hub>("/aipath"), []);
  if (!data) return <div className="center">Loading…</div>;
  return (
    <>
      <Link to="/practise" className="back"><Icon name="back" />Practise</Link>
      <h2>AI-assisted engineering</h2>
      <p className="lede">Use AI to go faster without giving up ownership: specify work for agents, verify what they produce, choose between implementations, and build reliable LLM features. The in-app assistant is available inside repository challenges, debugging and coding.</p>
      <div className="list">
        <Link to="/repos" className="listrow"><span className="lr-t"><b>Build LLM features</b><small>Repository challenges in the “AI features” category: structured output, tools, retrieval, fallbacks, cost</small></span><Icon name="arrow" /></Link>
        <Link to="/practise" className="listrow"><span className="lr-t"><b>Read: AI1 & AI2 chapters</b><small>Practise → Reading library</small></span><Icon name="arrow" /></Link>
      </div>
      <h3 className="section-h">Verify the AI’s code <span className="small muted">write tests that expose its bugs</span></h3>
      <div className="list">{data.verify.map((v) => <Link key={v.id} to={`/ai/verify/${v.id}`} className="listrow"><span className="lr-t"><b>{v.title}</b><small><span className={`lvl ${v.level}`}>{v.level}</span> · {v.exposed}/{v.defects} defects exposed</small></span>{v.solved ? <span className="donemark"><Icon name="check" size={13} /></span> : <Icon name="arrow" />}</Link>)}</div>
      <h3 className="section-h">Specify work for an agent</h3>
      <div className="list">{data.specs.map((s) => <Link key={s.id} to={`/ai/spec/${s.id}`} className="listrow"><span className="lr-t"><b>{s.title}</b><small><span className={`lvl ${s.level}`}>{s.level}</span>{s.best != null ? ` · best ${s.best}/10` : ""}</small></span>{(s.best ?? 0) >= 7 ? <span className="donemark"><Icon name="check" size={13} /></span> : <Icon name="arrow" />}</Link>)}</div>
      <h3 className="section-h">Compare implementations</h3>
      <div className="list">{data.compares.map((c) => <Link key={c.id} to={`/ai/compare/${c.id}`} className="listrow"><span className="lr-t"><b>{c.title}</b><small><span className={`lvl ${c.level}`}>{c.level}</span>{c.done ? (c.correct ? " · picked the best" : " · picked another") : ""}</small></span>{c.correct ? <span className="donemark"><Icon name="check" size={13} /></span> : <Icon name="arrow" />}</Link>)}</div>
    </>
  );
}

type VDetail = { id: string; title: string; level: string; task: string; agentNote: string; aiFiles: PFile[]; agentTests: Test[]; fn: string; defectCount: number; attempts: number; exposed: number; solved: boolean; tests: Test[];
  reveal: { defects: { id: string; title: string; category: string; explanation: string }[]; exampleTests: Test[] } | null };
type Row = { name: string; call: string; expected: string };

export function VerifyPlay() {
  const { id } = useParams();
  const { reward, toast } = useProfile();
  const { data, setData } = useLoad(() => api.get<VDetail>(`/aipath/verify/${id}`), [id]);
  const [rows, setRows] = useState<Row[]>([{ name: "", call: "", expected: "" }]);
  const [result, setResult] = useState<{ perTest: { name: string; onReference: boolean; onAi: boolean; exposes: string[] }[]; exposed: number; total: number } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (data?.tests?.length) setRows((data.tests as Test[]).map((t) => ({ name: t.name, call: t.call, expected: JSON.stringify(t.expected) }))); }, [data?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return <div className="center">Loading…</div>;

  async function check() {
    let tests: Test[];
    try { tests = rows.filter((r) => r.call.trim()).map((r, i) => ({ name: r.name || `test ${i + 1}`, call: r.call, expected: JSON.parse(r.expected) })); }
    catch { toast("Each expected value must be valid JSON (e.g. 3, \"text\", [1,2], {\"ok\":true})."); return; }
    if (!tests.length) { toast("Write at least one test."); return; }
    setBusy(true);
    try {
      const kit = await api.post<{ reference: PFile[]; variants: { id: string; files: PFile[] }[] }>(`/aipath/verify/${data!.id}/kit`);
      const run = (files: PFile[]) => runWorker<Run>(worker, { code: program(files), tests }, 15000);
      const [ref, onAi, ...vars] = await Promise.all([run(kit.reference), run(data!.aiFiles), ...kit.variants.map((v) => run(v.files))]);
      const perTest = tests.map((t, i) => ({ name: t.name, onReference: ref.results[i].ok, onAi: onAi.results[i].ok,
        exposes: kit.variants.filter((_, k) => ref.results[i].ok && !vars[k].results[i].ok).map((v) => v.id) }));
      const exposedIds = [...new Set(perTest.flatMap((p) => p.exposes))];
      const failingOnReference = perTest.filter((p) => !p.onReference).length;
      const r = await api.post<{ exposed: number; total: number; solved: boolean; xp: number; newBadges: Badge[]; reveal: VDetail["reveal"] }>(`/aipath/verify/${data!.id}/result`, { exposed: exposedIds, failingOnReference, tests });
      setResult({ perTest, exposed: r.exposed, total: r.total });
      if (r.xp) reward(r.xp, r.newBadges);
      setData({ ...data!, solved: r.solved || data!.solved, exposed: Math.max(data!.exposed, r.exposed), attempts: data!.attempts + 1, reveal: r.reveal ?? data!.reveal });
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <>
      <Link to="/ai" className="back"><Icon name="back" />AI-assisted engineering</Link>
      <div className="chips" style={{ marginBottom: 6 }}><span className="chip">Verify AI code</span><span className={`chip lvl ${data.level}`}>{data.level}</span>{data.solved && <span className="done-tag"><Icon name="check" size={11} />All defects exposed</span>}</div>
      <h2>{data.title}</h2>
      <section className="panel"><div className="steplabel" style={{ marginTop: 0 }}><span>What was asked</span></div><Prose text={data.task} /></section>
      <section className="panel agentnote"><div className="steplabel" style={{ marginTop: 0 }}><span>The agent says</span></div><Prose text={data.agentNote} /></section>
      {data.aiFiles.map((f) => <div key={f.path}><div className="steplabel"><span>{f.path} (AI-generated)</span></div><pre className="code prosecode small-code">{f.code}</pre></div>)}
      <details className="panel"><summary className="small"><b>The agent’s own tests</b> ({data.agentTests.length}, all passing)</summary><pre className="code prosecode small-code">{data.agentTests.map((t) => `${t.call}  // → ${JSON.stringify(t.expected)}`).join("\n")}</pre></details>
      <section className="panel">
        <h3 style={{ marginTop: 0 }}>Your tests</h3>
        <p className="small muted">The code contains {data.defectCount} defects. Write tests against <code className="ic">{data.fn}</code> that a correct implementation passes but this one fails. Each test is one expression and the JSON you expect back.</p>
        {rows.map((r, i) => (
          <div key={i} className="testrow">
            <input className="field" value={r.name} onChange={(e) => setRows(rows.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)))} placeholder={`test ${i + 1} name (optional)`} />
            <input className="field mono" value={r.call} onChange={(e) => setRows(rows.map((x, k) => (k === i ? { ...x, call: e.target.value } : x)))} placeholder={`${data.fn.split(/[ ,]/)[0]}(...)`} />
            <input className="field mono" value={r.expected} onChange={(e) => setRows(rows.map((x, k) => (k === i ? { ...x, expected: e.target.value } : x)))} placeholder="expected JSON" />
            {result?.perTest[i] && <small className={result.perTest[i].exposes.length ? "okmsg" : !result.perTest[i].onReference ? "err" : "muted"}>
              {!result.perTest[i].onReference ? "Fails on a correct implementation too: check your expected value." : result.perTest[i].exposes.length ? `Exposes ${result.perTest[i].exposes.length} defect${result.perTest[i].exposes.length === 1 ? "" : "s"}` : "Passes everywhere: doesn’t catch anything"}</small>}
          </div>
        ))}
        <div className="row" style={{ gap: 8 }}>
          <button className="ghost" onClick={() => setRows([...rows, { name: "", call: "", expected: "" }])}>Add test</button>
          <button className="primary" onClick={check} disabled={busy}>{busy ? "Checking…" : "Check my tests"}</button>
        </div>
        {result && <p className="small" style={{ marginBottom: 0 }}><b>{result.exposed}/{result.total} defects exposed.</b></p>}
      </section>
      {data.reveal && (
        <details className="panel" open={data.solved}>
          <summary><b>The planted defects</b></summary>
          {data.reveal.defects.map((d) => <div key={d.id} className="issue found"><div className="is-h"><span className="sev sev-major">{d.category}</span><b>{d.title}</b></div><p className="small">{d.explanation}</p></div>)}
          <div className="steplabel"><span>Example tests that catch them</span></div>
          <pre className="code prosecode small-code">{data.reveal.exampleTests.map((t) => `${t.call}  // → ${JSON.stringify(t.expected)}`).join("\n")}</pre>
        </details>
      )}
    </>
  );
}

export function SpecPlay() {
  const { id } = useParams();
  const { data } = useLoad(() => api.get<{ id: string; title: string; level: string; task: string; goal: string }>(`/aipath/spec/${id}`), [id]);
  if (!data) return <div className="center">Loading…</div>;
  return (
    <>
      <Link to="/ai" className="back"><Icon name="back" />AI-assisted engineering</Link>
      <div className="chips" style={{ marginBottom: 6 }}><span className="chip">Spec for an agent</span><span className={`chip lvl ${data.level}`}>{data.level}</span></div>
      <h2>{data.title}</h2>
      <section className="panel"><Prose text={data.task} /></section>
      <section className="panel">
        <h3 style={{ marginTop: 0 }}>{data.goal}</h3>
        <GradeBox kind={"aispec" as never} id={data.id} title="Your spec" placeholder={"Goal:\nContext to give the agent:\nConstraints / don't change:\nAcceptance criteria:\nEdge cases:\nSteps / checkpoints:\nHow you'll verify:"} />
      </section>
    </>
  );
}

type CDetail = { id: string; title: string; level: string; task: string; options: { label: string; author: string; code: string; i: number }[]; choice: number | null; reveal: { best: number; reasons: string[] } | null };
export function ComparePlay() {
  const { id } = useParams();
  const { reward } = useProfile();
  const { data, setData } = useLoad(() => api.get<CDetail>(`/aipath/compare/${id}`), [id]);
  const [pick, setPick] = useState<number | null>(null);
  if (!data) return <div className="center">Loading…</div>;
  async function choose() {
    const r = await api.post<{ correct: boolean; best: number; reasons: string[]; xp: number; newBadges: Badge[] }>(`/aipath/compare/${data!.id}`, { choice: pick });
    if (r.xp) reward(r.xp, r.newBadges);
    setData({ ...data!, choice: pick, reveal: { best: r.best, reasons: r.reasons } });
  }
  const chosen = data.choice ?? pick;
  return (
    <>
      <Link to="/ai" className="back"><Icon name="back" />AI-assisted engineering</Link>
      <div className="chips" style={{ marginBottom: 6 }}><span className="chip">Compare implementations</span><span className={`chip lvl ${data.level}`}>{data.level}</span></div>
      <h2>{data.title}</h2>
      <section className="panel"><Prose text={data.task} /></section>
      {data.options.map((o) => (
        <button key={o.label} className={`panel optcode ${chosen === o.i ? "on" : ""} ${data.reveal ? (o.i === data.reveal.best ? "best" : chosen === o.i ? "wrong" : "") : ""}`} disabled={!!data.reveal} onClick={() => setPick(o.i)}>
          <div className="steplabel" style={{ marginTop: 0 }}><span>Option {o.label} · {o.author}</span>{data.reveal && o.i === data.reveal.best && <span className="n">best</span>}</div>
          <pre className="code prosecode small-code">{o.code}</pre>
        </button>
      ))}
      {!data.reveal ? <button className="primary" style={{ width: "100%" }} disabled={pick == null} onClick={choose}>Merge this one</button> : (
        <section className="panel">
          <h3 style={{ marginTop: 0 }}>{data.choice === data.reveal.best ? "Good call." : `Option ${data.options.find((o) => o.i === data.reveal!.best)?.label} was the better merge.`}</h3>
          <ul className="tidy small">{data.reveal.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
          <GradeBox kind={"aicompare" as never} id={data.id} title="Justify the choice" placeholder="Why this one should merge and what's wrong with the others (correctness, edge cases, security, maintainability, tests)…" />
        </section>
      )}
    </>
  );
}
