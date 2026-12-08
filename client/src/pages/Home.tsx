import { useNavigate } from "react-router-dom";
import { api, type ChapterSummary, type NextStep } from "../api";
import { useLoad, useProfile } from "../state";
import { Icon, type IconName } from "../components/ui";
import { Pic } from "../components/Art";
import { WarmUp, Welcome } from "./Momentum";
import { Setup, ThisWeekCard } from "./Career";

const BADGE_ICON: Record<string, IconName> = {
  first: "check", combo5: "flame", combo10: "flame", perfect: "star", matcher: "puzzle", reader: "book",
  boss: "skull", master: "trophy", streak7: "flame", goal: "bolt", reviewer: "review", explainer: "mic",
};

/** Today: where you are on the roadmap and the one thing to do next. Everything else lives in Practise, Interview and Progress. */
export function Home() {
  const nav = useNavigate();
  const { profile } = useProfile();
  const { data: next, error } = useLoad(() => api.get<NextStep>("/next"), []);
  if (profile && !profile.onboarded) return <Setup />;
  if (error) return <p className="err">{error}</p>;
  if (!next || !profile) return <div className="center">Loading…</div>;
  return (
    <>
      <Welcome cta={next} onGo={(to) => nav(to)} />
      <ThisWeekCard />
      <WarmUp />
    </>
  );
}

/** The reading library: book, databases, networking, OS. Company tracks appear only when their pack is on. */
export function Library() {
  const nav = useNavigate();
  const { data: chapters } = useLoad(() => api.get<ChapterSummary[]>("/chapters"), []);
  const { data: packs } = useLoad(() => api.get<{ targets: string[] }>("/me/companies"), []);
  if (!chapters || !packs) return null;
  const book = chapters.filter((c) => !c.tag);
  const extra = chapters.filter((c) => c.tag);
  const groups: [string, string][] = [["NET", "Networking"], ["OS", "Operating systems"], ...(packs.targets.includes("mongodb") ? [["DB", "MongoDB pack"] as [string, string]] : [])];

  const node = (c: ChapterSummary) => {
    const cls = c.mastery >= 80 ? "up" : c.mastery > 0 ? "warn" : "";
    return (
      <button key={c.id} className={`node ${c.mastery >= 80 ? "done" : ""} ${c.locked ? "locked" : ""}`} disabled={c.locked}
        title={c.locked ? `Reach ${c.unlockAt}% on ${c.unlockAfter} to unlock` : undefined} onClick={() => nav(`/chapter/${c.id}`)}>
        {c.due > 0 && <span className="due pill" title="Questions due for review">{c.due}</span>}
        <span className="nh">
          <span className="nid"><span className="nicon"><Pic chapter={c.id} plain /></span><span className="num">{c.tag ?? c.id}</span></span>
          {c.locked && <span className="lockic"><Icon name="lock" size={16} /></span>}
        </span>
        <span className="ttl">{c.title}</span>
        {c.locked
          ? <span className="health"><Icon name="lock" size={12} />Reach {c.unlockAt}% on {c.unlockAfter}</span>
          : <span className={`nprog ${cls}`}><span className="nbar"><i style={{ width: `${c.mastery}%` }} /></span><span className="npct">{c.mastery}%</span></span>}
        {(c.cardsSeen === c.cardCount || c.mastery >= 80 || c.bossWon) && (
          <span className="donechips">
            {c.cardsSeen === c.cardCount && <span><Icon name="check" size={11} />Read</span>}
            {c.mastery >= 80 && <span><Icon name="check" size={11} />Mastered</span>}
            {c.bossWon && <span><Icon name="check" size={11} />Boss</span>}
          </span>
        )}
      </button>
    );
  };
  return (
    <>
      <h3 className="section-h" id="chapters">Designing Data-Intensive Applications <span className="small muted">{book.filter((c) => c.mastery >= 80).length}/{book.length} healthy</span></h3>
      <div className="cluster">{book.map(node)}</div>
      {groups.map(([pre, label]) => {
        const group = extra.filter((c) => (c.tag ?? "").replace(/\d+$/, "") === pre);
        if (!group.length) return null;
        return (
          <div key={pre}>
            <h3 className="section-h">{label} <span className="small muted">{group.filter((c) => c.mastery >= 80).length}/{group.length} healthy</span></h3>
            <div className="cluster">{group.map(node)}</div>
          </div>
        );
      })}
    </>
  );
}

export function Achievements() {
  const { profile } = useProfile();
  if (!profile) return null;
  return (
    <>
      <h3 className="section-h">Achievements <span className="small muted">{profile.badges.filter((b) => b.earned).length}/{profile.badges.length}</span></h3>
      <div className="badges">
        {profile.badges.map((b) => (
          <span key={b.id} className={`badge ${b.earned ? "got" : ""}`}>
            <span className="bi"><Icon name={BADGE_ICON[b.id] ?? "medal"} /></span>{b.label}
          </span>
        ))}
      </div>
    </>
  );
}
