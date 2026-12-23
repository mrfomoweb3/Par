import {
  Account,
  Address,
  Keypair,
  Operation,
  TransactionBuilder,
  rpc,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";
import {
  computeEntryAuthDigest,
  signAuthEntryWithSigners,
  signerToScVal,
  type AuthDigestSigner,
} from "smart-account-kit";
import { decodeContractError, type DecodedError, type ErrorSource } from "@par/shared";
import { preorder } from "./scval.js";
import { CANONICAL } from "./canonical.js";

/** Retries transient RPC failures (rate limits, dropped connections) with backoff. */
export async function withRetry<T>(f: () => Promise<T>, attempts = 4, baseMs = 600): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await f();
    } catch (e) {
      last = e;
      if (e instanceof ReadError) throw e;
      await new Promise((r) => setTimeout(r, baseMs * 2 ** i));
    }
  }
  throw last;
}

export interface ChainOpts {
  rpcUrl?: string;
  passphrase?: string;
}

export class Chain {
  readonly server: rpc.Server;
  readonly passphrase: string;

  constructor(opts: ChainOpts = {}) {
    // A request on a dropped connection otherwise waits forever; withRetry retries a timeout.
    this.server = new rpc.Server(opts.rpcUrl ?? CANONICAL.testnet.rpcUrl, { allowHttp: false, timeout: 30_000 });
    this.passphrase = opts.passphrase ?? CANONICAL.testnet.passphrase;
  }

  async latestLedger(): Promise<number> {
    return (await withRetry(() => this.server.getLatestLedger())).sequence;
  }

  /** Read-only call: simulates and returns the decoded return value. */
  async read<T = unknown>(contractId: string, fn: string, args: xdr.ScVal[], source?: string): Promise<T> {
    const src = new Account(source ?? Keypair.random().publicKey(), "0");
    const tx = new TransactionBuilder(src, { fee: "100", networkPassphrase: this.passphrase })
      .addOperation(Operation.invokeContractFunction({ contract: contractId, function: fn, args }))
      .setTimeout(30)
      .build();
    const sim = await withRetry(() => this.server.simulateTransaction(tx));
    if (rpc.Api.isSimulationError(sim)) {
      throw new ReadError(fn, sim.error);
    }
    const ret = sim.result?.retval;
    return (ret ? scToNative(ret) : undefined) as T;
  }
}

export class ReadError extends Error {
  constructor(
    readonly fn: string,
    readonly detail: string,
  ) {
    super(`${fn}: ${detail.split("\n")[0] ?? detail}`);
  }
}

// ------------------------------------------------------------------ decoding

/** scValToNative with bigint-safe handling. */
export { scValToNative as scToNative } from "@stellar/stellar-sdk";
import { scValToNative as scToNative } from "@stellar/stellar-sdk";

// ------------------------------------------------------------------ smart-account auth

export interface SmartAuth {
  /** The smart account (C...) whose auth entries we sign. */
  account: string;
  signer: AuthDigestSigner;
  /**
   * Picks the context rule id for each auth context (contract, fn). Return
   * `undefined` when no rule covers it: signing is then refused locally.
   */
  ruleFor: (contract: string, fn: string) => number | undefined;
  /**
   * `agent`: generic path (refuses wallet mutations, as Smart Account Kit does).
   * `owner`: may sign wallet mutations such as add_context_rule.
   */
  role: "agent" | "owner";
}

export interface InvokeRequest {
  source: Keypair;
  contractId: string;
  fn: string;
  args: xdr.ScVal[];
  auth?: SmartAuth;
  /**
   * Submit even if the enforced simulation fails (attack demo). The footprint
   * is then taken from `footprintDonor` merged with the recording simulation.
   */
  forceSubmit?: boolean;
  /** Which kind of contract is called, to name its per-contract error codes. */
  calledContract?: ErrorSource;
  footprintDonor?: xdr.SorobanTransactionData;
  /** Ledgers the signature stays valid. */
  validForLedgers?: number;
  /** Stop after the enforced simulation (runs __check_auth + policies); nothing is submitted. */
  dryRun?: boolean;
}

export type InvokeResult =
  | {
      ok: true;
      hash: string;
      returnValue: unknown;
      ledger: number;
      transactionData: xdr.SorobanTransactionData;
      /** True for a dry run: `hash` is empty and nothing reached the ledger. */
      simulated?: boolean;
    }
  | {
      ok: false;
      stage: "record" | "enforce" | "submit" | "chain";
      hash: string | null;
      error: DecodedError | null;
      detail: string;
      /** Footprint from a successful enforced simulation, when any. */
      transactionData?: xdr.SorobanTransactionData;
    };

const ACCOUNT_DIGEST_SCHEME = "preimage-v1" as const;

