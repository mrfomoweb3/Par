/** score: raw chain reads → per-asset risk (pure math from @par/shared). */
import { TESTNET_ASSETS, median, score, type AgentMode, type AssetState, type WorldState } from "@par/shared";
import type { RawWorld } from "./observe.js";

/** Oracle resolution and staleness window (match the deployed mocks and GuardPolicy). */
export const ORACLE_RESOLUTION = 300;
export const ORACLE_MAX_AGE = 900;

/** Keeps ~3 minutes of peg deviation per asset for the velocity signal. */
export class PegHistory {
  private h = new Map<string, { ts: number; dev: number }[]>();

  record(symbol: string, ts: number, dev: number): void {
    const list = (this.h.get(symbol) ?? []).filter((x) => ts - x.ts <= 180);
    list.push({ ts, dev });
    this.h.set(symbol, list);
  }

  /** Peg deviation closest to 60s ago, if we have one at least 30s old. */
  ago60(symbol: string, now: number): number | null {
    const old = (this.h.get(symbol) ?? []).filter((x) => now - x.ts >= 30);
    if (old.length === 0) return null;
    const best = old.reduce((a, b) => (Math.abs(now - a.ts - 60) <= Math.abs(now - b.ts - 60) ? a : b));
    return best.dev;
  }

  clear(): void {
    this.h.clear();
  }
}

export interface ScoreContext {
  tick: number;
  mode: AgentMode;
  account: string;
  paused: boolean;
  history: PegHistory;
}

export function scoreWorld(raw: RawWorld, ctx: ScoreContext): WorldState {
  const assets: AssetState[] = raw.assets.map((a) => {
    const meta = TESTNET_ASSETS.find((m) => m.symbol === a.symbol);
    const risk = score({
      now: raw.ts,
      oracles: a.oracles,
      resolution: ORACLE_RESOLUTION,
      maxAge: ORACLE_MAX_AGE,
      poolShare: a.pool?.share ?? null,
      exitPrice: a.pool && a.pool.exitPrice > 0 ? a.pool.exitPrice : null,
      pegDevBps60sAgo: ctx.history.ago60(a.symbol, raw.ts),
      yieldUtilization: a.yieldUtilization,
    });
    ctx.history.record(a.symbol, raw.ts, risk.signals.pegDevBps);
    return {
      symbol: a.symbol,
      mirrors: meta?.mirrors ?? a.symbol,
      wallet: a.wallet,
      inYield: a.inYield,
      price: risk.signals.median,
      oracles: a.oracles,
      pool: a.pool
        ? {
            id: a.pool.id,
            reserveAsset: a.pool.reserveAsset,
            reserveQuote: a.pool.reserveQuote,
            share: a.pool.share,
            exitPrice: a.pool.exitPrice,
          }
        : null,
      yieldApr: a.yieldApr,
      yieldUtilization: a.yieldUtilization,
      yieldAvailable: a.yieldAvailable,
      risk,
      testnetMock: meta?.testnetMock ?? true,
    };
  });

  // Value holdings at the oracle median, or the pool exit price when oracles are stale.
  const totalUsd = assets.reduce((acc, a) => {
    const px = a.price ?? (a.pool && a.pool.exitPrice > 0 ? a.pool.exitPrice : 1);
    return acc + (a.wallet + a.inYield) * px;
  }, 0);

  const held = assets.filter((a) => a.wallet + a.inYield > 0.0000001);
  const worstAsset = (held.length > 0 ? held : assets).reduce<AssetState | null>(
    (w, a) => (w === null || a.risk.score > w.risk.score ? a : w),
    null,
  );

  return {
    tick: ctx.tick,
    ts: raw.ts,
    mode: ctx.mode,
    network: "testnet",
    account: ctx.account,
    totalUsd: Math.round(totalUsd * 100) / 100,
    assets,
    worst: worstAsset ? { symbol: worstAsset.symbol, band: worstAsset.risk.band, score: worstAsset.risk.score } : null,
    agent: { paused: ctx.paused, revoked: raw.revoked, ruleExpiresLedger: raw.ruleExpiresLedger },
    policy: raw.policy,
    liveReflector: [],
  };
}

/** Median helper re-export for callers that price legs. */
export const medianPrice = median;
