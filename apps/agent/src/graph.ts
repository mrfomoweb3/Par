/**
 * The agent loop as a LangGraph state graph, one run per tick:
 *
 *   observe → score → route ─┬─ GREEN / paused / revoked → END
 *                            ├─ AMBER → reason (Claude or Groq) ─┐
 *                            └─ RED   → reflex_exit ─────┴→ precheck → act → reflect → END
 *
 * RED never touches the model. AMBER asks the model at most once per
 * escalation (a higher score or a cooldown), not every tick.
 */
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { Plan, type AgentMode, type Band, type PlanAction, type WorldState } from "@par/shared";
import type { Bus } from "./bus.js";
import { planHash, type ExecutionReport, type Executor } from "./executor.js";
import type { Incidents } from "./incidents.js";
import { log } from "./log.js";
import type { Lessons } from "./memory.js";
import type { Observer, RawWorld } from "./observe.js";
import type { Reasoner } from "./reason.js";
import { reflexPlan } from "./reflex.js";
import { scoreWorld, type PegHistory } from "./score.js";
import type { Store } from "./store.js";

export type Route = "idle" | "reason" | "reflex";

export interface Deps {
  mode: AgentMode;
  account: string;
  observer: Observer;
  executor: Executor | null;
  reasoner: Reasoner;
  lessons: Lessons;
  incidents: Incidents;
  store: Store;
  bus: Bus;
  history: PegHistory;
  control: { paused: boolean };
  /** Agent-side soft limits (never wider than the on-chain policy). */
  soft: { amberActMin: number };
}

const State = Annotation.Root({
  tick: Annotation<number>,
  raw: Annotation<RawWorld | null>,
  world: Annotation<WorldState | null>,
  next: Annotation<Route>,
  plan: Annotation<Plan | null>,
  planSource: Annotation<"llm" | "fallback" | "reflex" | null>,
  report: Annotation<ExecutionReport | null>,
});
type S = typeof State.State;

const DUST = 0.01;

/** Remembers the last AMBER decision so the model is not asked every tick. */
class AmberGate {
  private last = new Map<string, { score: number; at: number }>();
  shouldAsk(symbol: string, score: number, now: number): boolean {
    const prev = this.last.get(symbol);
    if (!prev) return true;
    return score >= prev.score + 10 || now - prev.at >= 90;
  }
  mark(symbol: string, score: number, now: number): void {
    this.last.set(symbol, { score, at: now });
  }
  reset(symbol: string): void {
    this.last.delete(symbol);
  }
}

function worstHeld(world: WorldState): { symbol: string; band: Band; score: number } | null {
  const held = world.assets.filter((a) => a.wallet + a.inYield > DUST && a.symbol !== (world.policy?.safeAsset ?? "tBILL"));
  if (held.length === 0) return null;
  const w = held.reduce((a, b) => (b.risk.score > a.risk.score ? b : a));
  return { symbol: w.symbol, band: w.risk.band, score: w.risk.score };
}

/** Rule-based AMBER fallback when the model is unavailable: de-risk half above score 45. */
function amberFallback(world: WorldState, symbol: string, why: string): Plan {
  const a = world.assets.find((x) => x.symbol === symbol);
  const slip = world.policy?.maxSlippageBps ?? 50;
  if (!a || a.risk.score < 45) {
    return { actions: [], rationale: `Model unavailable (${why}); score below 45, holding. The RED reflex still covers a crash.`, confidence: 0.5 };
  }
  const actions: PlanAction[] = [];
  const pull = Math.min(a.inYield, (a.yieldAvailable ?? a.inYield) * 0.98);
  if (pull > DUST) actions.push({ type: "withdraw", asset_in: symbol, asset_out: symbol, amount: half(pull), max_slippage_bps: 0 });
  const units = half(a.wallet + pull);
  if (units > DUST) actions.push({ type: "swap", asset_in: symbol, asset_out: symbol === "tUSDC" ? (world.policy?.safeAsset ?? "tBILL") : "tUSDC", amount: units, max_slippage_bps: slip });
  return {
    actions,
    rationale: `Model unavailable (${why}). Rule-based fallback: ${symbol} at risk ${a.risk.score}, moving half to safety.`,
    confidence: 0.5,
  };
}
const half = (x: number): number => Math.floor((x / 2) * 1e7) / 1e7;

/**
 * When the policy refuses every exit size (pool priced far under the oracles),
 * hold until the market moves instead of re-simulating the same refusal each tick.
 */
const blocked = new Map<string, { key: string; at: number }>();
const marketKey = (w: WorldState, symbol: string): string => {
  const a = w.assets.find((x) => x.symbol === symbol);
  return `${a?.pool?.exitPrice.toFixed(4) ?? "-"}|${a?.price?.toFixed(4) ?? "-"}`;
};

