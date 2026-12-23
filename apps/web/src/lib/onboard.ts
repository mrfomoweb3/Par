"use client";
/**
 * Passkey onboarding, entirely in the browser (testnet).
 *
 * The passkey is the account's owner and signs exactly once per owner action.
 * Hiring needs eleven `add_context_rule` calls (one per pool, token, vault and
 * the journal), so the passkey signs ONE rule that admits a throwaway setup key
 * for about five minutes; that key adds the agent's rules and then deletes its
 * own rule. If anything stops halfway, the setup rule still expires on its own.
 * The setup key lives only in this tab's memory and holds only Friendbot XLM.
 * Fees are paid by a separate per-browser fee key with no account authority.
 */
import { Keypair } from "@stellar/stellar-sdk";
import type { SmartAccountKit } from "smart-account-kit";
import { Chain, Ed25519Signer, hireAgent, invoke, sv, type Deployed, type HireOptions } from "@par/chain/browser";
import { AGENT_URL } from "./useAgent";

export interface Deployment {
  network: string;
  rpcUrl: string;
  passphrase: string;
  contracts: Deployed;
  watching: string | null;
  faucet: boolean;
}

export interface Session {
  contractId: string;
  credentialId: string;
  /** contract → rule id, once hired */
  rules: Record<string, number> | null;
}

const KEY = "par:session";

export function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

export function saveSession(s: Session | null): void {
  if (s) localStorage.setItem(KEY, JSON.stringify(s));
  else localStorage.removeItem(KEY);
}