function credentialAddress(entry: xdr.SorobanAuthorizationEntry): string | null {
  const c = entry.credentials;
  if (c.type === "sorobanCredentialsAddress") return Address.fromScAddress(c.address.address).toString();
  if (c.type === "sorobanCredentialsAddressV2") return Address.fromScAddress(c.addressV2.address).toString();
  if (c.type === "sorobanCredentialsAddressWithDelegates")
    return Address.fromScAddress(c.addressWithDelegates.addressCredentials.address).toString();
  return null;
}

/** Signs a wallet-mutation entry (owner path) by writing the AuthPayload directly. */
function signOwnerEntry(
  passphrase: string,
  entry: xdr.SorobanAuthorizationEntry,
  signer: AuthDigestSigner,
  ruleIds: number[],
  expiration: number,
): xdr.SorobanAuthorizationEntry {
  const { authDigest } = computeEntryAuthDigest(passphrase, entry, expiration, ruleIds, ACCOUNT_DIGEST_SCHEME);
  const sig = signer.signAuthDigest(authDigest);
  if (sig instanceof Promise) throw new Error("owner signer must be synchronous");
  const payload = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("context_rule_ids"),
      val: xdr.ScVal.scvVec(ruleIds.map((id) => xdr.ScVal.scvU32(id))),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("signers"),
      val: xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: signerToScVal(signer.signer), val: xdr.ScVal.scvBytes(sig) })]),
    }),
  ]);
  const c = entry.credentials;
  const cur =
    c.type === "sorobanCredentialsAddressV2"
      ? c.addressV2
      : c.type === "sorobanCredentialsAddress"
        ? c.address
        : c.type === "sorobanCredentialsAddressWithDelegates"
          ? c.addressWithDelegates.addressCredentials
          : null;
  if (!cur) throw new Error("not an address credential");
  const next = new xdr.SorobanAddressCredentials({
    address: cur.address,
    nonce: cur.nonce,
    signatureExpirationLedger: expiration,
    signature: payload,
  });
  const creds =
    c.type === "sorobanCredentialsAddressV2"
      ? xdr.SorobanCredentials.sorobanCredentialsAddressV2(next)
      : c.type === "sorobanCredentialsAddress"
        ? xdr.SorobanCredentials.sorobanCredentialsAddress(next)
        : xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
            new xdr.SorobanAddressCredentialsWithDelegates({
              addressCredentials: next,
              delegates: c.type === "sorobanCredentialsAddressWithDelegates" ? c.addressWithDelegates.delegates : [],
            }),
          );
  return new xdr.SorobanAuthorizationEntry({ credentials: creds, rootInvocation: entry.rootInvocation });
}

export async function signEntries(
  chain: Chain,
  entries: xdr.SorobanAuthorizationEntry[],
  auth: SmartAuth,
  expiration: number,
): Promise<xdr.SorobanAuthorizationEntry[]> {
  const out: xdr.SorobanAuthorizationEntry[] = [];
  for (const e of entries) {
    if (credentialAddress(e) !== auth.account) {
      out.push(e);
      continue;
    }
    const contexts = preorder(e.rootInvocation);
    const ruleIds = contexts.map((c) => {
      const id = c.contract && c.fn ? auth.ruleFor(c.contract, c.fn) : undefined;
      if (id === undefined) throw new Error(`no context rule covers ${c.contract ?? "?"}.${c.fn ?? "?"}`);
      return id;
    });
    if (auth.role === "owner") {
      out.push(signOwnerEntry(chain.passphrase, e, auth.signer, ruleIds, expiration));
    } else {
      out.push(
        await signAuthEntryWithSigners(e, [auth.signer], {
          networkPassphrase: chain.passphrase,
          authDigestScheme: ACCOUNT_DIGEST_SCHEME,
          contextRuleIds: ruleIds,
          expiration,
        }),
      );
    }
  }
  return out;
}

/** Union of two footprints; resources take the max of each. */
export function mergeFootprints(
  a: xdr.SorobanTransactionData,
  b: xdr.SorobanTransactionData,
): xdr.SorobanTransactionData {
  const key = (k: xdr.LedgerKey): string => k.toXdr("base64");
  const ra = a.resources;
  const rb = b.resources;
  const rw = new Map<string, xdr.LedgerKey>();
  for (const k of [...ra.footprint.readWrite, ...rb.footprint.readWrite]) rw.set(key(k), k);
  const ro = new Map<string, xdr.LedgerKey>();
  for (const k of [...ra.footprint.readOnly, ...rb.footprint.readOnly]) if (!rw.has(key(k))) ro.set(key(k), k);
  const resources = new xdr.SorobanResources({
    footprint: new xdr.LedgerFootprint({ readOnly: [...ro.values()], readWrite: [...rw.values()] }),
    instructions: Math.max(ra.instructions, rb.instructions) * 2,
    diskReadBytes: ra.diskReadBytes + rb.diskReadBytes,
    writeBytes: ra.writeBytes + rb.writeBytes,
  });
  return new xdr.SorobanTransactionData({
    ext: a.ext,
    resources,
    resourceFee: a.resourceFee * 2n + b.resourceFee,
  });
}

