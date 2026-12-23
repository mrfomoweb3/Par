/**
 * precheck + act. A plan becomes concrete chain calls; each call is first
 * simulated with the agent's real signature (so the smart account runs
 * __check_auth and GuardPolicy), and only a passing simulation is submitted.
 * A swap the policy rejects for slippage is retried in smaller pieces; the
 * rest waits for the next tick. Nothing here can widen what the chain allows.
 */
import { createHash, randomUUID } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import { Chain, Ed25519Signer, explorerTx, invoke, sv, type Deployed, type InvokeResult, type SmartAuth } from "@par/chain";
import {
  QUOTE_ASSET,
  TESTNET_ASSETS,
  fromUnits,
  poolFor,
  toUnits,
  type ExecutedSwap,
  type Plan,
  type PlanAction,
  type TxKind,
  type TxRecord,
  type WorldState,
} from "@par/shared";

/** Extra room under the live quote so a block of drift does not fail the swap. */
const QUOTE_BUFFER_BPS = 10;
const MAX_HALVINGS = 3;

export interface ExecutionReport {
  txs: TxRecord[];
  swaps: ExecutedSwap[];
  /** Plain-English notes for the thought stream. */
  notes: string[];
  /** Units of each asset that could not move this tick. */
  leftover: Record<string, number>;
  stoppedBy: string | null;
}

export type Emit = (tx: TxRecord) => void;

const idOf = (d: Deployed, env: string): string => (d as Record<string, string>)[env] ?? "";

export function planHash(plan: Plan): string {
  return createHash("sha256").update(JSON.stringify(plan)).digest("hex");
}

export class Executor {
  private readonly auth: SmartAuth;
  private readonly agent: Keypair;
  /** Rule ids the agent was last granted; kept after a revoke for the attack demo. */
  private readonly lastGranted: Record<string, number>;

  constructor(
    private readonly chain: Chain,
    private readonly d: Deployed,
    readonly account: string,
    agentSecret: string,
    private readonly rules: Record<string, number>,
  ) {
    this.agent = Keypair.fromSecret(agentSecret);
    const signer = new Ed25519Signer(this.agent, d.ED25519_VERIFIER);
    this.auth = { account, signer, role: "agent", ruleFor: (c) => rules[c] };
    this.lastGranted = { ...rules };
  }

  /**
   * Auth for the attack demo: after a revoke it still signs with the rule ids
   * the agent last held, so the chain (not this client) refuses the call.
   */
  get attackAuth(): SmartAuth {
    if (Object.keys(this.rules).length > 0) {
      for (const k of Object.keys(this.lastGranted)) delete this.lastGranted[k];
      Object.assign(this.lastGranted, this.rules);
    }
    return { ...this.auth, ruleFor: (c) => this.rules[c] ?? this.lastGranted[c] };
  }

  token(symbol: string): string {
    const m = TESTNET_ASSETS.find((a) => a.symbol === symbol);
    if (!m) throw new Error(`unknown asset ${symbol}`);
    return idOf(this.d, m.env);
  }

  private poolContract(symbolIn: string, symbolOut: string): string {
    const other = symbolIn === QUOTE_ASSET ? symbolOut : symbolIn;
    const p = poolFor(other);
    if (!p || (p.a !== symbolIn && p.b !== symbolIn) || (p.a !== symbolOut && p.b !== symbolOut)) {
      throw new Error(`no direct pool ${symbolIn}→${symbolOut}`);
    }
    return idOf(this.d, p.env);
  }

  /** The direct pool between two assets (attack demo needs it). */
  pool(symbolIn: string, symbolOut: string): string {
    return this.poolContract(symbolIn, symbolOut);
  }

  private call(contractId: string, fn: string, args: ReturnType<typeof sv.addr>[], dryRun: boolean): Promise<InvokeResult> {
    const calledContract = contractId === this.d.YIELD_VAULT ? "YieldVault" : contractId === this.d.JOURNAL ? undefined : "StablePool";
    return invoke(this.chain, { source: this.agent, contractId, fn, args, auth: this.auth, dryRun, ...(calledContract ? { calledContract } : {}) });
  }

  private record(kind: TxKind, summary: string, r: InvokeResult): TxRecord {
    return {
      id: randomUUID(),
      ts: Date.now(),
      kind,
      hash: r.hash || null,
      status: r.ok ? "success" : r.hash ? "rejected" : "simulated-rejected",
      summary,
      error: r.ok ? null : r.error,
      explorerUrl: r.hash ? explorerTx(r.hash) : null,
    };
  }

