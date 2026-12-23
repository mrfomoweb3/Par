import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

/** Canonical OpenZeppelin smart-account deployment (Smart Account Kit, v0.8.0). */
export const CANONICAL = {
  testnet: {
    accountWasmHash: "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
    webauthnVerifier: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F",
    ed25519Verifier: "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4",
    relayerUrl: "https://smart-account-relayer-proxy.sdf-ecosystem.workers.dev",
    passphrase: "Test SDF Network ; September 2015",
    rpcUrl: "https://soroban-testnet.stellar.org",
    explorer: "https://stellar.expert/explorer/testnet",
  },
  mainnet: {
    passphrase: "Public Global Stellar Network ; September 2015",
    explorer: "https://stellar.expert/explorer/public",
  },
} as const;

/** Finds the repo root (the folder holding pnpm-workspace.yaml). */
export function repoRoot(start = process.cwd()): string {
  let dir = start;
  for (let i = 0; i < 8; i++) {
    if (existsSync(resolve(dir, "pnpm-workspace.yaml"))) return dir;
    dir = resolve(dir, "..");
  }
  return start;
}

/** Parses a KEY=value file (no interpolation). */
export function parseEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && m[1] && m[2] !== undefined) out[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  }
  return out;
}

const contractId = z.string().regex(/^C[A-Z2-7]{55}$/, "expected a contract ID (C...)");

export const DeployedSchema = z.object({
  TOKEN_TUSDC: contractId,
  TOKEN_TPYUSD: contractId,
  TOKEN_TUSDE: contractId,
  TOKEN_TUSDT0: contractId,
  TOKEN_TBILL: contractId,
  ORACLE_PYTH: contractId,
  ORACLE_REDSTONE: contractId,
  ORACLE_CHAINLINK: contractId,
  ORACLE_REFLECTOR: contractId,
  POOL_TUSDC_TPYUSD: contractId,
  POOL_TUSDC_TUSDE: contractId,
  POOL_TUSDC_TUSDT0: contractId,
  POOL_TUSDC_TBILL: contractId,
  YIELD_VAULT: contractId,
  JOURNAL: contractId,
  GUARD_POLICY: contractId,
  ED25519_VERIFIER: contractId,
  WEBAUTHN_VERIFIER: contractId,
  ACCOUNT_WASM_HASH: z.string().regex(/^[0-9a-f]{64}$/),
  /** Headless demo account (owner = demo ed25519 key standing in for a passkey). */
  DEMO_ACCOUNT: contractId.optional(),
  ADMIN_PUBLIC_KEY: z.string().regex(/^G[A-Z2-7]{55}$/),
  AGENT_PUBLIC_KEY: z.string().regex(/^G[A-Z2-7]{55}$/),
  /** Real Reflector testnet oracle (read-only, shown as live data). */
  REFLECTOR_TESTNET: contractId.optional(),
});
export type Deployed = z.infer<typeof DeployedSchema>;

/** Loads `.env.deployed` merged with process.env (process.env wins). */
export function loadDeployed(root = repoRoot()): Deployed {
  const file = parseEnvFile(resolve(root, ".env.deployed"));
  const merged: Record<string, string | undefined> = { ...file };
  for (const k of Object.keys(DeployedSchema.shape)) {
    if (process.env[k]) merged[k] = process.env[k];
  }
  return DeployedSchema.parse(merged);
}

export function tryLoadDeployed(root = repoRoot()): Deployed | null {
  try {
    return loadDeployed(root);
  } catch {
    return null;
  }
}

export function explorerTx(hash: string, network: "testnet" | "mainnet" = "testnet"): string {
  return `${network === "testnet" ? CANONICAL.testnet.explorer : CANONICAL.mainnet.explorer}/tx/${hash}`;
}

export function explorerContract(id: string, network: "testnet" | "mainnet" = "testnet"): string {
  return `${network === "testnet" ? CANONICAL.testnet.explorer : CANONICAL.mainnet.explorer}/contract/${id}`;
}
