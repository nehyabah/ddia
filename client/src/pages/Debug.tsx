import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, type Badge } from "../api";
import { useLoad, useProfile } from "../state";
import { Editor, runWorker } from "../components/Editor";
import { Prose } from "../components/CodeView";
import { GradeBox } from "../components/GradeBox";
import { Icon } from "../components/ui";
import { Assistant } from "../components/Assistant";

/* ====================== debugging ladder ====================== */
type PFile = { path: string; code: string };
type LItem = { id: string; level: number; title: string; difficulty: string; locked: boolean; solved: boolean; runs: number; hints: number };
type Reveal = { fixedFiles: PFile[]; rootCause: string; keyPoints: string[] };
type LDetail = {
  id: string; level: number; title: string; difficulty: string; ticket: string; evidence: { kind: string; title: string; body: string }[];
  tests: { name: string; call: string; expected: unknown }[]; files: PFile[]; original: PFile[];
  hypothesis: string; rootCause: string; runs: number; hintsUsed: number; hints: string[]; hintsTotal: number; solved: boolean; reveal: Reveal | null;
};
type Run = { results: { name: string; ok: boolean; got?: string; expected: string; error?: string; ms: number }[]; logs: string[] };
const LEVEL_NAMES = ["", "Single-function logic", "Failing unit tests", "Multi-file defects", "Async execution", "API & database failures", "Memory & performance", "Concurrency & races", "Distributed failures", "Unfamiliar repository", "Production incident"];

export function DebugList() {
  const { data } = useLoad(() => api.get<{ openLevel: number; items: LItem[] }>("/debug"), []);
  if (!data) return <div className="center">Loading…</div>;
  const levels = [...new Set(data.items.map((i) => i.level))];
  return (
    <>
      <Link to="/practise" className="back"><Icon name="back" />Practise</Link>
      <h2>Debugging ladder</h2>
      <p className="lede">Ten levels, from a single function to a production incident. Investigate the evidence, commit to a hypothesis, fix it until the tests pass, then explain the root cause. Solve a level to open the next.</p>
      {levels.map((lv) => {
        const its = data.items.filter((i) => i.level === lv);
        const locked = its.every((i) => i.locked);
        return (
          <section key={lv} className={`ladder-lv ${locked ? "locked" : ""}`}>
            <h3 className="section-h"><span className="lv-n">{lv}</span>{LEVEL_NAMES[lv]} <span className="small muted">{its.filter((i) => i.solved).length}/{its.length}</span></h3>
            {locked ? <p className="small muted" style={{ marginTop: -4 }}><Icon name="lock" size={12} /> Solve a level {lv - 1} exercise to open this level.</p> : (
              <div className="list">
                {its.map((i) => (
                  <Link key={i.id} to={`/debug/${i.id}`} className="listrow">
                    <span className="lr-t"><b>{i.title}</b><small><span className={`lvl ${i.difficulty}`}>{i.difficulty}</span>{i.runs ? ` · ${i.runs} run${i.runs === 1 ? "" : "s"}` : ""}{i.hints ? ` · ${i.hints} hint${i.hints === 1 ? "" : "s"}` : ""}</small></span>
                    {i.solved ? <span className="donemark"><Icon name="check" size={13} /></span> : <Icon name="arrow" />}
                  </Link>
                ))}
              </div>
            )}
          </section>
        );
      })}
    </>
  );
}