  /** One direct-pool swap with precheck and halving. Returns units received. */
  private async swapLeg(
    world: WorldState,
    symbolIn: string,
    symbolOut: string,
    amount: number,
    report: ExecutionReport,
    emit: Emit,
  ): Promise<number> {
    const pool = this.poolContract(symbolIn, symbolOut);
    const tin = this.token(symbolIn);
    const tout = this.token(symbolOut);
    let remaining = amount;
    let received = 0;
    let chunk = amount;
    let halvings = 0;
    while (remaining > 0.0000001 && halvings <= MAX_HALVINGS) {
      const size = Math.min(chunk, remaining);
      const units = toUnits(size);
      const quote = await this.chain.read<bigint>(pool, "get_dy", [sv.addr(tin), sv.addr(tout), sv.i128(units)]);
      const minOut = (quote * BigInt(10_000 - QUOTE_BUFFER_BPS)) / 10_000n;
      const args = [sv.addr(this.account), sv.addr(tin), sv.addr(tout), sv.i128(units), sv.i128(minOut), sv.addr(this.account)];
      const label = `swap ${size.toFixed(2)} ${symbolIn} → ${symbolOut} (quote ${fromUnits(quote).toFixed(2)})`;

      const pre = await this.call(pool, "swap", args, true);
      if (!pre.ok) {
        const name = pre.error?.name ?? "rejected";
        if (name === "SlippageExceeded" && halvings < MAX_HALVINGS) {
          report.notes.push(`precheck: ${label} rejected by ${pre.error?.source ?? "chain"} (${name}); trying half the size`);
          chunk = size / 2;
          halvings++;
          continue;
        }
        report.notes.push(`precheck: ${label} rejected — ${pre.error?.message ?? pre.detail.split("\n")[0]}`);
        report.stoppedBy = name;
        break;
      }

      const r = await this.call(pool, "swap", args, false);
      const tx = this.record("swap", label, r);
      report.txs.push(tx);
      emit(tx);
      if (!r.ok) {
        report.stoppedBy = r.error?.name ?? r.stage;
        break;
      }
      const out = fromUnits(BigInt(r.returnValue as bigint));
      const outAsset = world.assets.find((a) => a.symbol === symbolOut);
      // Loss is measured against par: one unit of a stablecoin should be worth $1.
      report.swaps.push({
        amountIn: size,
        amountOut: out,
        priceOut: outAsset?.price ?? 1,
      });
      received += out;
      remaining -= size;
    }
    if (remaining > 0.0000001) report.leftover[symbolIn] = (report.leftover[symbolIn] ?? 0) + remaining;
    return received;
  }

  private async swap(world: WorldState, a: PlanAction, report: ExecutionReport, emit: Emit): Promise<void> {
    if (a.asset_in === a.asset_out || a.amount <= 0) return;
    if (a.asset_in === QUOTE_ASSET || a.asset_out === QUOTE_ASSET) {
      await this.swapLeg(world, a.asset_in, a.asset_out, a.amount, report, emit);
      return;
    }
    // Two hops through tUSDC: every pool pairs an asset against it.
    const mid = await this.swapLeg(world, a.asset_in, QUOTE_ASSET, a.amount, report, emit);
    if (mid > 0 && report.stoppedBy === null) await this.swapLeg(world, QUOTE_ASSET, a.asset_out, mid, report, emit);
  }

  private async vault(kind: "withdraw" | "supply", a: PlanAction, report: ExecutionReport, emit: Emit): Promise<number> {
    const symbol = kind === "withdraw" ? a.asset_in : a.asset_out;
    const token = this.token(symbol);
    const units = toUnits(a.amount);
    const fn = kind === "withdraw" ? "withdraw" : "deposit";
    const args =
      kind === "withdraw"
        ? [sv.addr(this.account), sv.addr(token), sv.i128(units), sv.addr(this.account)]
        : [sv.addr(this.account), sv.addr(token), sv.i128(units)];
    const label = `${kind} ${a.amount.toFixed(2)} ${symbol} ${kind === "withdraw" ? "from" : "to"} yield`;
    const pre = await this.call(this.d.YIELD_VAULT, fn, args, true);
    if (!pre.ok) {
      report.notes.push(`precheck: ${label} rejected — ${pre.error?.message ?? pre.detail.split("\n")[0]}`);
      report.leftover[symbol] = (report.leftover[symbol] ?? 0) + a.amount;
      return 0;
    }
    const r = await this.call(this.d.YIELD_VAULT, fn, args, false);
    const tx = this.record(kind === "withdraw" ? "withdraw" : "supply", label, r);
    report.txs.push(tx);
    emit(tx);
    return r.ok ? a.amount : 0;
  }

