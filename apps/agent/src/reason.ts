/**
 * reason: the AMBER path. A model (Claude, or Groq as an alternative) looks at the scored world through
 * read-only tools, dry-runs candidate plans against the live policy, and
 * submits one strict plan (validated with the shared zod schema).
 *
 * The model never holds a key and cannot widen anything: every action it
 * proposes still goes through precheck and the on-chain GuardPolicy.
 * RED never waits for this step (see reflex.ts).
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { GroqClient, GroqError } from "./groq.js";
import { Chain, sv, type Deployed } from "@par/chain";
import {
  Plan,
  QUOTE_ASSET,
  TESTNET_ASSETS,
  fromUnits,
  poolFor,
  toUnits,
  type WorldState,
} from "@par/shared";
import type { Executor } from "./executor.js";
import { log } from "./log.js";

/** A provider-neutral tool: Claude runs it through the SDK's tool runner, Groq through groq.ts. */
export interface ToolDef<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  inputSchema: S;
  run: (input: z.infer<S>) => Promise<string>;
}
const tool = <S extends z.ZodType>(t: ToolDef<S>): ToolDef => t as unknown as ToolDef;

export type ModelProvider = "claude" | "groq";

const SYMBOLS = TESTNET_ASSETS.map((a) => a.symbol) as [string, ...string[]];
const Symbol_ = z.enum(SYMBOLS);

export interface ReasonResult {
  plan: Plan | null;
  /** Why there is no plan (credentials missing, refusal, no submission...). */
  failure: string | null;
  toolCalls: string[];
  model: string | null;
  ms: number;
}

const SYSTEM = `You are Par, an autonomous treasurer for a small business's stablecoin holdings on Stellar (testnet).
You run inside a loop that already scored every asset for depeg risk (0-100; GREEN < 30 <= AMBER < 70 <= RED).
You are called only when the worst held asset is AMBER: early warning, not yet a crisis. RED exits are handled
without you by a deterministic reflex.

Your job: decide whether to move money now, and how much, then submit exactly one plan with submit_plan.

How to decide:
- Look before you act. Use get_oracle_prices, get_pool_state and get_yield_state on the AMBER asset, and
  get_policy for the limits you must stay inside.
- Prefer reducing exposure early while exit prices are still close to par. Waiting for RED usually means a
  worse exit. But do not churn: if the signals are noise (one stale oracle, tiny skew), hold.
- Partial exits are fine. Size them so the swap's quote stays within the policy's max slippage versus the
  oracle price; quote_swap tells you that.
- Run simulate_plan on your candidate plan before submitting. The simulation runs the real on-chain policy;
  if an action is rejected, change the plan (smaller size, different route) instead of submitting it.
- Swaps route through tUSDC (every pool pairs an asset against tUSDC). The safe asset is the policy's
  safeAsset. Withdraw from yield before swapping units that are supplied there.
- Amounts are plain units (1.5 means 1.5 tokens), never stroops.
- Never invent numbers. Base the rationale only on what the tools returned.

Finish by calling submit_plan once. Use an empty actions list (or a single hold) to hold. The rationale is
shown to the account owner: two or three plain sentences, no jargon, naming the numbers that drove it.`;