export function DebugPlay() {
  const { id } = useParams();
  const nav = useNavigate();
  const { reward, toast } = useProfile();
  const { data, setData } = useLoad(() => api.get<LDetail>(`/debug/${id}`), [id]);
  const [step, setStep] = useState<"investigate" | "hypothesis" | "fix" | "explain">("investigate");
  const [files, setFiles] = useState<PFile[]>([]);
  const [tab, setTab] = useState(0);
  const [hyp, setHyp] = useState("");
  const [rc, setRc] = useState("");
  const [run, setRun] = useState<Run | null>(null);
  const [busy, setBusy] = useState(false);
  const loaded = useRef("");

  useEffect(() => {
    if (!data || loaded.current === data.id) return;
    loaded.current = data.id;
    setFiles(data.files); setHyp(data.hypothesis); setRc(data.rootCause); setRun(null); setTab(0);
    setStep(data.solved ? "explain" : data.hypothesis.trim().length >= 15 ? "fix" : "investigate");
  }, [data]);
  // Autosave notes and code.
  useEffect(() => { if (!data || loaded.current !== data.id) return; const t = setTimeout(() => api.put(`/debug/${data.id}/notes`, { hypothesis: hyp, rootCause: rc }).catch(() => {}), 900); return () => clearTimeout(t); }, [hyp, rc]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!data || loaded.current !== data.id) return; const t = setTimeout(() => api.put(`/debug/${data.id}/work`, { work: files }).catch(() => {}), 1200); return () => clearTimeout(t); }, [files]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!data) return <div className="center">Loading…</div>;
  const hypOk = hyp.trim().length >= 15;

  async function runTests() {
    if (!data) return;
    setBusy(true);
    try {
      await api.put(`/debug/${data.id}/notes`, { hypothesis: hyp });
      const program = files.map((f) => `// ---- ${f.path}\n${f.code}`).join("\n\n");
      const r = await runWorker<Run>(() => new Worker(new URL("../workers/codeRunner.ts", import.meta.url), { type: "module" }), { code: program, tests: data.tests }, 20000);
      setRun(r);
      const passed = r.results.filter((x) => x.ok).length;
      const res = await api.post<{ solved: boolean; runs: number; xp: number; newBadges: Badge[]; reveal: Reveal | null }>(`/debug/${data.id}/run`, { passed, work: files });
      if (res.xp) reward(res.xp, res.newBadges);
      setData({ ...data, solved: res.solved, runs: res.runs, reveal: res.reveal ?? data.reveal });
      if (res.solved && !data.solved) { toast("Fixed. Now explain the root cause."); setStep("explain"); }
    } catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  }
  async function hint() {
    if (!data || !confirm("Hints are recorded and reduce the credit for this exercise. Take one?")) return;
    const r = await api.post<{ hints: string[] }>(`/debug/${data.id}/hint`);
    setData({ ...data, hints: r.hints, hintsUsed: r.hints.length });
  }
  const passed = run?.results.filter((x) => x.ok).length ?? 0;
  const steps = [["investigate", "Investigate"], ["hypothesis", "Hypothesis"], ["fix", "Fix & verify"], ["explain", "Root cause"]] as const;

  return (
    <>
      <Link to="/debug" className="back"><Icon name="back" />Debugging ladder</Link>
      <div className="chips" style={{ marginBottom: 6 }}><span className="chip">Level {data.level} · {LEVEL_NAMES[data.level]}</span><span className={`chip lvl ${data.difficulty}`}>{data.difficulty}</span>{data.solved && <span className="done-tag"><Icon name="check" size={11} />Fixed</span>}</div>
      <h2>{data.title}</h2>
      <div className="stepper">
        {steps.map(([k, l], i) => {
          const disabled = (k === "fix" && !hypOk) || (k === "explain" && !data.solved);
          return <button key={k} className={`${step === k ? "on" : ""} ${disabled ? "dis" : ""}`} disabled={disabled} onClick={() => setStep(k)}><span>{i + 1}</span>{l}</button>;
        })}
      </div>

      {step === "investigate" && (
        <>
          <section className="panel"><div className="steplabel" style={{ marginTop: 0 }}><span>Ticket</span></div><Prose text={data.ticket} /></section>
          <div className="steplabel"><span>Evidence</span><span className="n">decide what’s relevant</span></div>
          <div className="list">
            {data.evidence.map((ev, i) => (
              <details key={i} className="panel evidence">
                <summary><span className={`evk ek-${ev.kind}`}>{ev.kind}</span><b>{ev.title}</b></summary>
                <pre className="console">{ev.body}</pre>
              </details>
            ))}
          </div>
          <details className="panel"><summary className="small"><b>Code</b> ({data.files.length} files) and tests ({data.tests.length})</summary>
            {data.original.map((f) => <div key={f.path}><div className="steplabel"><span>{f.path}</span></div><pre className="code prosecode small-code">{f.code}</pre></div>)}
            <div className="steplabel"><span>Tests</span></div>
            <pre className="code prosecode small-code">{data.tests.map((t) => `// ${t.name}\n${t.call}\n// expect ${JSON.stringify(t.expected)}`).join("\n\n")}</pre>
          </details>
          <button className="primary" style={{ width: "100%" }} onClick={() => setStep("hypothesis")}>I have a theory<Icon name="arrow" /></button>
        </>
      )}

      {step === "hypothesis" && (
        <section className="panel">
          <h3 style={{ marginTop: 0 }}>What do you think is wrong?</h3>
          <p className="small muted">Commit to a hypothesis before touching the code: which evidence points where, and what mechanism would produce this symptom. You can revise it later.</p>
          <textarea className="field" rows={5} value={hyp} onChange={(e) => setHyp(e.target.value)} placeholder="e.g. The refund total is computed from the original amount, not the remaining balance, because…" />
          <button className="primary" disabled={!hypOk} onClick={() => setStep("fix")}>Start fixing<Icon name="arrow" /></button>
        </section>
      )}

      {step === "fix" && (
        <>
          <Assistant kind="ladder" id={data.id} files={files} />
          <div className="hypnote small"><b>Your hypothesis:</b> {hyp} <button className="linkbtn" onClick={() => setStep("hypothesis")}>edit</button></div>
          <div className="seg scrollseg filetabs">{files.map((f, i) => <button key={f.path} className={tab === i ? "on" : ""} onClick={() => setTab(i)}>{f.path}</button>)}</div>
          {files[tab] && <Editor value={files[tab].code} onChange={(v) => setFiles(files.map((f, i) => (i === tab ? { ...f, code: v } : f)))} rows={18} />}
          <div className="row" style={{ gap: 8, alignItems: "center" }}>
            <button className="primary" onClick={runTests} disabled={busy}>{busy ? "Running…" : "Run tests"}</button>
            <button className="ghost" onClick={() => { if (confirm("Reset your changes to the original code?")) setFiles(data.original); }}>Reset</button>
            {data.hintsUsed < data.hintsTotal && !data.solved && <button className="ghost" onClick={hint}><Icon name="bulb" />Hint ({data.hintsUsed}/{data.hintsTotal})</button>}
          </div>
          {data.hints.length > 0 && <div className="coach-tip" style={{ marginTop: 12 }}><b>Hints used: {data.hintsUsed}</b>{data.hints.map((h, i) => <span key={i}>{i + 1}. {h}</span>)}</div>}
          {run && (
            <section className="panel testres">
              <h3 style={{ marginTop: 0 }}>{passed === run.results.length ? "All tests pass" : `${passed}/${run.results.length} tests pass`}</h3>
              {run.results.map((t) => (
                <div key={t.name} className={`tr ${t.ok ? "ok" : "bad"}`}>
                  <span className="tr-i"><Icon name={t.ok ? "check" : "x"} size={14} /></span>
                  <span className="tr-t"><b>{t.name}</b>{!t.ok && <small>{t.error ? `Error: ${t.error}` : `Expected ${t.expected}, got ${t.got}`}</small>}</span>
                </div>
              ))}
              {run.logs.length > 0 && <pre className="console">{run.logs.join("\n")}</pre>}
            </section>
          )}
          <p className="small muted">Run {data.runs} · the answer is shown after you fix it or after 5 runs.</p>
        </>
      )}

      {step === "explain" && (
        <section className="panel">
          <h3 style={{ marginTop: 0 }}>Explain the root cause</h3>
          <p className="small muted">What actually caused it, which evidence pointed there, and how you verified the fix. A working fix with a wrong explanation is a lucky fix.</p>
          <textarea className="field" rows={6} value={rc} onChange={(e) => setRc(e.target.value)} placeholder="Root cause, evidence, verification…" />
          <GradeBox kind="ladder" id={data.id} answer={rc} onAnswer={setRc} hideInput title="Root-cause review" />
        </section>
      )}

      {data.reveal && (
        <details className="panel" open={data.solved && step === "explain"}>
          <summary><b>{data.solved ? "Debrief" : "Answer (after 5 runs)"}</b></summary>
          <p className="small"><b>Root cause:</b> {data.reveal.rootCause}</p>
          <ul className="tidy small">{data.reveal.keyPoints.map((k, i) => <li key={i}>{k}</li>)}</ul>
          {data.reveal.fixedFiles.map((f) => <div key={f.path}><div className="steplabel"><span>{f.path} (fixed)</span></div><pre className="code prosecode small-code">{f.code}</pre></div>)}
        </details>
      )}
      <button className="ghost" style={{ width: "100%" }} onClick={() => nav("/debug")}>Back to the ladder</button>
    </>
  );
}

