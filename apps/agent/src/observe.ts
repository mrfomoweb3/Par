/**
 * observe: reads the world from chain. Every number here comes from a
 * contract read on testnet; nothing is invented. Assets we issued are
 * flagged `testnetMock` and labelled as such in the UI.
 */
import { Chain, ReadError, sv, type Deployed } from "@par/chain";
import {
  ORACLES,
  QUOTE_ASSET,
  SAFE_ASSET,
  TESTNET_ASSETS,
  fromUnits,
  poolFor,
  type OracleAnswer,
  type PolicySummary,
} from "@par/shared";

/** Standard exit size used for the exit-price signal. */
export const EXIT_PROBE_USD = 10_000;

export interface RawAsset {
  symbol: string;
  token: string;
  wallet: number;
  inYield: number;
  oracles: OracleAnswer[];
  pool: {
    id: string;
    contract: string;
    reserveQuote: number;
    reserveAsset: number;
    share: number;
    exitPrice: number;
  } | null;
  yieldApr: number | null;
  yieldUtilization: number | null;
  yieldAvailable: number | null;
}

export interface RawWorld {
  ts: number;
  ledger: number;
  assets: RawAsset[];
  policy: PolicySummary | null;
  rules: Record<string, number>;
  revoked: boolean;
  ruleExpiresLedger: number | null;
  errors: string[];
}

const idOf = (d: Deployed, env: string): string => (d as Record<string, string>)[env] ?? "";

type PriceData = { price: bigint; timestamp: bigint } | undefined;
type ReserveInfo = { apr_bps: number; utilization_bps: number; available: bigint };
type GuardParams = {
  max_slippage_bps: number;
  max_daily_notional: bigint;
  min_oracle_quorum: number;
  safe_asset: string;
};
type ContextRule = { id: number; valid_until?: number | null };

/** Runs async jobs with bounded concurrency (testnet RPC rate limits). */
async function pool<T>(jobs: (() => Promise<T>)[], width = 6): Promise<T[]> {
  const out: T[] = new Array<T>(jobs.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < jobs.length) {
      const i = next++;
      const job = jobs[i];
      if (job) out[i] = await job();
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, jobs.length) }, worker));
  return out;
}

export class Observer {
  private lastRevoked = false;

  constructor(
    private readonly chain: Chain,
    private readonly d: Deployed,
    private readonly account: string,
    /** Shared, mutable: revoke/re-hire update it in place. */
    private readonly rules: Record<string, number>,
  ) {}

  private async safe<T>(errors: string[], what: string, f: () => Promise<T>): Promise<T | null> {
    try {
      return await f();
    } catch (e) {
      errors.push(`${what}: ${e instanceof ReadError ? e.message : String(e)}`.slice(0, 240));
      return null;
    }
  }

