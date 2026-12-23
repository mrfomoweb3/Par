/**
 * "Hire agent": adds the agent's context rules to a smart account, each with
 * GuardPolicy installed, signed once by the owner. Used headless by seed.ts;
 * the web app does the same with the owner's passkey.
 */
import { Keypair, xdr } from "@stellar/stellar-sdk";
import { Ed25519Signer } from "smart-account-kit";
import { Chain, invoke } from "./invoke.js";
import type { Deployed } from "./config.js";
import { sv } from "./scval.js";
import { ORACLES, POOLS, TESTNET_ASSETS } from "@par/shared";

export interface HireOptions {
  maxSlippageBps: number;
  maxDailyUsd: number;
  minOracleQuorum: number;
  maxOracleAgeSecs: number;
  safeAsset: string;
  validForLedgers: number;
}

export const DEFAULT_HIRE: HireOptions = {
  maxSlippageBps: 50,
  maxDailyUsd: 100_000,
  minOracleQuorum: 3,
  maxOracleAgeSecs: 900,
  safeAsset: "tBILL",
  validForLedgers: 30 * 17_280,
};

const id = (d: Deployed, env: string): string => (d as Record<string, string>)[env] ?? "";

export function guardParams(d: Deployed, o: HireOptions): xdr.ScVal {
  const safe = TESTNET_ASSETS.find((a) => a.symbol === o.safeAsset);
  if (!safe) throw new Error(`unknown safe asset ${o.safeAsset}`);
  return sv.struct({
    allowed_pools: sv.vec(POOLS.map((p) => sv.addr(id(d, p.env)))),
    allowed_yield: sv.vec([sv.addr(d.YIELD_VAULT)]),
    allowed_assets: sv.vec(TESTNET_ASSETS.map((a) => sv.addr(id(d, a.env)))),
    oracles: sv.vec(ORACLES.map((x) => sv.addr(id(d, x.env)))),
    safe_asset: sv.addr(id(d, safe.env)),
    max_slippage_bps: sv.u32(o.maxSlippageBps),
    max_daily_notional: sv.i128(BigInt(Math.round(o.maxDailyUsd * 1e7))),
    min_oracle_quorum: sv.u32(o.minOracleQuorum),
    max_oracle_age: sv.u64(o.maxOracleAgeSecs),
  });
}

/** Every contract the agent gets a rule for, with a short rule name (≤ 20 bytes). */
export function agentTargets(d: Deployed): { name: string; contract: string; guarded: boolean }[] {
  return [
    ...POOLS.map((p) => ({ name: `agent:pool:${p.b}`.slice(0, 20), contract: id(d, p.env), guarded: true })),
    { name: "agent:yield", contract: d.YIELD_VAULT, guarded: true },
    ...TESTNET_ASSETS.map((a) => ({ name: `agent:tok:${a.symbol}`.slice(0, 20), contract: id(d, a.env), guarded: true })),
    { name: "agent:journal", contract: d.JOURNAL, guarded: false },
  ];
}

export function agentSigner(d: Deployed, agentPublic: string): xdr.ScVal {
  return sv.enumv("External", sv.addr(d.ED25519_VERIFIER), sv.bytes(Keypair.fromPublicKey(agentPublic).rawPublicKey()));
}

/** Adds all agent rules. Returns contract → rule id. */
export async function hireAgent(
  chain: Chain,
  d: Deployed,
  account: string,
  owner: Keypair,
  feePayer: Keypair,
  agentPublic: string,
  o: HireOptions = DEFAULT_HIRE,
  onStep?: (msg: string) => void,
  /** The owner-side rule that authorises wallet admin: 0 (Default) headless, or the web flow's short-lived setup rule. */
  ownerRule = 0,
): Promise<Record<string, number>> {
  const ownerSigner = new Ed25519Signer(owner, d.ED25519_VERIFIER);
  const latest = await chain.latestLedger();
  const validUntil = latest + o.validForLedgers;
  const params = guardParams(d, o);
  const rules: Record<string, number> = {};
  for (const t of agentTargets(d)) {
    const policies = t.guarded
      ? xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: sv.addr(d.GUARD_POLICY), val: params })])
      : xdr.ScVal.scvMap([]);
    const r = await invoke(chain, {
      source: feePayer,
      contractId: account,
      fn: "add_context_rule",
      args: [
        sv.enumv("CallContract", sv.addr(t.contract)),
        sv.str(t.name),
        sv.u32(validUntil),
        sv.vec([agentSigner(d, agentPublic)]),
        policies,
      ],
      auth: { account, signer: ownerSigner, role: "owner", ruleFor: () => ownerRule },
    });
    if (!r.ok) throw new Error(`add_context_rule ${t.name} failed at ${r.stage}: ${r.error?.message ?? r.detail.slice(0, 400)}`);
    const rule = r.returnValue as { id: number };
    rules[t.contract] = Number(rule.id);
    onStep?.(`${t.name} → rule ${rule.id} (${r.hash})`);
  }
  return rules;
}

export function encodeRules(rules: Record<string, number>): string {
  return Object.entries(rules)
    .map(([c, i]) => `${c}:${i}`)
    .join(",");
}

export function decodeRules(s: string | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const part of (s ?? "").split(",")) {
    const [c, i] = part.split(":");
    if (c && i) out[c] = Number(i);
  }
  return out;
}