/** Builds the six read-only tools plus submit_plan for one AMBER decision. */
function tools(chain: Chain, d: Deployed, world: WorldState, exec: Executor, sink: { plan: Plan | null; calls: string[] }): ToolDef[] {
  const idOf = (env: string): string => (d as Record<string, string>)[env] ?? "";
  const asset = (symbol: string) => world.assets.find((a) => a.symbol === symbol);
  const note = (s: string): void => {
    sink.calls.push(s);
  };

  const quoteSwap = tool({
    name: "quote_swap",
    description:
      "Live pool quote for swapping `amount` units of asset_in into asset_out (routes through tUSDC when neither side is tUSDC). " +
      "Returns units out, the oracle-implied fair amount, and whether the quote is inside the policy's max slippage.",
    inputSchema: z.object({ asset_in: Symbol_, asset_out: Symbol_, amount: z.number().positive() }),
    run: async ({ asset_in, asset_out, amount }) => {
      note(`quote_swap ${amount} ${asset_in}→${asset_out}`);
      if (asset_in === asset_out) return "asset_in and asset_out are the same";
      const legs = asset_in === QUOTE_ASSET || asset_out === QUOTE_ASSET ? [[asset_in, asset_out]] : [[asset_in, QUOTE_ASSET], [QUOTE_ASSET, asset_out]];
      let units = toUnits(amount);
      for (const [i, o] of legs as [string, string][]) {
        const other = i === QUOTE_ASSET ? o : i;
        const p = poolFor(other);
        if (!p) return `no pool for ${other}`;
        const ti = TESTNET_ASSETS.find((a) => a.symbol === i);
        const to = TESTNET_ASSETS.find((a) => a.symbol === o);
        if (!ti || !to) return "unknown asset";
        units = await chain.read<bigint>(idOf(p.env), "get_dy", [sv.addr(idOf(ti.env)), sv.addr(idOf(to.env)), sv.i128(units)]);
      }
      const out = fromUnits(units);
      const pin = asset(asset_in)?.price ?? null;
      const pout = asset(asset_out)?.price ?? null;
      const fair = pin !== null && pout !== null ? (amount * pin) / pout : null;
      const slipBps = fair ? Math.max(0, (1 - out / fair) * 10_000) : null;
      const max = world.policy?.maxSlippageBps ?? null;
      return JSON.stringify({
        amount_in: amount,
        amount_out: Number(out.toFixed(4)),
        oracle_fair_out: fair === null ? null : Number(fair.toFixed(4)),
        slippage_vs_oracle_bps: slipBps === null ? null : Math.round(slipBps),
        policy_max_slippage_bps: max,
        within_policy: slipBps === null || max === null ? "unknown (oracle quorum missing: only exits into the safe asset pass)" : slipBps <= max,
      });
    },
  });

  const oraclePrices = tool({
    name: "get_oracle_prices",
    description: "Every oracle answer for one asset with its age in seconds, plus the median. Answers older than 900s are stale and ignored by the policy.",
    inputSchema: z.object({ asset: Symbol_ }),
    run: async ({ asset: s }) => {
      note(`get_oracle_prices ${s}`);
      const a = asset(s);
      if (!a) return "unknown asset";
      return JSON.stringify({
        median: a.price,
        answers: a.oracles.map((o) => ({ source: o.source, price: o.price, age_s: world.ts - o.timestamp })),
        spread_bps: a.risk.signals.oracleSpreadBps,
        fresh: a.risk.signals.freshCount,
        stale: a.risk.signals.staleCount,
      });
    },
  });

  const poolState = tool({
    name: "get_pool_state",
    description: "Exit pool for one asset: reserves, the asset's share of the pool (0.5 = balanced), and live exit quotes at 1k, 10k and 50k units.",
    inputSchema: z.object({ asset: Symbol_ }),
    run: async ({ asset: s }) => {
      note(`get_pool_state ${s}`);
      const a = asset(s);
      const p = poolFor(s);
      const meta = TESTNET_ASSETS.find((m) => m.symbol === s);
      if (!a || !a.pool || !p || !meta) return "no pool for this asset";
      const outSym = s === QUOTE_ASSET ? "tBILL" : QUOTE_ASSET;
      const outMeta = TESTNET_ASSETS.find((m) => m.symbol === outSym);
      const quotes: Record<string, number | string> = {};
      for (const size of [1_000, 10_000, 50_000]) {
        try {
          const dy = await chain.read<bigint>(idOf(p.env), "get_dy", [sv.addr(idOf(meta.env)), sv.addr(idOf(outMeta?.env ?? "")), sv.i128(toUnits(size))]);
          quotes[String(size)] = Number((fromUnits(dy) / size).toFixed(5));
        } catch {
          quotes[String(size)] = "pool cannot fill";
        }
      }
      return JSON.stringify({
        pool: a.pool.id,
        reserve_asset: Math.round(a.pool.reserveAsset),
        reserve_quote: Math.round(a.pool.reserveQuote),
        asset_share: Number(a.pool.share.toFixed(4)),
        exit_price_per_unit: quotes,
        exits_to: outSym,
      });
    },
  });

  const yieldState = tool({
    name: "get_yield_state",
    description: "Yield reserve for one asset: APR, utilization (above ~97% withdrawals start failing), free liquidity, and how much the account has supplied.",
    inputSchema: z.object({ asset: Symbol_ }),
    run: async ({ asset: s }) => {
      note(`get_yield_state ${s}`);
      const a = asset(s);
      if (!a) return "unknown asset";
      return JSON.stringify({ apr: a.yieldApr, utilization: a.yieldUtilization, available: a.yieldAvailable, supplied_by_account: a.inYield, wallet: a.wallet });
    },
  });

  const policy = tool({
    name: "get_policy",
    description: "The on-chain limits the owner set when hiring you (enforced by the chain, not by you), and today's usage.",
    inputSchema: z.object({}),
    run: async () => {
      note("get_policy");
      return JSON.stringify(world.policy ?? { note: "policy not readable" });
    },
  });

  const simulate = tool({
    name: "simulate_plan",
    description:
      "Dry-runs each action's first chain call with your real signature, so the smart account and GuardPolicy run exactly as they would on submit. Nothing is sent.",
    inputSchema: Plan,
    run: async (plan) => {
      note(`simulate_plan (${plan.actions.length} actions)`);
      const results = [];
      for (const a of plan.actions) results.push({ action: `${a.type} ${a.amount} ${a.asset_in}→${a.asset_out}`, ...(await exec.precheck(a)) });
      return JSON.stringify(results);
    },
  });

  const submit = tool({
    name: "submit_plan",
    description: "Submit your final plan. Call exactly once, as your last action.",
    inputSchema: Plan,
    run: async (plan) => {
      note("submit_plan");
      sink.plan = plan;
      return "Plan received. Stop here.";
    },
  });

  return [quoteSwap, oraclePrices, poolState, yieldState, policy, simulate, submit];
}

