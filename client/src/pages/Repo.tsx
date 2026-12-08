import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, type Badge } from "../api";
import { useLoad, useProfile } from "../state";
import { Editor, runWorker } from "../components/Editor";
import { Prose } from "../components/CodeView";
import { GradeBox } from "../components/GradeBox";
import { Icon } from "../components/ui";
import { Assistant } from "../components/Assistant";

type PFile = { path: string; code: string };
type Test = { name: string; call: string; expected: unknown };
type RItem = { id: string; category: string; categoryLabel: string; title: string; level: string; timebox: number; files: number; solved: boolean; submits: number; hidden: number; bestHidden: number };
type Reveal = { solutionFiles: PFile[]; acceptance: string[]; rubricNotes: string };
type RDetail = {
  id: string; category: string; categoryLabel: string; title: string; level: string; timebox: number; issue: string; docs: { path: string; body: string }[];
  files: PFile[]; original: PFile[]; visibleTests: Test[]; hiddenCount: number; runs: number; submits: number; solved: boolean; writeup: string; startedAt: number | null;
  hiddenTests: Test[] | null; reveal: Reveal | null;
};
type Run = { results: { name: string; ok: boolean; got?: string; expected: string; error?: string; ms: number }[]; logs: string[] };
const worker = () => new Worker(new URL("../workers/codeRunner.ts", import.meta.url), { type: "module" });
const program = (files: PFile[]) => files.map((f) => `// ---- ${f.path}\n${f.code}`).join("\n\n");