export function buildGraph(deps: Deps) {
  const gate = new AmberGate();
  const { bus } = deps;

  const observe = async (s: S): Promise<Partial<S>> => {
    const raw = await deps.observer.observe();
    if (raw.errors.length > 0) log.debug({ errors: raw.errors.slice(0, 5) }, "observe: partial reads");
    return { raw };
  };

  const score = async (s: S): Promise<Partial<S>> => {
    if (!s.raw) return {};
    const world = scoreWorld(s.raw, {
      tick: s.tick,
      mode: deps.mode,
      account: deps.account,
      paused: deps.control.paused,
      history: deps.history,
    });
    bus.setState(world);
    await deps.store.tick(world).catch((e: unknown) => log.warn({ err: String(e) }, "store.tick"));
    const { changed, closed } = deps.incidents.update(world);
    for (const i of changed) {
      bus.incident(i);
      await deps.store.incident(i).catch(() => undefined);
    }
    for (const i of closed) {
      gate.reset(i.asset);
      const lesson =
        `${i.asset} incident (peak risk ${i.peakScore}, ${i.band}): ${i.actions.length > 0 ? i.actions.join("; ") : "no action taken"}. ` +
        `Passive holder would have lost $${(i.passiveLossUsd ?? 0).toFixed(2)}; Par lost $${(i.agentLossUsd ?? 0).toFixed(2)}.`;
      await deps.lessons.remember(lesson).catch(() => undefined);
      bus.think(s.tick, "reflect", `Incident closed. ${lesson}`);
    }
    return { world };
  };

  const route = async (s: S): Promise<Partial<S>> => {
    const w = s.world;
    if (!w) return { next: "idle" };
    if (deps.control.paused) return { next: "idle" };
    if (w.agent.revoked || !deps.executor) {
      if (s.tick % 10 === 0) bus.think(s.tick, "route", w.agent.revoked ? "Permission revoked by the owner: watching only." : "No agent key configured: watching only.");
      return { next: "idle" };
    }
    const worst = worstHeld(w);
    if (!worst) return { next: "idle" };
    if (worst.band === "RED") {
      const b = blocked.get(worst.symbol);
      if (b && b.key === marketKey(w, worst.symbol) && w.ts - b.at < 120) return { next: "idle" };
      blocked.delete(worst.symbol);
      bus.think(s.tick, "route", `${worst.symbol} risk ${worst.score} → RED → reflex exit (no model call)`, "RED");
      return { next: "reflex" };
    }
    if (worst.band === "AMBER" && worst.score >= deps.soft.amberActMin) {
      if (!gate.shouldAsk(worst.symbol, worst.score, w.ts)) return { next: "idle" };
      gate.mark(worst.symbol, worst.score, w.ts);
      const a = w.assets.find((x) => x.symbol === worst.symbol);
      bus.think(s.tick, "route", `${worst.symbol} ${a?.risk.reasons.slice(0, 2).join(", ") || ""} → AMBER ${worst.score} → asking model…`, "AMBER");
      return { next: "reason" };
    }
    return { next: "idle" };
  };

  const reason = async (s: S): Promise<Partial<S>> => {
    const w = s.world;
    const exec = deps.executor;
    if (!w || !exec) return { plan: null };
    const worst = worstHeld(w);
    const lessons = await deps.lessons.recall(`${worst?.symbol ?? ""} depeg exit`, 5).catch(() => []);
    const r = await deps.reasoner.decide(w, exec, lessons);
    if (r.toolCalls.length > 0) bus.think(s.tick, "llm", `model looked at: ${r.toolCalls.join(" · ")}`, "AMBER");
    if (r.plan) {
      bus.think(s.tick, "llm", `${r.plan.rationale} (confidence ${r.plan.confidence.toFixed(2)}, ${(r.ms / 1000).toFixed(1)}s)`, "AMBER");
      return { plan: r.plan, planSource: "llm" };
    }
    const fb = amberFallback(w, worst?.symbol ?? "", r.failure ?? "no plan");
    bus.think(s.tick, "llm", fb.rationale, "AMBER");
    return { plan: fb, planSource: "fallback" };
  };

  const reflex = async (s: S): Promise<Partial<S>> => {
    if (!s.world) return { plan: null };
    const plan = reflexPlan(s.world);
    bus.think(s.tick, "reflex", plan.rationale, "RED");
    return { plan, planSource: "reflex" };
  };

  const precheck = async (s: S): Promise<Partial<S>> => {
    const exec = deps.executor;
    if (!s.plan || !exec) return { plan: null };
    const parsed = Plan.safeParse(s.plan);
    if (!parsed.success) {
      bus.think(s.tick, "precheck", "Plan failed validation; not executing.");
      return { plan: null };
    }
    const live = parsed.data.actions.filter((a) => a.type !== "hold" && a.amount > DUST);
    if (live.length === 0) {
      bus.think(s.tick, "precheck", "Plan is to hold: nothing to send.");
      return { plan: null };
    }
    // The first action is simulated here; every chunk is simulated again just before it is sent.
    const first = live[0];
    if (first) {
      const r = await exec.precheck(first);
      bus.think(s.tick, "precheck", `simulate: ${r.note}`);
    }
    return { plan: { ...parsed.data, actions: live } };
  };

  const act = async (s: S): Promise<Partial<S>> => {
    const exec = deps.executor;
    if (!s.plan || !s.world || !exec) return { report: null };
    const report = await exec.execute(s.world, s.plan, (tx) => {
      bus.tx(tx);
      void deps.store.tx(tx).catch(() => undefined);
      bus.think(s.tick, "act", `${tx.status === "success" ? "sent" : tx.status}: ${tx.summary}${tx.error ? `: ${tx.error.message}` : ""}`);
    });
    for (const n of report.notes) bus.think(s.tick, "precheck", n);
    return { report };
  };

  const reflect = async (s: S): Promise<Partial<S>> => {
    const exec = deps.executor;
    const { plan, report, world } = s;
    if (!plan || !report || !world || !exec) return {};
    const hash = planHash(plan);
    await deps.store.plan(hash, s.tick, s.planSource === "llm" ? "llm" : "reflex", plan).catch(() => undefined);
    const ok = report.txs.filter((t) => t.status === "success");
    const symbol = plan.actions[0]?.asset_in ?? "";
    const actions = ok.map((t) => t.summary);
    const inc = deps.incidents.attribute(symbol, report.swaps, actions, hash);
    const left = Object.entries(report.leftover)
      .map(([k, v]) => `${v.toFixed(2)} ${k}`)
      .join(", ");
    bus.think(
      s.tick,
      "reflect",
      `${ok.length}/${report.txs.length} transactions landed${left ? `; still to move next tick: ${left}` : ""}${report.stoppedBy ? `; stopped by ${report.stoppedBy}` : ""}.`,
    );

    if (ok.length === 0 && report.stoppedBy === "SlippageExceeded") {
      const a = world.assets.find((x) => x.symbol === symbol);
      const gapBps = a?.price && a.pool ? Math.round((1 - a.pool.exitPrice / a.price) * 10_000) : null;
      blocked.set(symbol, { key: marketKey(world, symbol), at: world.ts });
      bus.think(
        s.tick,
        "reflect",
        `Not selling: the pool pays ${gapBps ?? "?"} bps less than the oracles say ${symbol} is worth, beyond the ${world.policy?.maxSlippageBps ?? "?"} bps the owner allowed. ` +
          "A pool that far from the oracles is what manipulation looks like, so the chain refuses the trade. Holding; re-checking when prices move.",
        "RED",
      );
    }

    if (ok.length > 0) {
      const asset = world.assets.find((a) => a.symbol === symbol);
      const kind = s.planSource === "reflex" ? "reflex_exit" : s.planSource === "llm" ? "llm_plan" : "rule_plan";
      const j = await exec.journal(kind, asset?.risk.score ?? 0, hash, `par://incident/${inc?.id ?? "none"}`);
      bus.tx(j);
      void deps.store.tx(j).catch(() => undefined);
      deps.incidents.setJournal(symbol, j.hash);
      if (inc) bus.incident(inc);
    }

    // After a RED exit the model writes the owner a short account, in the background.
    if (s.planSource === "reflex" && ok.length > 0) {
      const asset = world.assets.find((a) => a.symbol === symbol);
      void deps.reasoner
        .explain({
          asset: symbol,
          score: asset?.risk.score ?? 0,
          reasons: asset?.risk.reasons ?? [],
          actions,
          outcome: inc ? `So far, with the incident still open: a passive holder would be down $${(inc.passiveLossUsd ?? 0).toFixed(2)} and Par is down $${(inc.agentLossUsd ?? 0).toFixed(2)}. The comparison is final when the incident closes.` : "",
        })
        .then((text) => bus.think(s.tick, "llm", `Afterwards: ${text}`, "RED"));
    }
    return {};
  };

  return new StateGraph(State)
    .addNode("observe", observe)
    .addNode("score", score)
    .addNode("route", route)
    .addNode("reason", reason)
    .addNode("reflex_exit", reflex)
    .addNode("precheck", precheck)
    .addNode("act", act)
    .addNode("reflect", reflect)
    .addEdge(START, "observe")
    .addEdge("observe", "score")
    .addEdge("score", "route")
    .addConditionalEdges("route", (s: S) => s.next, { idle: END, reason: "reason", reflex: "reflex_exit" })
    .addEdge("reason", "precheck")
    .addEdge("reflex_exit", "precheck")
    .addConditionalEdges("precheck", (s: S) => (s.plan ? "act" : "end"), { act: "act", end: END })
    .addEdge("act", "reflect")
    .addEdge("reflect", END)
    .compile();
}

export type AgentGraph = ReturnType<typeof buildGraph>;