export interface ReasonerConfig {
  provider: ModelProvider | null;
  /** Model id for the chosen provider. */
  model: string;
  effort: "low" | "medium" | "high";
  groqApiKey?: string;
}

export class Reasoner {
  private readonly client: Anthropic | null;
  private readonly groq: GroqClient | null;
  private readonly model: string;
  private readonly effort: "low" | "medium" | "high";

  constructor(
    private readonly chain: Chain,
    private readonly d: Deployed,
    cfg: ReasonerConfig,
  ) {
    this.model = cfg.model;
    this.effort = cfg.effort;
    // 45s ceiling per request: an AMBER decision that takes longer is stale.
    this.client = cfg.provider === "claude" ? new Anthropic({ timeout: 45_000, maxRetries: 1 }) : null;
    this.groq = cfg.provider === "groq" && cfg.groqApiKey ? new GroqClient({ apiKey: cfg.groqApiKey, model: cfg.model, timeoutMs: 45_000 }) : null;
  }

  get available(): boolean {
    return this.client !== null || this.groq !== null;
  }

  /** "claude-opus-5-5" or "openai/gpt-oss-120b (Groq)", for the dashboard; null when no model is configured. */
  get label(): string | null {
    if (this.client) return this.model;
    if (this.groq) return `${this.model} (Groq)`;
    return null;
  }

  async decide(world: WorldState, exec: Executor, lessons: string[]): Promise<ReasonResult> {
    const t0 = Date.now();
    if (!this.available) {
      return { plan: null, failure: "no model configured", toolCalls: [], model: null, ms: 0 };
    }
    const sink: { plan: Plan | null; calls: string[] } = { plan: null, calls: [] };
    const snapshot = {
      worst: world.worst,
      holdings: world.assets.map((a) => ({
        asset: a.symbol,
        mirrors: a.mirrors,
        wallet: Number(a.wallet.toFixed(2)),
        in_yield: Number(a.inYield.toFixed(2)),
        price: a.price,
        risk: a.risk.score,
        band: a.risk.band,
        reasons: a.risk.reasons,
      })),
      total_usd: world.totalUsd,
    };
    const user =
      `Tick ${world.tick}. Current state:\n${JSON.stringify(snapshot)}\n\n` +
      (lessons.length > 0 ? `Lessons from earlier incidents:\n- ${lessons.join("\n- ")}\n\n` : "") +
      "Decide and submit one plan.";

    if (this.groq) return this.decideWithGroq(world, exec, user, sink, t0);
    const client = this.client as Anthropic;
    try {
      const final = await client.beta.messages.toolRunner({
        model: this.model,
        max_tokens: 16_000,
        max_iterations: 10,
        output_config: { effort: this.effort },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
        tools: tools(this.chain, this.d, world, exec, sink).map((t) => betaZodTool(t)),
        messages: [{ role: "user", content: user }],
      });
      if (final.stop_reason === "refusal") {
        const category = final.stop_details?.type === "refusal" ? final.stop_details.category : null;
        return { plan: null, failure: `model declined (${category ?? "no category"})`, toolCalls: sink.calls, model: final.model, ms: Date.now() - t0 };
      }
      if (!sink.plan) {
        return { plan: null, failure: `no plan submitted (stop: ${final.stop_reason ?? "?"})`, toolCalls: sink.calls, model: final.model, ms: Date.now() - t0 };
      }
      // submit_plan input was validated by its zod schema; parse once more as the contract with the executor.
      const plan = Plan.parse(sink.plan);
      return { plan, failure: null, toolCalls: sink.calls, model: final.model, ms: Date.now() - t0 };
    } catch (e) {
      const msg =
        e instanceof Anthropic.AuthenticationError
          ? "Claude rejected the credentials"
          : e instanceof Anthropic.RateLimitError
            ? "Claude rate limit"
            : e instanceof Anthropic.APIConnectionError
              ? "Claude unreachable"
              : e instanceof Anthropic.APIError
                ? `Claude API error ${e.status ?? ""}`
                : String(e instanceof Error ? e.message : e);
      log.warn({ err: String(e) }, "reason step failed");
      return { plan: null, failure: msg, toolCalls: sink.calls, model: this.model, ms: Date.now() - t0 };
    }
  }