  /** Dry-runs the first chain call of one action. Nothing is submitted. */
  async precheck(a: PlanAction): Promise<{ ok: boolean; note: string }> {
    try {
      if (a.type === "hold") return { ok: true, note: "hold: nothing to check" };
      if (a.type === "withdraw" || a.type === "supply") {
        const symbol = a.type === "withdraw" ? a.asset_in : a.asset_out;
        const token = this.token(symbol);
        const units = toUnits(a.amount);
        const r =
          a.type === "withdraw"
            ? await this.call(this.d.YIELD_VAULT, "withdraw", [sv.addr(this.account), sv.addr(token), sv.i128(units), sv.addr(this.account)], true)
            : await this.call(this.d.YIELD_VAULT, "deposit", [sv.addr(this.account), sv.addr(token), sv.i128(units)], true);
        return r.ok ? { ok: true, note: `${a.type} ${a.amount} ${symbol}: passes` } : { ok: false, note: r.error?.message ?? r.detail.split("\n")[0] ?? "rejected" };
      }
      const firstOut = a.asset_in === QUOTE_ASSET || a.asset_out === QUOTE_ASSET ? a.asset_out : QUOTE_ASSET;
      const pool = this.poolContract(a.asset_in, firstOut);
      const tin = this.token(a.asset_in);
      const tout = this.token(firstOut);
      const units = toUnits(a.amount);
      const quote = await this.chain.read<bigint>(pool, "get_dy", [sv.addr(tin), sv.addr(tout), sv.i128(units)]);
      const minOut = (quote * BigInt(10_000 - QUOTE_BUFFER_BPS)) / 10_000n;
      const r = await this.call(
        pool,
        "swap",
        [sv.addr(this.account), sv.addr(tin), sv.addr(tout), sv.i128(units), sv.i128(minOut), sv.addr(this.account)],
        true,
      );
      const leg = `${a.amount} ${a.asset_in} → ${fromUnits(quote).toFixed(4)} ${firstOut}`;
      return r.ok ? { ok: true, note: `${leg}: passes policy` } : { ok: false, note: `${leg}: ${r.error?.name ?? "rejected"} — ${r.error?.message ?? r.detail.split("\n")[0]}` };
    } catch (e) {
      return { ok: false, note: String(e instanceof Error ? e.message : e).slice(0, 200) };
    }
  }

  /** Runs a validated plan. Actions run in order; a hard policy stop ends the run. */
  async execute(world: WorldState, plan: Plan, emit: Emit): Promise<ExecutionReport> {
    const report: ExecutionReport = { txs: [], swaps: [], notes: [], leftover: {}, stoppedBy: null };
    for (const a of plan.actions) {
      if (report.stoppedBy && report.stoppedBy !== "SlippageExceeded") break;
      if (a.type === "hold") continue;
      if (a.type === "withdraw") await this.vault("withdraw", a, report, emit);
      else if (a.type === "supply") await this.vault("supply", a, report, emit);
      else await this.swap(world, a, report, emit);
    }
    return report;
  }

  /** Writes a journal entry (unguarded journal rule; the agent can only write its own account's log). */
  async journal(kind: string, riskScore: number, hashHex: string, uri: string): Promise<TxRecord> {
    const args = [
      sv.addr(this.account),
      sv.sym(kind.slice(0, 32)),
      sv.u32(Math.max(0, Math.min(100, Math.round(riskScore)))),
      sv.bytes(Buffer.from(hashHex, "hex")),
      sv.str(uri.slice(0, 200)),
    ];
    const r = await this.call(this.d.JOURNAL, "record", args, false);
    return this.record("journal", `journal: ${kind} (risk ${Math.round(riskScore)})`, r);
  }

  /** Dry-runs a valid swap to borrow its footprint (attack demo needs it). */
  async donorFootprint(symbolIn: string, symbolOut: string): Promise<InvokeResult> {
    const pool = this.poolContract(symbolIn, symbolOut);
    const tin = this.token(symbolIn);
    const tout = this.token(symbolOut);
    const units = toUnits(1);
    const quote = await this.chain.read<bigint>(pool, "get_dy", [sv.addr(tin), sv.addr(tout), sv.i128(units)]);
    return this.call(
      pool,
      "swap",
      [sv.addr(this.account), sv.addr(tin), sv.addr(tout), sv.i128(units), sv.i128((quote * 9_990n) / 10_000n), sv.addr(this.account)],
      true,
    );
  }

  get agentKeypair(): Keypair {
    return this.agent;
  }

  get smartAuth(): SmartAuth {
    return this.auth;
  }
}