function build(
  chain: Chain,
  source: Account,
  req: InvokeRequest,
  auth: xdr.SorobanAuthorizationEntry[],
): Transaction {
  return new TransactionBuilder(source, { fee: "1000000", networkPassphrase: chain.passphrase })
    .addOperation(
      Operation.invokeContractFunction({ contract: req.contractId, function: req.fn, args: req.args, auth }),
    )
    .setTimeout(60)
    .build();
}

function errText(sim: rpc.Api.SimulateTransactionErrorResponse): string {
  const events = (sim.events ?? []).map((e) => {
    try {
      return JSON.stringify(e.toJson());
    } catch {
      return "";
    }
  });
  return [sim.error, ...events].join("\n");
}

/**
 * Builds, simulates (record), signs smart-account auth, re-simulates
 * (enforce: runs `__check_auth` and every policy), then submits and waits.
 */
export async function invoke(chain: Chain, req: InvokeRequest): Promise<InvokeResult> {
  const account = await withRetry(() => chain.server.getAccount(req.source.publicKey()));
  const seq = account.sequenceNumber();
  const draft = build(chain, new Account(req.source.publicKey(), seq), req, []);
  const recorded = await withRetry(() => chain.server.simulateTransaction(draft, undefined, "record"));
  if (rpc.Api.isSimulationError(recorded)) {
    const detail = errText(recorded);
    return { ok: false, stage: "record", hash: null, error: decodeContractError(detail, req.calledContract), detail };
  }
  let entries = recorded.result?.auth ?? [];
  if (req.auth) {
    const latest = await chain.latestLedger();
    entries = await signEntries(chain, entries, req.auth, latest + (req.validForLedgers ?? 60));
  }

  const signedDraft = build(chain, new Account(req.source.publicKey(), seq), req, entries);
  const enforced = await withRetry(() => chain.server.simulateTransaction(signedDraft, undefined, "enforce"));
  let tx: Transaction;
  let enforcedDetail = "enforced simulation: passed";
  if (rpc.Api.isSimulationError(enforced)) {
    const detail = errText(enforced);
    const error = decodeContractError(detail, req.calledContract);
    if (!req.forceSubmit) {
      return { ok: false, stage: "enforce", hash: null, error, detail };
    }
    enforcedDetail = `enforced simulation: ${detail}`;
    // Attack demo: submit anyway so the chain itself rejects it.
    const recordedData = recorded.transactionData.build();
    const data = req.footprintDonor ? mergeFootprints(recordedData, req.footprintDonor) : recordedData;
    tx = TransactionBuilder.cloneFrom(signedDraft, {
      fee: (data.resourceFee + 1_000_000n).toString(),
      sorobanData: data,
      networkPassphrase: chain.passphrase,
    }).build();
  } else {
    if (req.dryRun) {
      const ret = enforced.result?.retval;
      return {
        ok: true,
        hash: "",
        returnValue: ret ? scToNative(ret) : undefined,
        ledger: enforced.latestLedger,
        transactionData: enforced.transactionData.build(),
        simulated: true,
      };
    }
    tx = rpc.assembleTransaction(signedDraft, enforced).build();
  }
  tx.sign(req.source);
  const sent = await chain.server.sendTransaction(tx);
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
    const detail = sent.errorResult ? JSON.stringify(sent.errorResult.toJson()) : sent.status;
    return { ok: false, stage: "submit", hash: sent.hash, error: decodeContractError(detail, req.calledContract), detail };
  }
  const done = await chain.server.pollTransaction(sent.hash, { attempts: 30, sleepStrategy: () => 1_000 });
  if (done.status === rpc.Api.GetTransactionStatus.SUCCESS) {
    return {
      ok: true,
      hash: sent.hash,
      returnValue: done.returnValue ? scToNative(done.returnValue) : undefined,
      ledger: done.ledger,
      transactionData: rpc.Api.isSimulationError(enforced) ? recorded.transactionData.build() : enforced.transactionData.build(),
    };
  }
  // The ledger's own result first; the enforced simulation (same host, same
  // checks) explains it when the result carries no diagnostic events.
  const detail = `${await failureDetail(chain, sent.hash, done)}\n${enforcedDetail}`;
  return { ok: false, stage: "chain", hash: sent.hash, error: decodeContractError(detail, req.calledContract), detail };
}

async function failureDetail(chain: Chain, hash: string, done: rpc.Api.GetTransactionResponse): Promise<string> {
  const parts: string[] = [`status=${done.status}`];
  if (done.status === rpc.Api.GetTransactionStatus.FAILED) {
    for (const d of done.diagnosticEventsXdr ?? []) {
      try {
        parts.push(JSON.stringify(d.toJson()));
      } catch {
        parts.push(d.toXDR("base64"));
      }
    }
    try {
      parts.push(JSON.stringify(done.resultXdr.toJson()));
    } catch {
      parts.push(`result=${done.resultXdr.toXDR("base64")}`);
    }
  }
  void chain;
  void hash;
  return parts.join("\n");
}
