/* ============================================================
   Competency & skill taxonomy, and the rules that map every
   existing content item to the skills it exercises.
   Mapping is rule-based (by chapter, topic, track, pattern, type)
   so new content is tagged automatically.
   ============================================================ */

export type CompetencyId = "practical" | "debugging" | "fundamentals" | "design" | "ai" | "testing" | "communication";
export const COMPETENCIES: { id: CompetencyId; name: string; allocation: number }[] = [
  { id: "practical", name: "Practical engineering", allocation: 25 },
  { id: "debugging", name: "Debugging, comprehension & review", allocation: 20 },
  { id: "fundamentals", name: "Fundamentals & DSA", allocation: 15 },
  { id: "design", name: "System design & distributed systems", allocation: 15 },
  { id: "ai", name: "AI-assisted engineering", allocation: 15 },
  { id: "testing", name: "Testing, reliability & operations", allocation: 5 },
  { id: "communication", name: "Behavioural & communication", allocation: 5 },
];

export type Skill = { id: string; competency: CompetencyId; name: string; prereqs?: string[] };
const S = (competency: CompetencyId, list: [string, string, string[]?][]): Skill[] => list.map(([id, name, prereqs]) => ({ id, competency, name, prereqs }));

export const SKILLS: Skill[] = [
  ...S("fundamentals", [
    ["dsa.complexity", "Complexity analysis"],
    ["dsa.hashing", "Arrays & hashing", ["dsa.complexity"]],
    ["dsa.window", "Two pointers & sliding window", ["dsa.hashing"]],
    ["dsa.stack", "Stacks, queues & monotonic stacks", ["dsa.hashing"]],
    ["dsa.binary_search", "Binary search", ["dsa.hashing"]],
    ["dsa.trees", "Trees & tries", ["dsa.stack"]],
    ["dsa.heaps", "Heaps & priority queues", ["dsa.trees"]],
    ["dsa.graphs", "Graphs (BFS/DFS, topo, shortest path)", ["dsa.trees"]],
    ["dsa.union_find", "Union-find", ["dsa.graphs"]],
    ["dsa.greedy", "Greedy & intervals", ["dsa.hashing"]],
    ["dsa.dp", "Dynamic programming", ["dsa.binary_search"]],
    ["dsa.backtracking", "Backtracking", ["dsa.trees"]],
    ["dsa.bits", "Bit manipulation"],
    ["lang.semantics", "Language semantics (types, numbers, strings)"],
    ["lang.collections", "Collections & data structure APIs", ["lang.semantics"]],
    ["lang.oop", "Object-oriented design in code", ["lang.semantics"]],
    ["lang.functional", "Functional style (lambdas, streams)", ["lang.semantics"]],
    ["lang.errors", "Errors & exceptions", ["lang.semantics"]],
    ["conc.threads", "Threads, locks & the memory model", ["os.processes"]],
    ["conc.async", "Async execution (futures, promises, event loops)", ["os.processes"]],
    ["net.transport", "TCP/IP, TLS & DNS"],
    ["net.http", "HTTP, load balancing & the edge", ["net.transport"]],
    ["os.processes", "Processes, threads & scheduling"],
    ["os.memory", "Memory, files & performance", ["os.processes"]],
    ["data.modelling", "Data modelling"],
    ["data.storage", "Storage engines & indexes", ["data.modelling"]],
    ["data.query", "Querying & aggregation", ["data.modelling"]],
    ["data.transactions", "Transactions & isolation", ["data.storage"]],
  ]),
  ...S("debugging", [
    ["debug.single", "Single-function logic bugs"],
    ["debug.stacktrace", "Reading errors & stack traces", ["debug.single"]],
    ["debug.multifile", "Multi-file application defects", ["debug.single"]],
    ["debug.async", "Async execution bugs", ["debug.multifile", "conc.async"]],
    ["debug.concurrency", "Races & concurrency bugs", ["debug.single", "conc.threads"]],
    ["review.pr", "Pull request review", ["debug.multifile"]],
    ["debug.incident", "Production incident investigation", ["debug.multifile"]],
  ]),
  ...S("practical", [
    ["practical.integration", "Integrating external APIs", ["net.http"]],
    ["practical.idempotency", "Idempotency & retries", ["practical.integration"]],
    ["practical.compat", "Schema evolution & backwards compatibility", ["data.modelling"]],
    ["practical.feature", "Implementing features in existing code"],
    ["practical.refactor", "Refactoring legacy code", ["practical.feature"]],
  ]),
  ...S("design", [
    ["design.nfr", "Reliability, scalability & maintainability"],
    ["design.api", "API design", ["net.http"]],
    ["design.ood", "Object-oriented / low-level design", ["lang.oop"]],
    ["design.system", "System design end to end", ["design.nfr"]],
    ["design.estimation", "Back-of-envelope estimation"],
    ["design.resilience", "Rate limiting, retries & resilience", ["design.nfr"]],
    ["dist.replication", "Replication & failover", ["design.nfr"]],
    ["dist.partitioning", "Partitioning & sharding", ["dist.replication"]],
    ["dist.consistency", "Consistency, consensus & clocks", ["dist.replication"]],
    ["dist.faults", "Faults in distributed systems", ["dist.replication"]],
    ["data.streaming", "Streams, messaging & events", ["dist.replication"]],
    ["data.batch", "Batch processing", ["data.storage"]],
  ]),
  ...S("ai", [
    ["ai.context", "Context engineering & specifications"],
    ["ai.verification", "Verifying AI-generated code", ["review.pr"]],
    ["ai.agents", "Working with coding agents", ["ai.context"]],
    ["ai.llm_apps", "Building LLM features (structured output, tools, retrieval)", ["net.http"]],
  ]),
  ...S("testing", [
    ["test.design", "Test design & verification"],
    ["ops.observability", "Observability & operations", ["test.design"]],
  ]),
  ...S("communication", [
    ["comm.explain", "Explaining & defending decisions"],
    ["comm.behavioural", "Behavioural stories"],
    ["comm.deepdive", "Project deep dive"],
    ["comm.why", "Motivation & company fit"],
  ]),
];
export const SKILL = new Map(SKILLS.map((s) => [s.id, s]));