export async function fetchDeployment(): Promise<Deployment> {
  const r = await fetch(`${AGENT_URL}/deployment`, { signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error("The Par agent isn't reachable, so the testnet contract addresses can't be loaded.");
  return (await r.json()) as Deployment;
}

/**
 * This browser's fee payer: a Friendbot-funded testnet key that deploys the
 * smart account and pays transaction fees. It has no authority over the
 * account (the passkey owns it), so it can live in localStorage. The SDF
 * relayer would sponsor fees instead, but it only serves allowlisted origins.
 */
const FEE_KEY = "par:feeKey";
async function feeKey(): Promise<Keypair> {
  const saved = localStorage.getItem(FEE_KEY);
  const key = saved ? Keypair.fromSecret(saved) : Keypair.random();
  if (!saved) localStorage.setItem(FEE_KEY, key.secret());
  // Funds a new key; for an existing one Friendbot answers 400 (already funded), which is fine.
  const r = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(key.publicKey())}`, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
  if (!saved && (!r || !r.ok)) {
    localStorage.removeItem(FEE_KEY);
    throw new Error("Friendbot didn't fund this browser's testnet fee key. Try again in a moment.");
  }
  return key;
}

let kitPromise: Promise<SmartAccountKit> | null = null;
async function kitFor(dep: Deployment): Promise<SmartAccountKit> {
  kitPromise ??= Promise.all([import("smart-account-kit"), feeKey()])
    .then(
      ([{ SmartAccountKit: Kit, IndexedDBStorage }, fee]) =>
        new Kit({
          // Persist the wallet's birth record in this browser. With the default
          // in-memory store, reconnecting after a page load falls back to an
          // indexer, which doesn't vouch for wallets from our own deployer.
          storage: new IndexedDBStorage(),
          rpcUrl: dep.rpcUrl,
          networkPassphrase: dep.passphrase,
          accountWasmHash: dep.contracts.ACCOUNT_WASM_HASH,
          webauthnVerifierAddress: dep.contracts.WEBAUTHN_VERIFIER,
          ed25519VerifierAddress: dep.contracts.ED25519_VERIFIER,
          deployerSecret: fee.secret(),
          rpName: "Par",
        }),
    )
    .catch((e: unknown) => {
      kitPromise = null;
      throw e;
    });
  return kitPromise;
}

const reason = (e: unknown): string => {
  const m = e instanceof Error ? e.message : String(e);
  if (/Failed to fetch|NetworkError|Load failed|timed out|TimeoutError|aborted/i.test(m)) return "A network request failed (the Par agent, Stellar RPC or Friendbot). Check that the agent is running and try again.";
  if (/NotAllowedError|cancel|abort/i.test(m)) return "The passkey prompt was dismissed. Nothing was created or changed.";
  return m.slice(0, 240);
};

/** Step 1: a passkey and a smart account that it owns. */
export async function createAccount(dep: Deployment, userName: string): Promise<Session> {
  const kit = await kitFor(dep);
  try {
    const r = await kit.createWallet("Par", userName, { autoSubmit: true });
    if (r.submitResult && !r.submitResult.success) throw new Error(r.submitResult.error.message);
    const s: Session = { contractId: r.contractId, credentialId: r.credentialId, rules: null };
    saveSession(s);
    return s;
  } catch (e) {
    throw new Error(reason(e));
  }
}

/** Reconnects a saved passkey account (prompts only if there is no stored session). */
export async function connect(dep: Deployment, s: Session): Promise<void> {
  const kit = await kitFor(dep);
  const r = await kit.connectWallet({ contractId: s.contractId, credentialId: s.credentialId });
  if (!r) throw new Error("Couldn't reconnect this passkey account.");
}

/** Step 2: test dollars from Par's testnet faucet. */
export async function getTestDollars(to: string): Promise<void> {
  const r = await fetch(`${AGENT_URL}/admin/faucet`, {
    method: "POST",
    signal: AbortSignal.timeout(60_000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to }),
  });
  if (!r.ok) throw new Error("The faucet didn't respond. Try again in a moment.");
}

async function friendbot(pub: string): Promise<void> {
  const r = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(pub)}`, { signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error("Friendbot didn't fund the setup key. Try again in a moment.");
}

/** The one passkey signature: a Default rule for a fresh setup key, ~5 minutes. */
async function admitSetupKey(dep: Deployment, s: Session, onStep: (m: string) => void): Promise<{ key: Keypair; rule: number }> {
  const kit = await kitFor(dep);
  await connect(dep, s);
  const key = Keypair.random();
  onStep("Funding a one-time setup key with testnet XLM…");
  await friendbot(key.publicKey());
  const { createDefaultContext, createEd25519Signer } = await import("smart-account-kit");
  const chain = new Chain({ rpcUrl: dep.rpcUrl, passphrase: dep.passphrase });
  const name = `par:setup:${key.publicKey().slice(1, 7).toLowerCase()}`;
  const latest = await chain.latestLedger();
  onStep("Confirm with your passkey (the only signature)…");
  const tx = await kit.rules.add(createDefaultContext(), name, [createEd25519Signer(dep.contracts.ED25519_VERIFIER, key.rawPublicKey())], new Map(), latest + 60);
  const res = await kit.signAndSubmitAdmin(tx);
  if (!res.success) throw new Error(reason(res.error));
  // The simulation that preceded the signature already holds the new rule and
  // its id. Confirm it on-chain; if that read misses, scan the recent ids.
  // (get_context_rules_count counts active rules, so it isn't the next id.)
  const isMine = async (id: number): Promise<boolean> =>
    (await chain.read<{ name?: string }>(s.contractId, "get_context_rule", [sv.u32(id)]).catch(() => null))?.name === name;
  const simulated = Number((tx.result as { id?: number } | undefined)?.id ?? -1);
  if (simulated >= 0 && (await isMine(simulated))) return { key, rule: simulated };
  const active = Number(await chain.read<number>(s.contractId, "get_context_rules_count", []));
  for (let id = active + 24; id >= 0; id--) if (await isMine(id)) return { key, rule: id };
  throw new Error("The setup rule was added but couldn't be found again.");
}

async function dropSetupKey(dep: Deployment, s: Session, key: Keypair, rule: number): Promise<void> {
  const chain = new Chain({ rpcUrl: dep.rpcUrl, passphrase: dep.passphrase });
  // Best effort: the rule expires within minutes either way.
  await invoke(chain, {
    source: key,
    contractId: s.contractId,
    fn: "remove_context_rule",
    args: [sv.u32(rule)],
    auth: { account: s.contractId, signer: new Ed25519Signer(key, dep.contracts.ED25519_VERIFIER), role: "owner", ruleFor: () => rule },
  });
}

/** Step 3: "Hire agent". One passkey signature; then the agent starts watching. */
export async function hire(dep: Deployment, s: Session, o: HireOptions, onStep: (m: string) => void): Promise<Session> {
  try {
    const { key, rule } = await admitSetupKey(dep, s, onStep);
    const chain = new Chain({ rpcUrl: dep.rpcUrl, passphrase: dep.passphrase });
    const rules = await hireAgent(chain, dep.contracts, s.contractId, key, key, dep.contracts.AGENT_PUBLIC_KEY, o, (m) => onStep(`Added ${m.split(" (")[0]}`), rule);
    onStep("Removing the setup key…");
    await dropSetupKey(dep, s, key, rule);
    onStep("Handing the account to the agent…");
    const r = await fetch(`${AGENT_URL}/account`, {
      method: "POST",
      signal: AbortSignal.timeout(60_000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ account: s.contractId, rules }),
    });
    if (!r.ok) throw new Error(`The agent couldn't verify its new permissions (${r.status}).`);
    const next = { ...s, rules };
    saveSession(next);
    return next;
  } catch (e) {
    throw new Error(reason(e));
  }
}

/** Revoke: one passkey signature removes every agent rule. */
export async function revoke(dep: Deployment, s: Session, onStep: (m: string) => void): Promise<Session> {
  if (!s.rules) return s;
  try {
    const { key, rule } = await admitSetupKey(dep, s, onStep);
    const chain = new Chain({ rpcUrl: dep.rpcUrl, passphrase: dep.passphrase });
    for (const id of Object.values(s.rules)) {
      const r = await invoke(chain, {
        source: key,
        contractId: s.contractId,
        fn: "remove_context_rule",
        args: [sv.u32(id)],
        auth: { account: s.contractId, signer: new Ed25519Signer(key, dep.contracts.ED25519_VERIFIER), role: "owner", ruleFor: () => rule },
      });
      // #3000: already gone, which is the goal.
      if (!r.ok && r.error?.code !== 3000) throw new Error(`Couldn't remove rule ${id}: ${r.error?.message ?? r.stage}`);
      onStep(`Removed rule ${id}`);
    }
    await dropSetupKey(dep, s, key, rule);
    const next = { ...s, rules: null };
    saveSession(next);
    return next;
  } catch (e) {
    throw new Error(reason(e));
  }
}

