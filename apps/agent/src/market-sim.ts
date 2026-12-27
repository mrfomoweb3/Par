/**
 * TESTNET MOCK MARKET. Keeps the mock oracles fresh and runs the chaos
 * scenarios (depeg, oracle outage, bank run, reset). Everything here moves
 * assets and oracles we deployed ourselves; none of it runs on mainnet.
 *
 * The agent does not read this module's targets: it only sees what lands on
 * chain, exactly as it would with real feeds.
 */
import {
  buyBack,
  market,
  mint,
  must,
  poolId,
  sv,
  tokenId,
  rebalancePool,
  setPrice,
  setUtilization,
  type Market,
} from "@par/chain";
import { ORACLES, TESTNET_ASSETS, dumpFor, median } from "@par/shared";
import { log } from "./log.js";
import { pace } from "./activity.js";

export type ScenarioName = "depeg" | "outage" | "bankrun" | "reset";

export interface ScenarioStatus {
  name: ScenarioName | null;
  asset: string | null;
  step: string;
  startedAt: number | null;
  running: boolean;
}

/** Oracle lag profile for a depeg: index 0 leads, the others follow. */
const LAG_STEPS = [0, 1, 2, 1] as const;
/** The 4th oracle (Reflector mock) disagrees slightly the whole way down. */
const DISAGREE = [0, 0, 0, 0.004] as const;

export class MarketSim {
  private readonly m: Market;
  private queue: Promise<unknown> = Promise.resolve();
  /** Per oracle, per asset: the price the feeder re-posts. */
  private targets: number[][];
  private frozen = new Set<number>();
  private feederTimer: NodeJS.Timeout | null = null;
  private abort = false;
  status: ScenarioStatus = { name: null, asset: null, step: "idle", startedAt: null, running: false };

  constructor(
    adminSecret: string,
    mmSecret: string,
    private readonly onEvent: (text: string) => void,
  ) {
    this.m = market(adminSecret, mmSecret);
    this.targets = ORACLES.map(() => TESTNET_ASSETS.map(() => 1));
  }

  /** Serializes admin transactions (one sequence number). */
  private run<T>(f: () => Promise<T>): Promise<T> {
    const next = this.queue.then(f, f);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private idx(symbol: string): number {
    const i = TESTNET_ASSETS.findIndex((a) => a.symbol === symbol);
    if (i < 0) throw new Error(`unknown asset ${symbol}`);
    return i;
  }

  private async post(oracle: number, symbol: string, price: number): Promise<void> {
    if (this.frozen.has(oracle)) return;
    await this.run(() => setPrice(this.m, oracle, symbol, price));
  }

  /**
   * Re-posts targets so answers stay inside the 900s freshness window. Answers
   * that are already on target and younger than `maxAgeSecs` are left alone
   * (each post is a real transaction).
   */
  async refresh(maxAgeSecs = 480): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    const { chain, d } = this.m;
    const jobs = TESTNET_ASSETS.flatMap((a) => ORACLES.map((o, i) => ({ a, o, i })));
    const current = await Promise.all(
      jobs.map(({ a, o }) =>
        chain
          .read<{ price: bigint; timestamp: bigint } | undefined>((d as Record<string, string>)[o.env] ?? "", "lastprice", [sv.sep40Stellar(tokenId(d, a.symbol))])
          .catch(() => undefined),
      ),
    );
    for (let j = 0; j < jobs.length; j++) {
      const job = jobs[j];
      if (!job) continue;
      const { a, i: o } = job;
      // A scenario takes the admin queue; the feeder yields mid-refresh.
      if (this.status.running && this.status.name !== "reset") return;
      const row = this.targets[o];
      const p = row?.[this.idx(a.symbol)] ?? 1;
      const cur = current[j];
      if (cur && Math.abs(Number(cur.price) / 1e7 - p) < 0.0005 && now - Number(cur.timestamp) < maxAgeSecs) continue;
      {
        try {
          await this.post(o, a.symbol, p);
        } catch (e) {
          log.warn({ err: String(e), oracle: o, asset: a.symbol }, "feeder post failed");
        }
      }
    }
  }

  /** Oracle answers expire after 900s: while idle, refresh just often enough that they never go stale. */
  startFeeder(everyMs: number, idleMs = everyMs): void {
    const tick = async (): Promise<void> => {
      if (!this.status.running) {
        await this.refresh();
        log.info("testnet mock feeder: oracle answers refreshed");
      }
      this.feederTimer = setTimeout(() => void tick(), pace(everyMs, idleMs));
    };
    void tick();
  }

  stop(): void {
    if (this.feederTimer) clearTimeout(this.feederTimer);
    this.abort = true;
  }

  private begin(name: ScenarioName, asset: string | null): void {
    if (this.status.running) throw new Error(`scenario ${this.status.name} is still running`);
    this.abort = false;
    this.status = { name, asset, step: "starting", startedAt: Date.now(), running: true };
  }

  private step(text: string): void {
    this.status.step = text;
    this.onEvent(text);
    log.info({ scenario: this.status.name }, text);
  }

  private end(text: string): void {
    this.status = { ...this.status, step: text, running: false };
    this.onEvent(text);
  }

