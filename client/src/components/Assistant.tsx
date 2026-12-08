import { useEffect, useState } from "react";
import { api } from "../api";
import { GradeBox } from "./GradeBox";
import { Thinking } from "./Thinking";
import { Prose } from "./CodeView";
import { Icon } from "./ui";

type Msg = { role: "user" | "assistant"; content: string; context: string[] };
type State = { enabled: boolean; aiMode: boolean; used: number; limit: number; messages: Msg[] };

/**
 * The in-app AI pair. You choose which files it can see. Using it marks this attempt as
 * AI-assisted: it is scored on the separate AI-assisted track, never as independent work.
 */
export function Assistant({ kind, id, files }: { kind: "repo" | "ladder" | "coding" | "practical"; id: string; files: { path: string; code: string }[] }) {
  const [open, setOpen] = useState(false);
  const [st, setSt] = useState<State | null>(null);
  const [msg, setMsg] = useState("");
  const [attach, setAttach] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [reflect, setReflect] = useState("");
  useEffect(() => { api.get<State>(`/assist/${kind}/${id}`).then(setSt).catch(() => {}); }, [kind, id]);
  if (!st || !st.enabled) return null;

  async function send() {
    if (!st!.aiMode && !confirm("Using the assistant marks this attempt as AI-assisted. It will count towards your AI-assisted level, not your independent one. Continue?")) return;
    setBusy(true); setErr(null);
    const context = files.filter((f) => attach.includes(f.path));
    try {
      const r = await api.post<{ reply: string; used: number; limit: number }>(`/assist/${kind}/${id}`, { message: msg, context });
      setSt({ ...st!, aiMode: true, used: r.used, messages: [...st!.messages, { role: "user", content: msg, context: context.map((c) => c.path) }, { role: "assistant", content: r.reply, context: [] }] });
      setMsg("");
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <section className={`panel assistant ${open ? "open" : ""}`}>
      <button className="as-h" onClick={() => setOpen(!open)} aria-expanded={open}>
        <img src="/art/orb.webp" alt="" className="coach-orb" />
        <span className="lr-t"><b>AI assistant{st.aiMode ? " · in use" : ""}</b><small>{st.aiMode ? "This attempt is AI-assisted and scored separately" : "Optional. Using it makes this attempt AI-assisted"}</small></span>
        <Icon name="arrow" size={14} />
      </button>
      {open && (
        <div className="as-b">
          <div className="as-log">
            {st.messages.length === 0 && <p className="small muted">You decide what it sees. Attach only the files that matter, state the goal and constraints, ask for a plan or small steps, and verify everything it gives you.</p>}
            {st.messages.map((m, i) => (
              <div key={i} className={`as-m ${m.role}`}>
                <span className="fu-who">{m.role === "user" ? `You${m.context.length ? ` · attached ${m.context.join(", ")}` : ""}` : "Assistant"}</span>
                {m.role === "assistant" ? <Prose text={m.content} /> : <span style={{ whiteSpace: "pre-wrap" }}>{m.content}</span>}
              </div>
            ))}
            {busy && <Thinking compact phases={["Reading your context", "Thinking", "Writing"]} />}
          </div>
          {files.length > 0 && (
            <div className="as-files">
              <span className="small muted">Attach:</span>
              {files.map((f) => <button key={f.path} type="button" className={`themechip ${attach.includes(f.path) ? "on" : ""}`} onClick={() => setAttach(attach.includes(f.path) ? attach.filter((x) => x !== f.path) : [...attach, f.path])}>{f.path}</button>)}
            </div>
          )}
          <textarea className="field" rows={3} value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Goal, constraints, what you want back…" disabled={busy} />
          <div className="row" style={{ gap: 8, alignItems: "center" }}>
            <button className="primary" style={{ marginTop: 0 }} disabled={busy || msg.trim().length < 3} onClick={send}>Send</button>
            <span className="small muted">{st.used}/{st.limit} today</span>
          </div>
          {err && <p className="err">{err}</p>}
          {st.aiMode && (
            <div className="as-review">
              <div className="steplabel"><span>Review my AI use</span></div>
              <p className="small muted" style={{ marginTop: 0 }}>Your transcript is reviewed for instruction quality, context, verification and ownership. Explain how you checked what it gave you.</p>
              <textarea className="field" rows={3} value={reflect} onChange={(e) => setReflect(e.target.value)} placeholder="What did you verify, what did you reject or change, and why?" />
              <GradeBox kind={"aiuse" as never} id={`${kind}:${id}`} answer={reflect} onAnswer={setReflect} hideInput title="AI-use review" />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
