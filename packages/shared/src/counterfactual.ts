/**
 * Counterfactual: what a passive holder with the same starting allocation
 * would have lost by doing nothing, versus what the agent actually lost.
 * All inputs are measured values (pool exit quotes, executed swaps).
 */

export interface ExecutedSwap {
  /** USD value of what went in, at par for stables (the user's reference). */
  amountIn: number;
  /** Units received of the destination asset. */
  amountOut: number;
  /** USD price of the destination asset at execution (≈1 for safe assets). */
  priceOut: number;
}

export interface PassiveQuote {
  /** Units of the at-risk asset the passive holder still holds. */
  units: number;
  /** Realised USD per unit from a pool exit quote at the worst point. */
  worstExitPrice: number;
  /** Realised USD per unit from a pool exit quote at the end of the incident. */
  endExitPrice: number;
}

export interface Counterfactual {
  agentLossUsd: number;
  passiveLossWorstUsd: number;
  passiveLossEndUsd: number;
  lossAvoidedUsd: number;
}

const cents = (x: number): number => Math.round(x * 100) / 100;

export function agentLoss(swaps: ExecutedSwap[]): number {
  return cents(swaps.reduce((acc, s) => acc + (s.amountIn - s.amountOut * s.priceOut), 0));
}

export function passiveLoss(q: PassiveQuote, at: "worst" | "end"): number {
  const p = at === "worst" ? q.worstExitPrice : q.endExitPrice;
  return cents(q.units * (1 - p));
}

export function counterfactual(swaps: ExecutedSwap[], q: PassiveQuote): Counterfactual {
  const a = agentLoss(swaps);
  const worst = passiveLoss(q, "worst");
  const end = passiveLoss(q, "end");
  return {
    agentLossUsd: a,
    passiveLossWorstUsd: worst,
    passiveLossEndUsd: end,
    lossAvoidedUsd: cents(worst - a),
  };
}

export function formatUsd(x: number): string {
  const sign = x < 0 ? "−" : "";
  return `${sign}$${Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
