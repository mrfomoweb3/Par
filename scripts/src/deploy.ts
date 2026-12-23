/**
 * Builds and deploys every Par contract to testnet, issues the test assets
 * (Stellar Asset Contracts), and deploys a headless demo smart account from
 * the canonical OpenZeppelin v0.8.0 account WASM.
 *
 * Idempotent: IDs already in .env.deployed are reused.
 * Writes .env.deployed (public IDs), .env (testnet secrets, gitignored)
 * and DEPLOYMENTS.md.
 */
import { resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { Keypair } from "@stellar/stellar-sdk";
import { CANONICAL, explorerContract } from "@par/chain";
import { TESTNET_ASSETS, ORACLES, POOLS } from "@par/shared";
import {
  DEPLOYED_FILE,
  NET,
  ROOT,
  SECRETS_FILE,
  identity,
  log,
  mergeKv,
  readDeployed,
  secretOf,
  stellar,
} from "./lib.js";

const WASM = (name: string): string => resolve(ROOT, `target/wasm32v1-none/release/par_${name}.wasm`);
const HEADER = "# Written by scripts/deploy.ts — public testnet contract IDs. Safe to commit? No: regenerate per deployment.";

async function main(): Promise<void> {
  const d = readDeployed();
  const put = (k: string, v: string): void => {
    d[k] = v;
    mergeKv(DEPLOYED_FILE, { [k]: v }, HEADER);
  };

  log("identities");
  const admin = identity("par-admin");
  const agent = identity("par-agent");
  const owner = identity("par-owner");
  const attacker = identity("par-attacker");
  const mm = identity("par-mm");
  put("ADMIN_PUBLIC_KEY", admin);
  put("AGENT_PUBLIC_KEY", agent);
  mergeKv(
    SECRETS_FILE,
    {
      ADMIN_SECRET_KEY: secretOf("par-admin"),
      AGENT_SECRET_KEY: secretOf("par-agent"),
      OWNER_SECRET_KEY: secretOf("par-owner"),
      ATTACKER_PUBLIC_KEY: attacker,
      MM_SECRET_KEY: secretOf("par-mm"),
    },
    "# Testnet-only secrets written by scripts/deploy.ts. Never commit.",
  );

  log("building contracts");
  stellar(["contract", "build"]);

  log("test assets (SAC)");
  for (const a of TESTNET_ASSETS) {
    if (d[a.env]) continue;
    const asset = `${a.symbol}:${admin}`;
    let id: string;
    try {
      id = stellar(["contract", "asset", "deploy", "--asset", asset, "--source", "par-admin", ...NET]);
    } catch {
      id = stellar(["contract", "id", "asset", "--asset", asset, ...NET]);
    }
    put(a.env, id);
    log(`  ${a.symbol} ${id}`);
  }

  log("market-maker trustlines (the issuer cannot hold its own asset)");
  if (d.MM_TRUSTLINES !== "1") {
    // The attacker gets trustlines too, so a drain is stopped by GuardPolicy
    // and not merely by a missing trustline.
    for (const who of ["par-mm", "par-attacker"]) {
      for (const a of TESTNET_ASSETS) {
        try {
          stellar(["tx", "new", "change-trust", "--source", who, "--line", `${a.symbol}:${admin}`, ...NET], { quiet: true });
        } catch (e) {
          if (!String(e).includes("exist")) throw e;
        }
      }
    }
    put("MM_TRUSTLINES", "1");
    put("MM_PUBLIC_KEY", mm);
  }

  const deploy = (key: string, wasm: string, ctor: string[] = []): string => {
    const existing = d[key];
    if (existing) return existing;
    const args = ["contract", "deploy", "--wasm", wasm, "--source", "par-admin", ...NET];
    const id = stellar(ctor.length ? [...args, "--", ...ctor] : args);
    put(key, id);
    log(`  ${key} ${id}`);
    return id;
  };

  log("mock oracles (SEP-40, testnet only)");
  for (const o of ORACLES) {
    deploy(o.env, WASM("mock_oracle"), [
      "--admin", admin,
      "--name", o.label,
      "--decimals", "7",
      "--resolution", "300",
      "--base", JSON.stringify({ Other: "USD" }),
    ]);
  }

  log("stable pools");
  for (const p of POOLS) {
    const a = TESTNET_ASSETS.find((x) => x.symbol === p.a);
    const b = TESTNET_ASSETS.find((x) => x.symbol === p.b);
    if (!a || !b) throw new Error(`unknown pool asset ${p.id}`);
    deploy(p.env, WASM("stable_pool"), [
      "--admin", admin,
      "--token_a", d[a.env] ?? "",
      "--token_b", d[b.env] ?? "",
      "--amp", "200",
      "--fee_bps", "4",
    ]);
  }

  log("yield vault (Blend fallback, testnet mock), journal, guard policy");
  deploy("YIELD_VAULT", WASM("yield_vault"), ["--admin", admin]);
  deploy("JOURNAL", WASM("journal"));
  deploy("GUARD_POLICY", WASM("guard_policy"));

  put("ED25519_VERIFIER", CANONICAL.testnet.ed25519Verifier);
  put("WEBAUTHN_VERIFIER", CANONICAL.testnet.webauthnVerifier);
  put("ACCOUNT_WASM_HASH", CANONICAL.testnet.accountWasmHash);

  log("headless demo smart account (owner = par-owner ed25519 key, standing in for a passkey)");
  if (!d.DEMO_ACCOUNT) {
    const ownerPub = Buffer.from(Keypair.fromPublicKey(owner).rawPublicKey()).toString("hex");
    const id = stellar([
      "contract", "deploy",
      "--wasm-hash", CANONICAL.testnet.accountWasmHash,
      "--source", "par-admin", ...NET,
      "--",
      "--signers", JSON.stringify([{ External: [CANONICAL.testnet.ed25519Verifier, ownerPub] }]),
      "--policies", "{}",
    ]);
    put("DEMO_ACCOUNT", id);
    log(`  DEMO_ACCOUNT ${id}`);
  }

  writeDeploymentsMd(d);
  log(`done. IDs in ${DEPLOYED_FILE}`);
}

function writeDeploymentsMd(d: Record<string, string>): void {
  const row = (label: string, key: string, note = ""): string => {
    const id = d[key];
    return id ? `| ${label} | [\`${id}\`](${explorerContract(id)}) | ${note} |` : `| ${label} | — | ${note} |`;
  };
  const md = `# Deployments

Network: **Stellar testnet** (protocol 30). Regenerate with \`pnpm deploy\`.

## Par contracts (ours)

| Contract | ID | Note |
|---|---|---|
${row("GuardPolicy", "GUARD_POLICY", "the agent's on-chain limits")}
${row("Journal", "JOURNAL", "one entry per agent decision")}
${row("Yield vault", "YIELD_VAULT", "**testnet mock** (Blend fallback)")}
${POOLS.map((p) => row(`StablePool ${p.id}`, p.env, "StableSwap, A=200, fee 4 bps")).join("\n")}
${ORACLES.map((o) => row(o.label, o.env, "**testnet mock** SEP-40")).join("\n")}

## Test assets (Stellar Asset Contracts, **testnet mocks**)

| Asset | ID | Stands in for |
|---|---|---|
${TESTNET_ASSETS.map((a) => `| ${a.symbol} | ${d[a.env] ? `[\`${d[a.env]}\`](${explorerContract(d[a.env] ?? "")})` : "—"} | ${a.mirrors} |`).join("\n")}

## OpenZeppelin smart accounts (canonical, via Smart Account Kit)

| Component | ID |
|---|---|
| Account WASM (stellar-accounts v0.8.0) | \`${CANONICAL.testnet.accountWasmHash}\` |
| Ed25519 verifier | [\`${CANONICAL.testnet.ed25519Verifier}\`](${explorerContract(CANONICAL.testnet.ed25519Verifier)}) |
| WebAuthn verifier | [\`${CANONICAL.testnet.webauthnVerifier}\`](${explorerContract(CANONICAL.testnet.webauthnVerifier)}) |
${row("Headless demo account", "DEMO_ACCOUNT", "owner key stands in for a passkey (CLI demo only)")}

## Keys (public)

| Role | Address |
|---|---|
| Admin (mocks, chaos) | \`${d.ADMIN_PUBLIC_KEY ?? "—"}\` |
| Agent (fee payer + ed25519 signer) | \`${d.AGENT_PUBLIC_KEY ?? "—"}\` |

## Demo transactions

See [docs/demo-transactions.md](docs/demo-transactions.md) (written by the scripts as they run).
`;
  writeFileSync(resolve(ROOT, "DEPLOYMENTS.md"), md);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