/* ---------------- mapping rules ---------------- */

/** Book, database, networking and OS chapters → skills. */
export const CHAPTER_SKILLS: Record<number, string[]> = {
  1: ["design.nfr"], 2: ["data.modelling"], 3: ["data.storage"], 4: ["practical.compat"], 5: ["dist.replication"], 6: ["dist.partitioning"],
  7: ["data.transactions"], 8: ["dist.faults"], 9: ["dist.consistency"], 10: ["data.batch"], 11: ["data.streaming"], 12: ["design.system"],
  13: ["data.modelling", "data.query"], 14: ["dist.replication"], 15: ["dist.partitioning"], 16: ["data.storage", "data.query"], 17: ["data.transactions"], 18: ["data.modelling"],
  19: ["net.transport"], 20: ["net.http"], 21: ["os.processes", "conc.async"], 22: ["os.memory"],
  23: ["ai.context", "ai.agents", "ai.verification"], 24: ["ai.llm_apps"],
};

const has = (s: string, ...k: string[]) => k.some((x) => s.includes(x));

/** Java debugging challenges: every one is a debugging exercise plus the language topic it tests. */
export function javaSkills(topic: string): string[] {
  const t = topic.toLowerCase();
  const lang = has(t, "concurren") ? ["conc.threads", "debug.concurrency"]
    : has(t, "stream", "lambda", "optional", "comparator") ? ["lang.functional"]
    : has(t, "collection", "hashmap", "treeset", "map api", "priorityqueue", "sublist", "arrays.aslist", "equals", "hashcode") ? ["lang.collections"]
    : has(t, "exception", "nullpointer", "stack trace") ? ["lang.errors", "debug.stacktrace"]
    : has(t, "oop", "inherit", "overrid", "polymorph", "abstract", "interface", "encapsul", "composition", "record", "enum", "nested", "constructor", "static", "immutab", "final", "instanceof") ? ["lang.oop"]
    : has(t, "recursion", "2d array", "array") ? ["dsa.hashing", "lang.semantics"]
    : ["lang.semantics"];
  return ["debug.single", ...lang];
}

