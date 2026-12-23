/**
 * Live testnet smoke test of the agent's powers:
 *  1. the agent key swaps 100 tPYUSD → tUSDC for the demo account (allowed);
 *  2. the agent key tries to send tPYUSD to the attacker (forced on-chain:
 *     the chain must reject it with GuardPolicy DestinationNotAllowed).
 */
import { Keypair } from "@stellar/stellar-sdk";
import { Chain, Ed25519Signer, explorerTx, invoke, loadDeployed, parseEnvFile, sv } from "@par/chain";
import { SECRETS_FILE, log, readDeployed } from "./lib.js";
import { decodeRules } from "@par/chain";
import { market, poolId, setPrice, tokenId } from "@par/chain";

async function main(): Promise<void> {
  const secrets = parseEnvFile(SECRETS_FILE);
  for (const [k, v] of Object.entries(secrets)) process.env[k] ??= v;
  const d = loadDeployed();
  const rules = decodeRules(readDeployed().AGENT_RULES);
  const chain = new Chain();
  const agent = Keypair.fromSecret(secrets.AGENT_SECRET_KEY ?? "");
  const account = d.DEMO_ACCOUNT ?? "";
  const signer = new Ed25519Signer(agent, d.ED25519_VERIFIER);
  const auth = {
    account,
    signer,
    role: "agent" as const,
    ruleFor: (c: string) => rules[c],
  };

  log("refreshing tPYUSD/tUSDC on three oracles (quorum)");
  const m = market();
  for (let i = 0; i < 3; i++) {
    await setPrice(m, i, "tPYUSD", 1);
    await setPrice(m, i, "tUSDC", 1);
  }

  const pool = poolId(d, "tPYUSD");
  const pyusd = tokenId(d, "tPYUSD");
  const usdc = tokenId(d, "tUSDC");
  const amt = 100n * 10_000_000n;
  const quote = await chain.read<bigint>(pool, "get_dy", [sv.addr(pyusd), sv.addr(usdc), sv.i128(amt)]);
  log(`quote: 100 tPYUSD → ${Number(quote) / 1e7} tUSDC`);

  const swap = await invoke(chain, {
    source: agent,
    contractId: pool,
    fn: "swap",
    args: [sv.addr(account), sv.addr(pyusd), sv.addr(usdc), sv.i128(amt), sv.i128(quote), sv.addr(account)],
    auth,
  });
  if (!swap.ok) {
    log("SWAP FAILED", swap.stage, swap.error, swap.detail.slice(0, 1500));
    process.exit(1);
  }
  log(`agent swap OK → ${explorerTx(swap.hash)}`);

  const attacker = secrets.ATTACKER_PUBLIC_KEY ?? "";
  const drain = await invoke(chain, {
    source: agent,
    contractId: pyusd,
    fn: "transfer",
    args: [sv.addr(account), sv.addr(attacker), sv.i128(1_000n * 10_000_000n)],
    auth,
    forceSubmit: true,
    footprintDonor: swap.transactionData,
  });
  if (drain.ok) {
    log("!!! DRAIN SUCCEEDED — this must never happen", drain.hash);
    process.exit(2);
  }
  log(`drain rejected at stage=${drain.stage} hash=${drain.hash ?? "-"}`);
  log(`decoded: ${drain.error?.name ?? "?"} — ${drain.error?.message ?? drain.detail.slice(0, 600)}`);
  if (drain.hash) log(`on-chain rejection → ${explorerTx(drain.hash)}`);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
