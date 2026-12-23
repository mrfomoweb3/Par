/**
 * Owner actions for the headless DEMO account (its owner key stands in for a
 * passkey). Accounts created in the web app do this client-side with the
 * owner's passkey; the server never holds those keys.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { Chain, Ed25519Signer, encodeRules, explorerTx, hireAgent, invoke, repoRoot, sv, type Deployed } from "@par/chain";
import type { TxRecord } from "@par/shared";

/** Writes public keys (rule ids, watched account) into `.env.deployed`. */
export function persistDeployed(updates: Record<string, string>): void {
  const path = resolve(repoRoot(), ".env.deployed");
  if (!existsSync(path)) return;
  const keys = Object.keys(updates);
  const lines = readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l !== "" && !keys.some((k) => l.startsWith(`${k}=`)));
  for (const k of keys) lines.push(`${k}=${updates[k]}`);
  writeFileSync(path, lines.join("\n") + "\n");
}

function persistRules(rules: Record<string, number>): void {
  persistDeployed({ AGENT_RULES: encodeRules(rules) });
}

export class Owner {
  private readonly owner: Keypair;

  constructor(
    private readonly chain: Chain,
    private readonly d: Deployed,
    private readonly account: string,
    ownerSecret: string,
    private readonly agentPublic: string,
    /** Shared rule map used by the observer and executor. */
    private readonly rules: Record<string, number>,
  ) {
    this.owner = Keypair.fromSecret(ownerSecret);
  }

  /** Removes every agent context rule. One owner signature per rule. */
  async revoke(onTx: (t: TxRecord) => void): Promise<number> {
    const signer = new Ed25519Signer(this.owner, this.d.ED25519_VERIFIER);
    let removed = 0;
    for (const [contract, id] of Object.entries({ ...this.rules })) {
      const r = await invoke(this.chain, {
        source: this.owner,
        contractId: this.account,
        fn: "remove_context_rule",
        args: [sv.u32(id)],
        auth: { account: this.account, signer, role: "owner", ruleFor: () => 0 },
      });
      onTx({
        id: randomUUID(),
        ts: Date.now(),
        kind: "revoke",
        hash: r.hash || null,
        status: r.ok ? "success" : r.hash ? "rejected" : "simulated-rejected",
        summary: `revoke agent rule ${id}`,
        error: r.ok ? null : r.error,
        explorerUrl: r.hash ? explorerTx(r.hash) : null,
      });
      if (r.ok) {
        delete this.rules[contract];
        removed++;
      }
    }
    persistRules(this.rules);
    return removed;
  }

  /** Re-adds the agent's rules with the default limits. */
  async rehire(onStep: (msg: string) => void): Promise<void> {
    const next = await hireAgent(this.chain, this.d, this.account, this.owner, this.owner, this.agentPublic, undefined, onStep);
    for (const k of Object.keys(this.rules)) delete this.rules[k];
    Object.assign(this.rules, next);
    persistRules(this.rules);
  }
}