/** Systems puzzles by track/topic. */
export function puzzleSkills(track: string, topic: string): string[] {
  const t = topic.toLowerCase();
  if (track === "concurrency") return has(t, "future", "completable", "virtual", "executor") ? ["conc.async", "conc.threads"] : t.includes("database") ? ["data.transactions", "conc.threads"] : ["conc.threads"];
  if (track === "resilience") return has(t, "idempot", "delivery", "retryable") ? ["practical.idempotency", "design.resilience"] : t.includes("transaction") ? ["data.transactions"] : ["design.resilience"];
  if (has(t, "replication", "leader", "split brain", "failure detection", "quorum")) return ["dist.replication"];
  if (has(t, "shard", "consistent hashing")) return ["dist.partitioning"];
  if (has(t, "messaging", "outbox", "change stream")) return ["data.streaming"];
  if (t.includes("transaction")) return ["data.transactions", "dist.consistency"];
  return ["dist.consistency"];
}

/** Coding problems by pattern/topic. Every coding problem also exercises complexity analysis. */
export function codingSkills(p: { pattern?: string | null; topic?: string; javaOnly?: boolean; title?: string }): string[] {
  const t = `${p.pattern ?? ""} ${p.topic ?? ""} ${p.title ?? ""}`.toLowerCase();
  if (p.javaOnly || has(t, "concurren")) return ["conc.threads"];
  const out: string[] = [];
  if (has(t, "dynamic", " dp", "knapsack", "subsequence", "word break", "coin", "edit distance", "climbing", "robber", "unique path")) out.push("dsa.dp");
  if (has(t, "backtrack", "subset", "permutation", "n-queens", "combination", "partition to k")) out.push("dsa.backtracking");
  if (has(t, "union", "provinces", "redundant", "accounts merge")) out.push("dsa.union_find");
  if (has(t, "binary search", "rotated", "koko", "ship", "split array")) out.push("dsa.binary_search");
  if (has(t, "graph", "bfs", "dfs", "island", "topolog", "course", "dijkstra", "network delay", "bipartite", "ladder", "alien", "shortest path")) out.push("dsa.graphs");
  if (has(t, "tree", "trie", "lca", "ancestor", "serialize")) out.push("dsa.trees");
  if (has(t, "heap", "kth", "top k", "priority", "merge k", "meeting rooms")) out.push("dsa.heaps");
  if (has(t, "stack", "queue", "deque", "parenthes", "temperature", "histogram", "sliding window max")) out.push("dsa.stack");
  if (has(t, "window", "two pointer", "substring", "container", "rain")) out.push("dsa.window");
  if (has(t, "interval", "greedy", "jump game", "non-overlapping")) out.push("dsa.greedy");
  if (has(t, "bit", "single number", "missing number", "counting bits")) out.push("dsa.bits");
  if (has(t, "rate limit", "retry", "backoff", "token bucket", "idempot")) out.push("design.resilience");
  if (has(t, "lru", "lfu", "cache", "time-based", "key-value", "design", "iterator", "ring", "simulation", "ledger")) out.push("lang.oop");
  if (has(t, "csv", "parsing", "format", "atoi", "string to integer")) out.push("lang.semantics");
  if (!out.length) out.push("dsa.hashing");
  return [...new Set(["dsa.complexity", ...out])];
}

export function designSkills(type: string | undefined): string[] {
  return type === "ood" ? ["design.ood", "lang.oop"] : type === "api" ? ["design.api"] : ["design.system", "design.nfr"];
}
export function practicalSkills(kind: string): string[] {
  return kind === "bugsquash" ? ["debug.multifile", "practical.feature"] : ["practical.integration", "practical.idempotency"];
}
export const KIND_SKILLS: Record<string, string[]> = {
  mongo: ["data.query"], estimation: ["design.estimation"], story: ["comm.behavioural"], project: ["comm.deepdive"], probe: ["comm.deepdive", "comm.explain"], why: ["comm.why"],
};