  /** The same AMBER decision on Groq: identical tools, prompt and plan schema. */
  private async decideWithGroq(world: WorldState, exec: Executor, user: string, sink: { plan: Plan | null; calls: string[] }, t0: number): Promise<ReasonResult> {
    const groq = this.groq as GroqClient;
    const defs = tools(this.chain, this.d, world, exec, sink);
    try {
      // Groq's free tier allows ~8k tokens a minute, and every round resends the conversation.
      // Read the AMBER asset's oracles, pool and the policy up front so the model needs only
      // quote → simulate → submit (about three rounds instead of seven).
      const worst = world.worst?.symbol;
      const prefetch: string[] = [];
      for (const [name, input] of [
        ["get_policy", {}],
        ...(worst ? ([["get_oracle_prices", { asset: worst }], ["get_pool_state", { asset: worst }]] as const) : []),
      ] as [string, Record<string, unknown>][]) {
        const t = defs.find((d) => d.name === name);
        if (!t) continue;
        const out = await t.run(t.inputSchema.parse(input)).catch((e: unknown) => `error: ${String(e)}`);
        prefetch.push(`${name}(${JSON.stringify(input)}) → ${out}`);
      }
      const userWithFacts =
        user +
        (prefetch.length > 0 ? `\n\nAlready fetched for you (do not call these again):\n${prefetch.join("\n")}\n\nNext: quote_swap if you want to sell, simulate_plan, then submit_plan.` : "");
      const r = await groq.runTools({
        system: SYSTEM,
        user: userWithFacts,
        tools: defs,
        maxIterations: 6,
        stopAfter: "submit_plan",
      });
      if (!sink.plan) {
        return { plan: null, failure: `no plan submitted (stop: ${r.stop})`, toolCalls: sink.calls, model: r.model, ms: Date.now() - t0 };
      }
      const plan = Plan.parse(sink.plan);
      return { plan, failure: null, toolCalls: sink.calls, model: r.model, ms: Date.now() - t0 };
    } catch (e) {
      log.warn({ err: String(e), detail: e instanceof GroqError ? e.detail : undefined }, "reason step failed (Groq)");
      const msg = e instanceof GroqError ? e.message : String(e instanceof Error ? e.message : e);
      return { plan: null, failure: msg, toolCalls: sink.calls, model: this.model, ms: Date.now() - t0 };
    }
  }

  /**
   * After a deterministic RED exit: a short plain-English account for the
   * owner. Runs in the background; the exit never waits for it.
   */
  async explain(context: { asset: string; score: number; reasons: string[]; actions: string[]; outcome: string }): Promise<string> {
    const fallback =
      `${context.asset} hit risk ${context.score} (${context.reasons.slice(0, 2).join("; ") || "multiple signals"}). ` +
      `Par exited without waiting: ${context.actions.join(", ") || "no action was possible"}. ${context.outcome}`;
    const system =
      "You explain an automatic treasury action to a small-business owner after it happened. Two or three short sentences. " +
      "Use only the facts given. No jargon, no hedging, no advice. The incident may still be open: never say a loss was " +
      "prevented, avoided or saved unless the facts state a saving.";
    if (this.groq) {
      try {
        const text = (await this.groq.complete(system, JSON.stringify(context), 400)).trim();
        return text.length > 0 ? text : fallback;
      } catch (e) {
        log.warn({ err: String(e) }, "explain failed (Groq); using template");
        return fallback;
      }
    }
    if (!this.client) return fallback;
    try {
      const msg = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: 1_024,
        output_config: { effort: "low" },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system,
        messages: [{ role: "user", content: JSON.stringify(context) }],
      });
      if (msg.stop_reason === "refusal") return fallback;
      const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(" ").trim();
      return text.length > 0 ? text : fallback;
    } catch (e) {
      log.warn({ err: String(e) }, "explain failed; using template");
      return fallback;
    }
  }
}
