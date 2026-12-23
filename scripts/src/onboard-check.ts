/**
 * Headless check of the web app's one-signature hire:
 *   owner signs ONE add_context_rule (Default, a short-lived setup ed25519 key)
 *   → the setup key adds the agent's rules → the setup key removes its own rule.
 * The demo account's owner key stands in for the passkey here.
 *
 *   pnpm tsx src/onboard-check.ts
 */
import { Keypair, xdr } from "@stellar/stellar-sdk";
import { Chain, DEFAULT_HIRE, Ed25519Signer, hireAgent, invoke, loadDeployed, parseEnvFile, repoRoot, sv } from "@par/chain";
import { resolve } from "node:path";
import { post } from "./agent-api.js";

const root = repoRoot();
const env = { ...parseEnvFile(resolve(root, ".env")), ...process.env } as Record<string, string | undefined>;
const d = loadDeployed(root);
const account = d.DEMO_ACCOUNT;
if (!account || !env.OWNER_SECRET_KEY) throw new Error("needs DEMO_ACCOUNT and OWNER_SECRET_KEY");
const owner = Keypair.fromSecret(env.OWNER_SECRET_KEY);
const chain = new Chain();

async function friendbot(pub: string): Promise<void> {
  const r = await fetch(`https://friendbot.stellar.org/?addr=${pub}`);
  if (!r.ok) throw new Error(`friendbot ${r.status}`);
}

const setup = Keypair.random();
await friendbot(setup.publicKey());
console.log("setup key funded", setup.publicKey());

// 1. The ONE owner signature: a Default rule for the setup key, ~5 minutes.
const latest = await chain.latestLedger();
const add = await invoke(chain, {
  source: setup,
  contractId: account,
  fn: "add_context_rule",
  args: [
    sv.enumv("Default"),
    sv.str("par:setup"),
    sv.u32(latest + 60),
    sv.vec([sv.enumv("External", sv.addr(d.ED25519_VERIFIER), sv.bytes(setup.rawPublicKey()))]),
    xdr.ScVal.scvMap([]),
  ],
  auth: { account, signer: new Ed25519Signer(owner, d.ED25519_VERIFIER), role: "owner", ruleFor: () => 0 },
});
if (!add.ok) throw new Error(`setup rule: ${add.error?.message ?? add.detail.slice(0, 300)}`);
const setupRule = Number((add.returnValue as { id: number }).id);
console.log("owner signed once → setup rule", setupRule, add.hash);

// 2. The setup key adds every agent rule.
const rules = await hireAgent(chain, d, account, setup, setup, d.AGENT_PUBLIC_KEY, DEFAULT_HIRE, (m) => console.log("  ", m), setupRule);

// 3. The setup key removes its own rule.
const rm = await invoke(chain, {
  source: setup,
  contractId: account,
  fn: "remove_context_rule",
  args: [sv.u32(setupRule)],
  auth: { account, signer: new Ed25519Signer(setup, d.ED25519_VERIFIER), role: "owner", ruleFor: () => setupRule },
});
console.log("setup rule removed:", rm.ok ? rm.hash : rm.error?.message ?? rm.detail.slice(0, 200));

// 4. Point the agent at the account; it verifies each rule on-chain.
console.log(await post("/account", { account, rules }));