  /**
   * Depeg: the asset slides from $1 to `to` in four steps. One oracle leads,
   * two follow a step behind, one disagrees slightly. Each step sells exactly
   * enough into the pool (sized with the pool's own StableSwap math) for its
   * marginal exit price to sit just under the oracle median. Every step is
   * real testnet transactions, so it runs as fast as they land.
   */
  depeg(symbol: string, to: number, overSecs: number): void {
    this.begin("depeg", symbol);
    const steps = 4;
    const path = Array.from({ length: steps + 1 }, (_, k) => 1 - ((1 - to) * k) / steps);
    const pause = (overSecs * 1000) / steps;
    const posted: number[] = ORACLES.map(() => 1);
    void (async () => {
      try {
        // One mint up front covers every sale.
        const need = await this.dumpSize(symbol, to - 0.002);
        if (need > 0n) {
          this.step(`chaos (testnet mock): market maker preparing ${(Number(need) / 1e7).toFixed(0)} ${symbol} to sell`);
          await this.run(() => mint(this.m, symbol, this.m.mm.publicKey(), Number(need) / 1e7 + 1));
        }
        for (let k = 1; k <= steps + 1 && !this.abort; k++) {
          const t0 = Date.now();
          const prices = ORACLES.map((_, o) => {
            const lagged = path[Math.min(steps, Math.max(0, k - (LAG_STEPS[o] ?? 0)))] ?? to;
            return Math.max(0.01, lagged - (DISAGREE[o] ?? 0));
          });
          // Leader first, so the early-warning signal appears before the pool moves.
          for (let o = 0; o < ORACLES.length; o++) {
            const p = prices[o] ?? 1;
            const row = this.targets[o];
            if (row) row[this.idx(symbol)] = p;
            if (Math.abs(p - (posted[o] ?? 1)) < 0.0005) continue;
            await this.post(o, symbol, p);
            posted[o] = p;
          }
          const med = median(prices) ?? 1;
          const dx = await this.dumpSize(symbol, med - 0.002);
          if (dx > 0n) await this.run(() => this.sell(symbol, dx));
          this.step(`chaos (testnet mock): ${symbol} oracles ${prices.map((p) => p.toFixed(3)).join(" / ")}; pool sold down to ~${(med - 0.002).toFixed(3)}`);
          const wait = pause - (Date.now() - t0);
          if (wait > 0) await sleep(wait);
        }
        this.end(`chaos (testnet mock): ${symbol} depeg finished at ~$${to.toFixed(2)}`);
      } catch (e) {
        this.end(`chaos failed: ${String(e instanceof Error ? e.message : e).slice(0, 160)}`);
      }
    })();
  }

  /** Units the market maker must sell for the pool's marginal exit price to reach `price`. */
  private async dumpSize(symbol: string, price: number): Promise<bigint> {
    const info = await this.m.chain.read<{ reserve_a: bigint; reserve_b: bigint; amp: number; fee_bps: number }>(poolId(this.m.d, symbol), "info", []);
    // Pools are tUSDC/X: reserve_b is the asset (the side being sold), reserve_a is tUSDC.
    return dumpFor(info.reserve_b, info.reserve_a, price, BigInt(info.amp), BigInt(info.fee_bps));
  }

  /** Market maker sells `units` of `symbol` (already minted) into its pool. */
  private async sell(symbol: string, units: bigint): Promise<void> {
    const mm = this.m.mm.publicKey();
    await must(
      this.m,
      poolId(this.m.d, symbol),
      "swap",
      [sv.addr(mm), sv.addr(tokenId(this.m.d, symbol)), sv.addr(tokenId(this.m.d, "tUSDC")), sv.i128(units), sv.i128(0n), sv.addr(mm)],
      this.m.mm,
    );
  }

  /** Oracle outage: one oracle stops updating (it goes stale after 900s). */
  outage(oracleIndex: number): void {
    this.begin("outage", null);
    this.frozen.add(oracleIndex);
    this.end(`chaos (testnet mock): ${ORACLES[oracleIndex]?.label ?? `oracle ${oracleIndex}`} frozen; its answers age out after 15 minutes`);
  }

  /** Bank run: the yield reserve's utilization jumps to 99%, so withdrawals start failing. */
  bankrun(symbol: string): void {
    this.begin("bankrun", symbol);
    void this.run(() => setUtilization(this.m, symbol, 9_900))
      .then(() => this.end(`chaos (testnet mock): ${symbol} yield reserve utilization pushed to 99%`))
      .catch((e: unknown) => this.end(`chaos failed: ${String(e).slice(0, 160)}`));
  }

  /** Reset: oracles back to $1, pools rebalanced, utilization back to the seeded 0%, outages cleared. */
  reset(): void {
    this.abort = true;
    this.status = { ...this.status, running: false };
    this.begin("reset", null);
    this.frozen.clear();
    this.targets = ORACLES.map(() => TESTNET_ASSETS.map(() => 1));
    void (async () => {
      try {
        for (const a of TESTNET_ASSETS) {
          if (a.symbol === "tUSDC") continue;
          this.step(`reset: rebalancing ${a.symbol} pool`);
          await this.run(() => rebalancePool(this.m, a.symbol));
          await this.run(() => setUtilization(this.m, a.symbol, 0));
        }
        await this.run(() => setUtilization(this.m, "tUSDC", 0));
        this.step("reset: oracles back to $1.00");
        await this.refresh();
        this.end("reset (testnet mock): market back to normal");
      } catch (e) {
        this.end(`reset failed: ${String(e instanceof Error ? e.message : e).slice(0, 160)}`);
      }
    })();
  }

  /** Testnet faucet: mints test dollars to an address (needs trustlines for G-accounts). */
  async faucet(to: string, amounts: Record<string, number>): Promise<void> {
    for (const [symbol, amount] of Object.entries(amounts)) await this.run(() => mint(this.m, symbol, to, amount));
  }

  /** Buys an asset back toward balance (used by reset); exposed for tests. */
  async buy(symbol: string, usdc: number): Promise<void> {
    await this.run(() => buyBack(this.m, symbol, usdc));
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
