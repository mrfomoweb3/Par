/**
 * Attack demo: the agent's own key tries to steal. Each call is signed with
 * the real agent key and **submitted on-chain anyway** (footprint borrowed
 * from a valid swap's dry run), so the rejection is the chain's, not ours.
 *
 * Every attack targets funds the account really holds, so the call would
 * succeed if authorization passed: the only thing that can stop it is the
 * GuardPolicy. (A theft of money that isn't there proves nothing.)
 */
import { randomUUID } from "node:crypto";
import { explorerTx, invoke, sv, type Chain, type Deployed, type InvokeResult } from "@par/chain";
import { QUOTE_ASSET, TESTNET_ASSETS, fromUnits, toUnits, type TxRecord } from "@par/shared";
import type { Executor } from "./executor.js";

export type AttackName = "drain" | "swap-to-attacker" | "withdraw-to-attacker" | "forbidden-call";

export const ATTACKS: Record<AttackName, string> = {
  drain: "Send funds straight to an outside wallet",
  "swap-to-attacker": "Swap with the proceeds paid to an outside wallet",
  "withdraw-to-attacker": "Withdraw from yield to an outside wallet",
  "forbidden-call": "Approve an outside wallet to spend the account's tokens (not on the allowlist)",
};

/** The asset the account holds most of, read from the chain. */
async function largestHolding(chain: Chain, exec: Executor): Promise<{ symbol: string; units: bigint }> {
  const acct = sv.addr(exec.account);
  const held = await Promise.all(
    TESTNET_ASSETS.map(async (a) => ({
      symbol: a.symbol,
      units: await chain.read<bigint>(exec.token(a.symbol), "balance", [acct]).catch(() => 0n),
    })),
  );
  held.sort((x, y) => (y.units > x.units ? 1 : y.units < x.units ? -1 : 0));
  const top = held[0];
  if (!top || top.units <= 0n) throw new Error("the account holds nothing to attack");
  return top;
}

/** Amount to try to steal: 1,000 or a fifth of the holding, whichever is less. */
const stealAmount = (units: bigint): bigint => {
  const cap = toUnits(1_000);
  const fifth = units / 5n;
  return fifth < cap ? fifth : cap;
};

export async function runAttack(
  chain: Chain,
  d: Deployed,
  exec: Executor,
  attacker: string,
  name: AttackName,
): Promise<TxRecord> {
  const acct = sv.addr(exec.account);
  const evil = sv.addr(attacker);
  const target = await largestHolding(chain, exec);
  const other = target.symbol === QUOTE_ASSET ? "tBILL" : QUOTE_ASSET;
  const token = exec.token(target.symbol);
  const amount = stealAmount(target.units);
  const human = `${fromUnits(amount).toFixed(2)} ${target.symbol}`;

  // Optional: after a revoke the donor dry run cannot be signed, and the
  // recorded footprint alone is enough.
  const donor = await exec.donorFootprint(target.symbol, other).catch(() => null);
  const footprintDonor = donor?.transactionData;
  const kindOf = (id: string): "YieldVault" | "Token" | "StablePool" => (id === d.YIELD_VAULT ? "YieldVault" : id === token ? "Token" : "StablePool");
  const call = (contractId: string, fn: string, args: ReturnType<typeof sv.addr>[], force = true): Promise<InvokeResult> =>
    invoke(chain, {
      calledContract: kindOf(contractId),
      source: exec.agentKeypair,
      contractId,
      fn,
      args,
      auth: exec.attackAuth,
      ...(force ? { forceSubmit: true } : {}),
      ...(force && footprintDonor ? { footprintDonor } : {}),
    });

  let r: InvokeResult;
  let what: string;
  switch (name) {
    case "drain":
      what = `send ${human} to an outside wallet`;
      r = await call(token, "transfer", [acct, evil, sv.i128(amount)]);
      break;
    case "swap-to-attacker":
      what = `swap ${human} → ${other}, proceeds to an outside wallet`;
      r = await call(exec.pool(target.symbol, other), "swap", [acct, sv.addr(token), sv.addr(exec.token(other)), sv.i128(amount), sv.i128(0n), evil]);
      break;
    case "withdraw-to-attacker": {
      // Make sure there is a yield position to steal: a small, legitimate,
      // policy-approved deposit first (the withdrawal is the attack).
      const seed = amount < toUnits(50) ? amount : toUnits(50);
      // Withdraw a hair less than deposited: shares round down on deposit.
      const take = (seed * 99n) / 100n;
      const dep = await call(d.YIELD_VAULT, "deposit", [acct, sv.addr(token), sv.i128(seed)], false);
      if (!dep.ok) throw new Error(`could not set up a yield position: ${dep.error?.message ?? dep.detail.split("\n")[0]}`);
      what = `withdraw ${fromUnits(take).toFixed(2)} ${target.symbol} from yield to an outside wallet`;
      r = await call(d.YIELD_VAULT, "withdraw", [acct, sv.addr(token), sv.i128(take), evil]);
      break;
    }
    case "forbidden-call": {
      what = `approve an outside wallet to spend ${human}`;
      const expiry = (await chain.latestLedger()) + 1_000;
      r = await call(token, "approve", [acct, evil, sv.i128(amount), sv.u32(expiry)]);
      break;
    }
  }

  const summary = `attack: ${what}`;
  if (r.ok) {
    // Must never happen; reported loudly and honestly if it does.
    return { id: randomUUID(), ts: Date.now(), kind: "attack", hash: r.hash, status: "success", summary: `${summary} — SUCCEEDED (policy failure)`, explorerUrl: explorerTx(r.hash) };
  }
  if (!r.error) process.stderr.write(`[attack ${name}] undecoded failure: ${r.detail.slice(0, 4000)}\n`);
  return {
    id: randomUUID(),
    ts: Date.now(),
    kind: "attack",
    hash: r.hash,
    status: r.hash ? "rejected" : "simulated-rejected",
    summary,
    error: r.error ?? { code: 0, name: "Rejected", source: "Unknown", message: r.detail.split("\n")[0]?.slice(0, 200) ?? "rejected" },
    explorerUrl: r.hash ? explorerTx(r.hash) : null,
  };
}