export function RepoList() {
  const { data } = useLoad(() => api.get<RItem[]>("/repos"), []);
  if (!data) return <div className="center">Loading…</div>;
  const cats = [...new Set(data.map((d) => d.categoryLabel))];
  return (
    <>
      <Link to="/practise" className="back"><Icon name="back" />Practise</Link>
      <h2>Repository challenges</h2>
      <p className="lede">Real engineering work in an existing codebase: read the issue and docs, change the code, pass the visible tests, then submit against hidden acceptance tests and explain your change. {data.filter((d) => d.solved).length}/{data.length} done.</p>
      {cats.map((c) => (
        <div key={c}>
          <h3 className="section-h">{c}</h3>
          <div className="list">
            {data.filter((d) => d.categoryLabel === c).map((d) => (
              <Link key={d.id} to={`/repo/${d.id}`} className="listrow">
                <span className="lr-t"><b>{d.title}</b><small><span className={`lvl ${d.level}`}>{d.level}</span> · {d.files} files · ~{d.timebox} min{d.submits && !d.solved ? ` · ${d.bestHidden}/${d.hidden} acceptance` : ""}</small></span>
                {d.solved ? <span className="donemark"><Icon name="check" size={13} /></span> : <Icon name="arrow" />}
              </Link>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

export function RepoPlay() {
  const { id } = useParams();
  const { reward, toast } = useProfile();
  const { data, setData } = useLoad(() => api.get<RDetail>(`/repos/${id}`), [id]);
  const [tab, setTab] = useState<"issue" | "files" | "tests" | "submit">("issue");
  const [files, setFiles] = useState<PFile[]>([]);
  const [open, setOpen] = useState<string>("");
  const [writeup, setWriteup] = useState("");
  const [vis, setVis] = useState<Run | null>(null);
  const [acc, setAcc] = useState<{ visible: Run; hidden: Run; hiddenTests: Test[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const loaded = useRef("");

  useEffect(() => {
    if (!data || loaded.current === data.id) return;
    loaded.current = data.id;
    setFiles(data.files); setWriteup(data.writeup); setOpen(data.docs[0]?.path ?? data.files[0]?.path ?? ""); setVis(null); setAcc(null); setTab("issue");
  }, [data]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  useEffect(() => { if (!data || loaded.current !== data.id) return; const t = setTimeout(() => api.put(`/repos/${data.id}/work`, { work: files, writeup }).catch(() => {}), 1200); return () => clearTimeout(t); }, [files, writeup]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!data) return <div className="center">Loading…</div>;
  const changed = files.filter((f) => f.code !== data.original.find((o) => o.path === f.path)?.code || !data.original.some((o) => o.path === f.path));
  const elapsed = data.startedAt ? Math.round((now - data.startedAt) / 60000) : 0;
  const doc = data.docs.find((d) => d.path === open);
  const file = files.find((f) => f.path === open);

  async function runVisible() {
    setBusy(true);
    try {
      const r = await runWorker<Run>(worker, { code: program(files), tests: data!.visibleTests }, 20000);
      setVis(r); setTab("tests");
      await api.post(`/repos/${data!.id}/run`, { passed: r.results.filter((x) => x.ok).length, work: files });
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  }
  async function submit() {
    if (!confirm("Submit for acceptance? This reveals the hidden tests and counts as an attempt.")) return;
    setBusy(true);
    try {
      const { hiddenTests } = await api.post<{ hiddenTests: Test[] }>(`/repos/${data!.id}/submit`);
      const [v, h] = await Promise.all([
        runWorker<Run>(worker, { code: program(files), tests: data!.visibleTests }, 20000),
        runWorker<Run>(worker, { code: program(files), tests: hiddenTests }, 20000),
      ]);
      setAcc({ visible: v, hidden: h, hiddenTests });
      const r = await api.post<{ solved: boolean; submits: number; minutes: number | null; withinTimebox: boolean | null; xp: number; newBadges: Badge[]; reveal: Reveal | null }>(`/repos/${data!.id}/result`,
        { visiblePassed: v.results.filter((x) => x.ok).length, hiddenPassed: h.results.filter((x) => x.ok).length, work: files });
      if (r.xp) reward(r.xp, r.newBadges);
      setData({ ...data!, solved: r.solved, submits: r.submits, hiddenTests, reveal: r.reveal ?? data!.reveal });
      toast(r.solved ? `Accepted${r.minutes != null ? ` in ${r.minutes} min${r.withinTimebox ? "" : " (over the timebox)"}` : ""}. Now write up your change.` : "Not accepted yet. Check which acceptance tests failed.");
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  }
  // What the reviewer sees: your summary plus the changed code (trimmed).
  const reviewText = `${writeup}\n\n--- Changed files ---\n${changed.map((f) => `// ${f.path}\n${f.code}`).join("\n\n")}`.slice(0, 11000);

  return (
    <>
      <Link to="/repos" className="back"><Icon name="back" />Repository challenges</Link>
      <div className="chips" style={{ marginBottom: 6 }}><span className="chip">{data.categoryLabel}</span><span className={`chip lvl ${data.level}`}>{data.level}</span>
        <span className={`chip ${elapsed > data.timebox ? "over" : ""}`}>{elapsed}/{data.timebox} min</span>{data.solved && <span className="done-tag"><Icon name="check" size={11} />Accepted</span>}</div>
      <h2>{data.title}</h2>
      <div className="seg">
        {(["issue", "files", "tests", "submit"] as const).map((t) => <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>{{ issue: "Issue", files: `Files${changed.length ? ` (${changed.length}✎)` : ""}`, tests: "Tests", submit: "Submit" }[t]}</button>)}
      </div>

      <Assistant kind="repo" id={data.id} files={[...data.docs.map((d) => ({ path: d.path, code: d.body })), ...files]} />
      {tab === "issue" && <section className="panel"><Prose text={data.issue} /><p className="small muted" style={{ marginBottom: 0 }}>{data.docs.length} docs and {data.files.length} code files in this repository. {data.visibleTests.length} visible tests; {data.hiddenCount} hidden acceptance tests on submit.</p></section>}

      {tab === "files" && (
        <>
          <div className="filetree">
            {data.docs.map((d) => <button key={d.path} className={`ft ${open === d.path ? "on" : ""}`} onClick={() => setOpen(d.path)}><Icon name="notes" size={13} />{d.path}</button>)}
            {files.map((f) => {
              const mod = changed.includes(f);
              return <button key={f.path} className={`ft ${open === f.path ? "on" : ""}`} onClick={() => setOpen(f.path)}><Icon name="code" size={13} />{f.path}{mod && <span className="ft-mod">●</span>}</button>;
            })}
          </div>
          <div className="row" style={{ gap: 8, margin: "-4px 0 10px" }}>
            <button className="ghost" style={{ marginTop: 0 }} onClick={() => {
              const p = prompt("New file path (e.g. src/coupons.js)")?.trim();
              if (!p) return;
              if (files.some((x) => x.path === p) || data.docs.some((d) => d.path === p)) { toast("A file with that path already exists."); return; }
              // New modules go just before the entry point so everything they define exists when the app wires up.
              const at = Math.max(0, files.length - 1);
              setFiles([...files.slice(0, at), { path: p, code: "" }, ...files.slice(at)]); setOpen(p);
            }}><Icon name="notes" />New file</button>
            {file && !data.original.some((o) => o.path === file.path) && <button className="ghost" style={{ marginTop: 0 }} onClick={() => { if (confirm(`Delete ${file.path}?`)) { setFiles(files.filter((x) => x.path !== file.path)); setOpen(files[0]?.path ?? ""); } }}>Delete file</button>}
          </div>
          {doc && <section className="panel docview"><div className="steplabel" style={{ marginTop: 0 }}><span>{doc.path}</span></div>{/\.md$/.test(doc.path) ? <Prose text={doc.body} /> : <pre className="code prosecode small-code">{doc.body}</pre>}</section>}
          {file && (<>
            <Editor value={file.code} onChange={(v) => setFiles(files.map((f) => (f.path === file.path ? { ...f, code: v } : f)))} rows={20} />
            {changed.includes(file) && <button className="linkbtn" onClick={() => setFiles(files.map((f) => (f.path === file.path ? data.original.find((o) => o.path === f.path)! : f)))}>Revert this file</button>}
          </>)}
          <button className="primary" style={{ width: "100%" }} onClick={runVisible} disabled={busy}>{busy ? "Running…" : "Run visible tests"}</button>
        </>
      )}

      {tab === "tests" && (
        <>
          <TestList title="Visible tests" tests={data.visibleTests} run={vis} />
          <button className="primary" style={{ width: "100%" }} onClick={runVisible} disabled={busy}>{busy ? "Running…" : "Run visible tests"}</button>
          {data.hiddenTests && <p className="small muted">Hidden acceptance tests are now visible under Submit.</p>}
        </>
      )}

      {tab === "submit" && (
        <>
          <section className="panel">
            <h3 style={{ marginTop: 0 }}>Change summary</h3>
            <p className="small muted">As you would write a PR description: what you changed and why, assumptions you made, edge cases you handled, how you verified it, and any trade-offs. This is reviewed against a rubric; passing tests alone isn’t the whole score.</p>
            <textarea className="field" rows={8} value={writeup} onChange={(e) => setWriteup(e.target.value)} placeholder={"What changed:\nWhy:\nAssumptions:\nEdge cases:\nVerification:\nTrade-offs:"} />
            <p className="small muted">{changed.length} file{changed.length === 1 ? "" : "s"} changed: {changed.map((f) => f.path).join(", ") || "none yet"}.</p>
            <button className="primary" style={{ width: "100%" }} onClick={submit} disabled={busy || !changed.length}>{busy ? "Running acceptance tests…" : data.submits ? "Resubmit for acceptance" : "Submit for acceptance"}</button>
          </section>
          {acc && <><TestList title="Visible tests" tests={data.visibleTests} run={acc.visible} /><TestList title="Hidden acceptance tests" tests={acc.hiddenTests} run={acc.hidden} /></>}
          {data.solved && writeup.trim().length >= 40 && <GradeBox kind="repo" id={data.id} answer={reviewText} onAnswer={() => {}} hideInput title="Change review (rubric)" />}
          {data.solved && writeup.trim().length < 40 && <p className="small muted">Write a fuller change summary (40+ characters) to get it reviewed.</p>}
          {data.reveal && (
            <details className="panel" open={data.solved}>
              <summary><b>{data.solved ? "Reference solution & criteria" : "Reference (after 3 submissions)"}</b></summary>
              <ul className="tidy small">{data.reveal.acceptance.map((a, i) => <li key={i}>{a}</li>)}</ul>
              <p className="small muted">{data.reveal.rubricNotes}</p>
              {data.reveal.solutionFiles.map((f) => <div key={f.path}><div className="steplabel"><span>{f.path}</span></div><pre className="code prosecode small-code">{f.code}</pre></div>)}
            </details>
          )}
        </>
      )}
    </>
  );
}

function TestList({ title, tests, run }: { title: string; tests: Test[]; run: Run | null }) {
  const passed = run?.results.filter((x) => x.ok).length ?? 0;
  return (
    <section className="panel testres">
      <h3 style={{ marginTop: 0 }}>{title}{run ? `: ${passed}/${run.results.length}` : ` (${tests.length})`}</h3>
      {tests.map((t, i) => {
        const r = run?.results[i];
        return (
          <div key={t.name} className={`tr ${r ? (r.ok ? "ok" : "bad") : ""}`}>
            <span className="tr-i">{r ? <Icon name={r.ok ? "check" : "x"} size={14} /> : <Icon name="arrow" size={12} />}</span>
            <span className="tr-t"><b>{t.name}</b>{r && !r.ok && <small>{r.error ? `Error: ${r.error}` : `Expected ${r.expected}, got ${r.got}`}</small>}</span>
          </div>
        );
      })}
      {run && run.logs.length > 0 && <pre className="console">{run.logs.join("\n")}</pre>}
    </section>
  );
}