/* ====================== pull-request review ====================== */
type Sev = "critical" | "major" | "minor" | "nit";
type DiffLine = { n: number; type: "ctx" | "add" | "del"; text: string };
type PRItem = { id: string; title: string; level: string; author: string; files: number; attempts: number; best: number | null; passed: boolean };
type Comment = { file: string; line: number; severity: Sev; category: string; text: string };
type IssueResult = { id: string; file: string; from: number; to: number; severity: Sev; category: string; title: string; why: string; consequence: string; fix: string; found: boolean; yourSeverity?: Sev; severityCredit?: number };
type Result = { score: number; passed: boolean; missedCritical: boolean; verdictOk: boolean; expectedVerdict: string; issues: IssueResult[]; falseAlarms: { file: string; line: number; severity: Sev; text: string; decoy: string | null }[]; fine: { file: string; from: number; to: number; note: string }[]; xp?: number; newBadges?: Badge[]; comments?: Comment[]; verdict?: string };
type PRDetail = { id: string; title: string; level: string; author: string; description: string; context: string | null; files: { path: string; language: string; lines: DiffLine[] }[]; attempts: number; last: Result | null };
const CATS = ["logic", "edge-case", "security", "race", "error-handling", "performance", "database", "api-compat", "tests", "abstraction", "ai-assumption", "style"];

