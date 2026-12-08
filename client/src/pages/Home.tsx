import { Link, useNavigate } from "react-router-dom";
import { api, type ChapterSummary } from "../api";
import { useLoad, useProfile } from "../state";
import { Icon, type IconName } from "../components/ui";
import { Pic } from "../components/Art";
import { HomePlan } from "./Prep";
import { CommitCard } from "./Commitment";
import { WarmUp, Welcome } from "./Momentum";
import { RoadmapCard } from "./Career";
import { CompetencyCard } from "./Progress";

const BADGE_ICON: Record<string, IconName> = {
  first: "check", combo5: "flame", combo10: "flame", perfect: "star", matcher: "puzzle", reader: "book",
  boss: "skull", master: "trophy", streak7: "flame", goal: "bolt", reviewer: "review", explainer: "mic",
  bughunter: "bug", eagle: "search", javaexpert: "code",
};

/** Today: what to do now. Everything else lives in Practise, Interview and Progress. */
export function Home() {
  const nav = useNavigate();
  const { profile } = useProfile();
  const { data: chapters, error } = useLoad(() => api.get<ChapterSummary[]>("/chapters"), []);
  if (error) return <p className="err">{error}</p>;
  if (!chapters || !profile) return <div className="center">Loading…</div>;

  const next = chapters.find((c) => !c.tag && c.mastery < 80 && !c.locked);
  // One obvious next step: reviews first, then the next unread/unhealthy chapter.
  const cta = profile.dueCount > 0
    ? { label: `Review ${profile.dueCount} due`, to: "/review", sub: "Spaced repetition works best when you review on time." }
    : profile.javaDue > 0
      ? { label: `Fix ${profile.javaDue} ${profile.javaDue === 1 ? "bug" : "bugs"} you missed`, to: "/java/play?mode=review", sub: "Bugs you got wrong are back for another look." }
      : next
        ? { label: next.cardsSeen < next.cardCount ? `Read Ch ${next.id}` : `Quiz Ch ${next.id}`,
            to: `/chapter/${next.id}${next.cardsSeen < next.cardCount ? "/learn" : "/quiz"}`, sub: `Up next: ${next.title}` }
        : { label: "Practise", to: "/practise", sub: "Every chapter is healthy. Pick a skill to push to the next level." };

  return (
    <>
      <Welcome cta={cta} onGo={(to) => nav(to)} />
      <HomePlan />
      <WarmUp />
      <div className="tiles">
        <div className="tile-stat"><span className="ic3"><Pic name="fire" plain /></span><span><div className="v">{profile.streak}</div><div className="l">day streak</div></span></div>
        <Link to="/stats" className="tile-stat"><span className="ic3"><Pic name="flash" plain /></span><span><div className="v">Lv {profile.level}</div><div className="l">{profile.need - profile.into} XP to next</div></span></Link>
        <Link to="/review" className="tile-stat"><span className="ic3"><Pic name="calender" plain /></span><span><div className="v">{profile.dueCount}</div><div className="l">reviews due</div></span></Link>
        <Link to="/java/play?mode=review" className="tile-stat"><span className="ic3"><Pic name="computer" plain /></span><span><div className="v">{profile.javaDue}</div><div className="l">bugs to redo</div></span></Link>
      </div>
      <CommitCard />
      <CompetencyCard />
      <RoadmapCard />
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
