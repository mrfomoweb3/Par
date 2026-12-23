import { z } from "zod";
import type { Band, RiskScore, OracleAnswer } from "./risk.js";
import type { DecodedError } from "./errors.js";

/** The strict plan the `reason` node must return (validated before use). */
export const PlanAction = z.object({
  type: z.enum(["swap", "withdraw", "supply", "hold"]),
  asset_in: z.string(),
  asset_out: z.string(),
  /** Units of asset_in (plain number, not stroops). 0 for hold. */
  amount: z.number().nonnegative(),
  max_slippage_bps: z.number().int().min(0).max(10_000),
});
export type PlanAction = z.infer<typeof PlanAction>;

export const Plan = z.object({
  actions: z.array(PlanAction).max(8),
  rationale: z.string().min(1).max(2_000),
  confidence: z.number().min(0).max(1),
});
export type Plan = z.infer<typeof Plan>;

export type AgentMode = "live" | "shadow";

export interface PoolState {
  id: string;
  /** Reserve of the asset (units). */
  reserveAsset: number;
  /** Reserve of the quote side (units). */
  reserveQuote: number;
  /** Share of the asset in the pool, 0..1. */
  share: number;
  /** Realised USD per unit for a standard $10k exit. */
  exitPrice: number;
}

export interface AssetState {
  symbol: string;
  mirrors: string;
  /** Units held in the account wallet. */
  wallet: number;
  /** Units supplied to yield. */
  inYield: number;
  /** Median oracle price (null without fresh answers). */
  price: number | null;
  oracles: OracleAnswer[];
  pool: PoolState | null;
  yieldApr: number | null;
  yieldUtilization: number | null;
  /** Free liquidity in the yield reserve (units), i.e. what can be withdrawn now. */
  yieldAvailable: number | null;
  risk: RiskScore;
  testnetMock: boolean;
}

export interface WorldState {
  tick: number;
  ts: number;
  mode: AgentMode;
  network: "testnet" | "mainnet";
  account: string | null;
  totalUsd: number;
  assets: AssetState[];
  worst: { symbol: string; band: Band; score: number } | null;
  agent: { paused: boolean; revoked: boolean; ruleExpiresLedger: number | null };
  policy: PolicySummary | null;
  /** Live (non-mock) Reflector testnet answers, shown separately. */
  liveReflector: { asset: string; price: number; timestamp: number }[];
}

export interface PolicySummary {
  safeAsset: string;
  maxSlippageBps: number;
  maxDailyUsd: number;
  spent24hUsd: number;
  minOracleQuorum: number;
  validUntilLedger: number | null;
}

export type ThoughtKind = "observe" | "score" | "route" | "llm" | "reflex" | "precheck" | "act" | "reflect" | "shadow" | "error";

export interface Thought {
  id: string;
  ts: number;
  tick: number;
  kind: ThoughtKind;
  band?: Band;
  text: string;
}

export type TxKind = "swap" | "withdraw" | "supply" | "journal" | "attack" | "revoke" | "seed" | "chaos";

export interface TxRecord {
  id: string;
  ts: number;
  kind: TxKind;
  hash: string | null;
  status: "pending" | "success" | "rejected" | "failed" | "simulated-rejected";
  summary: string;
  error?: DecodedError | null;
  explorerUrl?: string | null;
}

export interface Incident {
  id: string;
  asset: string;
  startedAt: number;
  endedAt: number | null;
  peakScore: number;
  band: Band;
  actions: string[];
  agentLossUsd: number | null;
  passiveLossUsd: number | null;
  lossAvoidedUsd: number | null;
  journalTx: string | null;
  planHash: string | null;
}

export interface ShadowEvent {
  id: string;
  ts: number;
  asset: string;
  score: number;
  band: Band;
  wouldDo: string;
  reasons: string[];
}

export type StreamEvent =
  | { type: "state"; state: WorldState }
  | { type: "thought"; thought: Thought }
  | { type: "tx"; tx: TxRecord }
  | { type: "incident"; incident: Incident }
  | { type: "shadow"; event: ShadowEvent };