export function PRList() {
  const { data } = useLoad(() => api.get<PRItem[]>("/pr"), []);
  if (!data) return <div className="center">Loading…</div>;
  return (
    <>
      <Link to="/practise" className="back"><Icon name="back" />Practise</Link>
      <h2>Code review</h2>
      <p className="lede">Review pull requests like a senior engineer. Comment on the lines that matter, judge severity honestly, and decide whether it can merge. Scored on what you catch, what you miss and what you wrongly flag. {data.filter((d) => d.passed).length}/{data.length} passed.</p>
      <div className="list">
        {data.map((p) => (
          <Link key={p.id} to={`/pr/${p.id}`} className="listrow">
            <span className="lr-t"><b>{p.title}</b><small><span className={`lvl ${p.level}`}>{p.level}</span> · {p.files} file{p.files === 1 ? "" : "s"}{p.author === "ai-agent" ? " · AI-generated" : ""}{p.best != null ? ` · best ${Math.round(p.best * 100)}%` : ""}</small></span>
            {p.passed ? <span className="donemark"><Icon name="check" size={13} /></span> : <Icon name="arrow" />}
          </Link>
        ))}
      </div>
    </>
  );
}

export function PRReview() {
  const { id } = useParams();
  const { reward } = useProfile();
  const { data } = useLoad(() => api.get<PRDetail>(`/pr/${id}`), [id]);
  const [comments, setComments] = useState<Comment[]>([]);
  const [draft, setDraft] = useState<Comment | null>(null);
  const [verdict, setVerdict] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setComments([]); setResult(null); setVerdict(""); setDraft(null); }, [id]);
  if (!data) return <div className="center">Loading…</div>;

  async function submit() {
    setBusy(true);
    try {
      const r = await api.post<Result>(`/pr/${data!.id}/submit`, { comments, verdict });
      setResult(r); if (r.xp) reward(r.xp, r.newBadges ?? []);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } finally { setBusy(false); }
  }
  const at = (file: string, n: number) => comments.filter((c) => c.file === file && c.line === n);
  const issueAt = (file: string, n: number) => result?.issues.find((i) => i.file === file && n >= i.from && n <= i.to);

  return (
    <>
      <Link to="/pr" className="back"><Icon name="back" />Code review</Link>
      <div className="chips" style={{ marginBottom: 6 }}><span className={`chip lvl ${data.level}`}>{data.level}</span>{data.author === "ai-agent" && <span className="chip">AI-generated PR</span>}</div>
      <h2>{data.title}</h2>
      {result && (
        <section className={`panel prresult ${result.passed ? "ok" : "bad"}`}>
          <div className="s2-top"><span className="s2-num" style={{ color: result.passed ? "var(--teal)" : "var(--red)" }}>{Math.round(result.score * 100)}<small>%</small></span>
            <span className="s2-verdict">{result.passed ? "Good review." : result.missedCritical ? "A critical issue slipped through." : "Not quite there."} {result.verdictOk ? "" : `The right call was "${result.expectedVerdict === "request-changes" ? "request changes" : "approve with nits"}".`}</span></div>
          <div className="s2-meta" style={{ marginTop: 8 }}>
            <span><i className="ok" />{result.issues.filter((i) => i.found).length} found</span>
            <span><i className="bad" />{result.issues.filter((i) => !i.found).length} missed</span>
            <span><i className="warn" />{result.falseAlarms.length} other comments</span>
          </div>
          <div className="steplabel"><span>Issues</span></div>
          {result.issues.map((i) => (
            <div key={i.id} className={`issue ${i.found ? "found" : "missed"}`}>
              <div className="is-h"><span className={`sev sev-${i.severity}`}>{i.severity}</span><b>{i.title}</b><span className="small muted">{i.file}:{i.from}{i.to !== i.from ? `-${i.to}` : ""}</span></div>
              <p className="small"><b>{i.found ? "Found" : "Missed"}</b>{i.found && i.yourSeverity !== i.severity ? ` (you said ${i.yourSeverity})` : ""}. {i.why}</p>
              <p className="small muted"><b>Consequence:</b> {i.consequence} <b>Fix:</b> {i.fix}</p>
            </div>
          ))}
          {result.falseAlarms.some((f) => f.decoy) && (<>
            <div className="steplabel"><span>Flagged, but actually fine</span></div>
            {result.falseAlarms.filter((f) => f.decoy).map((f, i) => <p key={i} className="small">{f.file}:{f.line} ({f.severity}): {f.decoy}</p>)}
          </>)}
        </section>
      )}
      <section className="panel"><Prose text={data.description} />{data.context && <p className="small muted" style={{ marginBottom: 0 }}>{data.context}</p>}</section>
      <p className="small muted">Tap a line to comment. {comments.length} comment{comments.length === 1 ? "" : "s"}.</p>
      {data.files.map((f) => (
        <section key={f.path} className="difffile">
          <div className="df-h">{f.path}</div>
          <div className="code diff">
            {f.lines.map((l, i) => {
              const mine = at(f.path, l.n);
              const iss = l.type !== "del" ? issueAt(f.path, l.n) : undefined;
              return (
                <div key={i}>
                  <button className={`dl dl-${l.type} ${mine.length ? "has" : ""} ${iss ? (iss.found ? "hit" : "miss") : ""}`} disabled={!!result || l.type === "del"}
                    onClick={() => setDraft({ file: f.path, line: l.n, severity: "major", category: "logic", text: "" })}>
                    <span className="ln">{l.type === "del" ? "" : l.n}</span><span className="sg">{l.type === "add" ? "+" : l.type === "del" ? "-" : " "}</span><span className="src">{l.text}</span>
                  </button>
                  {mine.map((c, k) => (
                    <div key={k} className="cmt"><span className={`sev sev-${c.severity}`}>{c.severity}</span><span className="small">{c.category}{c.text ? `: ${c.text}` : ""}</span>
                      {!result && <button className="linkbtn" onClick={() => setComments(comments.filter((x) => x !== c))}>remove</button>}</div>
                  ))}
                  {draft && draft.file === f.path && draft.line === l.n && l.type !== "del" && (
                    <div className="cmtform">
                      <div className="row" style={{ gap: 6 }}>
                        <select className="field" value={draft.severity} onChange={(e) => setDraft({ ...draft, severity: e.target.value as Sev })}><option value="critical">Critical</option><option value="major">Major</option><option value="minor">Minor</option><option value="nit">Nit</option></select>
                        <select className="field" value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })}>{CATS.map((c) => <option key={c} value={c}>{c}</option>)}</select>
                      </div>
                      <textarea className="field" rows={2} value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} placeholder="What's wrong and what happens if this merges?" />
                      <div className="row" style={{ gap: 6 }}>
                        <button className="primary" style={{ marginTop: 0 }} onClick={() => { setComments([...comments, draft]); setDraft(null); }}>Add comment</button>
                        <button className="ghost" style={{ marginTop: 0 }} onClick={() => setDraft(null)}>Cancel</button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      ))}
      {!result ? (
        <section className="panel">
          <h3 style={{ marginTop: 0 }}>Your verdict</h3>
          <div className="seg">
            <button className={verdict === "request-changes" ? "on" : ""} onClick={() => setVerdict("request-changes")}>Request changes</button>
            <button className={verdict === "approve-with-nits" ? "on" : ""} onClick={() => setVerdict("approve-with-nits")}>Approve (with nits)</button>
          </div>
          <button className="primary" style={{ width: "100%" }} disabled={!verdict || busy} onClick={submit}>Submit review</button>
        </section>
      ) : (
        <button className="ghost" style={{ width: "100%" }} onClick={() => { setResult(null); }}>Review again</button>
      )}
    </>
  );
}
