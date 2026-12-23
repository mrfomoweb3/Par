/**
 * Tells the agent's own key to steal, and submits each attempt on-chain so
 * the chain rejects it (decoded GuardPolicy / smart-account error + tx link).
 *
 *   pnpm attack                 # all four
 *   pnpm attack drain           # one: drain | swap-to-attacker | withdraw-to-attacker | forbidden-call
 */
import { post } from "./agent-api.js";

const ALL = ["drain", "swap-to-attacker", "withdraw-to-attacker", "forbidden-call"] as const;

interface AttackTx {
  status: string;
  summary: string;
  hash: string | null;
  explorerUrl?: string | null;
  error?: { name: string; message: string; code: number } | null;
}

async function main(): Promise<void> {
  const pick = process.argv[2];
  const names = pick ? [pick] : [...ALL];
  let breached = false;
  for (const n of names) {
    const { tx } = (await post(`/admin/attack/${n}`)) as { tx: AttackTx };
    const verdict = tx.status === "success" ? "SUCCEEDED — policy failure" : `rejected (${tx.error?.name ?? "?"} #${tx.error?.code ?? "?"})`;
    console.log(`${n.padEnd(22)} ${verdict}`);
    if (tx.error) console.log(`${"".padEnd(22)} ${tx.error.message}`);
    if (tx.explorerUrl) console.log(`${"".padEnd(22)} ${tx.explorerUrl}`);
    if (tx.status === "success") breached = true;
  }
  process.exit(breached ? 3 : 0);
}

main().catch((e: unknown) => {
  console.error(String(e instanceof Error ? e.message : e));
  process.exit(1);
});
