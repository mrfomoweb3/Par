/**
 * Seeds testnet: all prices at 1.0000, deep pool liquidity, open vault
 * reserves, funds the headless demo account and hires the agent on it.
 * Safe to re-run: steps already done are skipped.
 */
import { Keypair } from "@stellar/stellar-sdk";
import { Chain, loadDeployed, parseEnvFile } from "@par/chain";
import { POOLS, TESTNET_ASSETS } from "@par/shared";
import { DEPLOYED_FILE, SECRETS_FILE, log, mergeKv, readDeployed } from "./lib.js";
import { market, mint, must, poolId, setPriceAll, tokenId } from "@par/chain";
import { encodeRules, hireAgent } from "@par/chain";
import { sv } from "@par/chain";

const APR_BPS: Record<string, number> = { tUSDC: 520, tPYUSD: 610, tUSDe: 880, tUSDT0: 470, tBILL: 430 };
const DEMO_HOLDINGS: Record<string, number> = { tPYUSD: 10_000, tUSDC: 6_000, tUSDe: 4_000, tUSDT0: 3_000, tBILL: 2_000 };
const POOL_DEPTH = 1_000_000;

async function main(): Promise<void> {
  const secrets = parseEnvFile(SECRETS_FILE);
  for (const [k, v] of Object.entries(secrets)) process.env[k] ??= v;
  const m = market();
  const d = loadDeployed();
  const flags = readDeployed();
  const done = (k: string): boolean => flags[`SEEDED_${k}`] === "1";
  const mark = (k: string): void => mergeKv(DEPLOYED_FILE, { [`SEEDED_${k}`]: "1" }, "");

  if (!done("PRICES")) {
    log("oracle prices → 1.0000 on all four mocks");
    for (const a of TESTNET_ASSETS) await setPriceAll(m, a.symbol, 1);
    mark("PRICES");
  }

  if (!done("POOLS")) {
    log("pool liquidity");
    const lp = m.mm.publicKey();
    await mint(m, "tUSDC", lp, POOL_DEPTH * POOLS.length);
    for (const p of POOLS) {
      await mint(m, p.b, lp, POOL_DEPTH);
      await must(m, poolId(d, p.b), "add_liquidity", [sv.addr(lp), sv.i128(BigInt(POOL_DEPTH * 1e7)), sv.i128(BigInt(POOL_DEPTH * 1e7)), sv.i128(0n)], m.mm);
      log(`  ${p.id}: ${POOL_DEPTH.toLocaleString()} / ${POOL_DEPTH.toLocaleString()}`);
    }
    mark("POOLS");
  }

  if (!done("VAULT")) {
    log("vault reserves + interest buffer");
    for (const a of TESTNET_ASSETS) {
      await must(m, d.YIELD_VAULT, "add_reserve", [sv.addr(tokenId(d, a.symbol)), sv.u32(APR_BPS[a.symbol] ?? 500)]);
      await mint(m, a.symbol, d.YIELD_VAULT, 50_000);
    }
    mark("VAULT");
  }

  const account = d.DEMO_ACCOUNT;
  if (!account) throw new Error("DEMO_ACCOUNT missing: run deploy");

  if (!done("DEMO_FUNDS")) {
    log(`funding demo account ${account}`);
    for (const [sym, amt] of Object.entries(DEMO_HOLDINGS)) await mint(m, sym, account, amt);
    mark("DEMO_FUNDS");
  }

  if (!flags.AGENT_RULES) {
    log("hiring the agent (owner signs once per rule; web app does this with a passkey)");
    const owner = Keypair.fromSecret(secrets.OWNER_SECRET_KEY ?? "");
    const rules = await hireAgent(new Chain(), d, account, owner, m.admin, d.AGENT_PUBLIC_KEY, undefined, (s) => log(`  ${s}`));
    mergeKv(DEPLOYED_FILE, { AGENT_RULES: encodeRules(rules) }, "");
  }
  log("seed complete");
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