  async observe(): Promise<RawWorld> {
    const errors: string[] = [];
    const d = this.d;
    const usdc = idOf(d, "TOKEN_TUSDC");
    const ledger = await this.chain.latestLedger();
    const rules = this.rules;

    const assets = await pool(
      TESTNET_ASSETS.map((meta) => async (): Promise<RawAsset> => {
        const token = idOf(d, meta.env);
        const assetArg = sv.sep40Stellar(token);
        const p = poolFor(meta.symbol);
        const contract = p ? idOf(d, p.env) : null;
        // tUSDC exits through the tBILL pool; everything else exits to tUSDC.
        const isQuote = meta.symbol === QUOTE_ASSET;
        const outToken = isQuote ? idOf(d, "TOKEN_TBILL") : usdc;
        // Every read for this asset in parallel: testnet RPC latency, not throughput, is the limit.
        const [oracleAnswers, wallet, inYield, reserve, reserves, dy] = await Promise.all([
          Promise.all(
            ORACLES.map(async (o) => {
              const r = await this.safe(errors, `${o.label} ${meta.symbol}`, () =>
                this.chain.read<PriceData>(idOf(d, o.env), "lastprice", [assetArg]),
              );
              const ans: OracleAnswer | null = r ? { source: o.label, price: fromUnits(r.price), timestamp: Number(r.timestamp) } : null;
              return ans;
            }),
          ),
          this.safe(errors, `balance ${meta.symbol}`, () => this.chain.read<bigint>(token, "balance", [sv.addr(this.account)])),
          this.safe(errors, `vault balance ${meta.symbol}`, () =>
            this.chain.read<bigint>(d.YIELD_VAULT, "balance", [sv.addr(this.account), sv.addr(token)]),
          ),
          this.safe(errors, `vault reserve ${meta.symbol}`, () => this.chain.read<ReserveInfo>(d.YIELD_VAULT, "reserve", [sv.addr(token)])),
          contract ? this.safe(errors, `reserves ${p?.id}`, () => this.chain.read<[bigint, bigint]>(contract, "reserves", [])) : Promise.resolve(null),
          contract
            ? this.safe(errors, `get_dy ${p?.id}`, () =>
                this.chain.read<bigint>(contract, "get_dy", [sv.addr(token), sv.addr(outToken), sv.i128(BigInt(EXIT_PROBE_USD) * 10_000_000n)]),
              )
            : Promise.resolve(null),
        ]);

        let poolState: RawAsset["pool"] = null;
        if (p && contract && reserves) {
          const [rq, ra] = reserves.map(fromUnits) as [number, number];
          const mine = isQuote ? rq : ra;
          const total = rq + ra;
          poolState = {
            id: p.id,
            contract,
            reserveQuote: rq,
            reserveAsset: ra,
            share: total > 0 ? mine / total : 0.5,
            exitPrice: dy === null ? 0 : fromUnits(dy) / EXIT_PROBE_USD,
          };
        }

        return {
          symbol: meta.symbol,
          token,
          wallet: wallet === null ? 0 : fromUnits(wallet),
          inYield: inYield === null ? 0 : fromUnits(inYield),
          oracles: oracleAnswers.filter((x): x is OracleAnswer => x !== null),
          pool: poolState,
          yieldApr: reserve ? reserve.apr_bps / 10_000 : null,
          yieldUtilization: reserve ? reserve.utilization_bps / 10_000 : null,
          yieldAvailable: reserve ? fromUnits(reserve.available) : null,
        };
      }),
      5,
    );

    // Policy + rule status. The tPYUSD pool rule stands for the whole hire.
    const probeContract = idOf(d, "POOL_TUSDC_TPYUSD");
    const probeRule = rules[probeContract];
    let revoked = Object.keys(rules).length === 0;
    let ruleExpiresLedger: number | null = null;
    let policy: PolicySummary | null = null;
    if (probeRule !== undefined) {
      const [rule, cfg, spent] = await Promise.all([
        this.chain
          .read<ContextRule>(this.account, "get_context_rule", [sv.u32(probeRule)])
          .then((r): ContextRule | "missing" | "unknown" => r)
          .catch((e: unknown) => {
            // Only "rule not found" means revoked; anything else is a read failure.
            if (e instanceof ReadError && /#3000\b|"contract":3000\b/.test(e.detail)) return "missing" as const;
            errors.push(`get_context_rule: ${String(e).slice(0, 160)}`);
            return "unknown" as const;
          }),
        this.safe(errors, "guard config", () =>
          this.chain.read<GuardParams | undefined>(d.GUARD_POLICY, "config", [sv.addr(this.account), sv.u32(probeRule)]),
        ),
        this.safe(errors, "spent_24h", () => this.chain.read<bigint>(d.GUARD_POLICY, "spent_24h", [sv.addr(this.account)])),
      ]);
      if (rule === "missing") revoked = true;
      else if (rule === "unknown") revoked = this.lastRevoked;
      else {
        ruleExpiresLedger = rule.valid_until ?? null;
        if (ruleExpiresLedger !== null && ruleExpiresLedger < ledger) revoked = true;
      }
      if (cfg) {
        const safeMeta = TESTNET_ASSETS.find((a) => idOf(d, a.env) === cfg.safe_asset);
        policy = {
          safeAsset: safeMeta?.symbol ?? SAFE_ASSET,
          maxSlippageBps: cfg.max_slippage_bps,
          maxDailyUsd: fromUnits(cfg.max_daily_notional),
          spent24hUsd: spent === null ? 0 : fromUnits(spent),
          minOracleQuorum: cfg.min_oracle_quorum,
          validUntilLedger: ruleExpiresLedger,
        };
      }
    }

    this.lastRevoked = revoked;
    return { ts: Math.floor(Date.now() / 1000), ledger, assets, policy, rules: { ...rules }, revoked, ruleExpiresLedger, errors };
  }
}
