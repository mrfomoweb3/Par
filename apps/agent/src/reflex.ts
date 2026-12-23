/**
 * reflex_exit: the RED path. Deterministic, no LLM, no waiting on a model.
 * For each held asset in RED: pull it out of yield, then swap it toward the
 * safe side (tUSDC, or the safe asset when tUSDC itself is at risk).
 */
import { QUOTE_ASSET, type AssetState, type Plan, type PlanAction, type WorldState } from "@par/shared";

const DUST = 0.01;
/** Keep a sliver of free liquidity: a withdraw for the full amount races other leavers. */
const AVAILABLE_HAIRCUT = 0.98;

function onlyYieldStress(a: AssetState): boolean {
  return a.risk.signals.pegDevBps < 50 && a.risk.signals.exitSlipBps < 50 && a.risk.signals.yieldUtilization >= 0.9;
}

export function reflexPlan(world: WorldState): Plan {
  const safe = world.policy?.safeAsset ?? "tBILL";
  const slip = world.policy?.maxSlippageBps ?? 50;
  const quote = world.assets.find((a) => a.symbol === QUOTE_ASSET);
  const quoteUnsafe = quote ? quote.risk.band !== "GREEN" : false;
  const actions: PlanAction[] = [];
  const why: string[] = [];

  for (const a of world.assets) {
    if (a.risk.band !== "RED" || a.symbol === safe) continue;
    const pulled = a.inYield > DUST ? Math.min(a.inYield, (a.yieldAvailable ?? a.inYield) * AVAILABLE_HAIRCUT) : 0;
    if (pulled > DUST) {
      actions.push({ type: "withdraw", asset_in: a.symbol, asset_out: a.symbol, amount: round(pulled), max_slippage_bps: 0 });
    }
    if (onlyYieldStress(a)) {
      why.push(`${a.symbol}: yield reserve ${(a.risk.signals.yieldUtilization * 100).toFixed(1)}% utilized, peg fine — withdraw only`);
      continue;
    }
    const units = a.wallet + pulled;
    if (units <= DUST) continue;
    const dest = a.symbol === QUOTE_ASSET || quoteUnsafe ? safe : QUOTE_ASSET;
    actions.push({ type: "swap", asset_in: a.symbol, asset_out: dest, amount: round(units), max_slippage_bps: slip });
    why.push(`${a.symbol} RED ${a.risk.score} (${a.risk.reasons.slice(0, 2).join("; ") || a.risk.floor || "score"}) — exit to ${dest}`);
  }

  return {
    actions: actions.slice(0, 8),
    rationale: why.length > 0 ? `Reflex exit: ${why.join(" · ")}` : "Reflex: nothing held in RED",
    confidence: 1,
  };
}

const round = (x: number): number => Math.floor(x * 1e7) / 1e7;
