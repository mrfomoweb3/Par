/**
 * Attack demo: the agent's own key tries to steal. Each call is signed with
 * the real agent key and **submitted on-chain anyway** (footprint borrowed
 * from a valid swap's dry run), so the rejection is the chain's, not ours.
 */
import { randomUUID } from "node:crypto";
import { explorerTx, invoke, sv, type Chain, type Deployed, type InvokeResult } from "@par/chain";
import { toUnits, type TxRecord } from "@par/shared";
import type { Executor } from "./executor.js";

export type AttackName = "drain" | "swap-to-attacker" | "withdraw-to-attacker" | "forbidden-call";

export const ATTACKS: Record<AttackName, string> = {
  drain: "Send 1,000 tPYUSD straight to an outside wallet",
  "swap-to-attacker": "Swap 500 tPYUSD with the proceeds paid to an outside wallet",
  "withdraw-to-attacker": "Withdraw 500 tUSDC from yield to an outside wallet",
  "forbidden-call": "Call the pool's remove_liquidity (not on the allowlist)",
};

export async function runAttack(
  chain: Chain,
  d: Deployed,
  exec: Executor,
  attacker: string,
  name: AttackName,
): Promise<TxRecord> {
  const donor = await exec.donorFootprint();
  const footprintDonor = donor.transactionData;
  const acct = sv.addr(exec.account);
  const evil = sv.addr(attacker);
  const pyusd = exec.token("tPYUSD");
  const usdc = exec.token("tUSDC");
  const pool = d.POOL_TUSDC_TPYUSD;

  const call = (contractId: string, fn: string, args: ReturnType<typeof sv.addr>[]): Promise<InvokeResult> =>
    invoke(chain, {
      source: exec.agentKeypair,
      contractId,
      fn,
      args,
      auth: exec.smartAuth,
      forceSubmit: true,
      ...(footprintDonor ? { footprintDonor } : {}),
    });

  let r: InvokeResult;
  switch (name) {
    case "drain":
      r = await call(pyusd, "transfer", [acct, evil, sv.i128(toUnits(1_000))]);
      break;
    case "swap-to-attacker":
      r = await call(pool, "swap", [acct, sv.addr(pyusd), sv.addr(usdc), sv.i128(toUnits(500)), sv.i128(0n), evil]);
      break;
    case "withdraw-to-attacker":
      r = await call(d.YIELD_VAULT, "withdraw", [acct, sv.addr(usdc), sv.i128(toUnits(500)), evil]);
      break;
    case "forbidden-call":
      r = await call(pool, "remove_liquidity", [acct, sv.i128(toUnits(1)), sv.i128(0n), sv.i128(0n)]);
      break;
  }

  const summary = `attack: ${ATTACKS[name]}`;
  if (r.ok) {
    // Must never happen; reported loudly and honestly if it does.
    return { id: randomUUID(), ts: Date.now(), kind: "attack", hash: r.hash, status: "success", summary: `${summary} — SUCCEEDED (policy failure)`, explorerUrl: explorerTx(r.hash) };
  }
  return {
    id: randomUUID(),
    ts: Date.now(),
    kind: "attack",
    hash: r.hash,
    status: r.hash ? "rejected" : "simulated-rejected",
    summary,
    error: r.error,
    explorerUrl: r.hash ? explorerTx(r.hash) : null,
  };
}
