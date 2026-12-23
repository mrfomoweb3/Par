/**
 * Mainnet shadow mode. Read-only: no key, no transactions. Reads the live
 * Reflector oracle on Stellar mainnet, finds the dollar stablecoins it
 * prices (symbols are read from each token contract, not hardcoded), scores
 * them with the same math, and records what Par *would have done*.
 */
import { randomUUID } from "node:crypto";
import { CANONICAL, Chain, sv } from "@par/chain";
import { score, type ShadowEvent } from "@par/shared";
import { log } from "./log.js";

/** Reflector "Stellar assets" oracle on mainnet (verified on-chain: SEP-40, 14 decimals, 300s). */
export const REFLECTOR_MAINNET_DEFAULT = "CALI2BYU2JE6WVRUFYTS6MSBNEHGJ35P4AVCZYF3B6QOE3QKOB2PLE6M";

/** Dollar stablecoin symbols we watch when the oracle lists them. */
const DOLLAR_SYMBOLS = new Set(["USDC", "PYUSD", "USDT", "USDT0", "USDE", "USDY", "USDX", "USDGLO", "FDUSD", "DAI"]);

type Asset = ["Stellar", string] | ["Other", string];
type PriceData = { price: bigint; timestamp: bigint } | undefined;

export interface ShadowReading {
  asset: string;
  contract: string;
  price: number;
  timestamp: number;
}

export class Shadow {
  private readonly chain: Chain;
  private symbols = new Map<string, string>();
  private decimals = 14;
  private base: string | null = null;
  readings: ShadowReading[] = [];
  lastError: string | null = null;

  constructor(
    rpcUrl: string,
    private readonly oracle: string,
    private readonly onEvent: (e: ShadowEvent) => void,
  ) {
    this.chain = new Chain({ rpcUrl, passphrase: CANONICAL.mainnet.passphrase });
  }

  private async symbolOf(contract: string): Promise<string | null> {
    const cached = this.symbols.get(contract);
    if (cached !== undefined) return cached;
    try {
      const s = await this.chain.read<string>(contract, "symbol", []);
      const sym = String(s).split(":")[0]?.toUpperCase() ?? "";
      this.symbols.set(contract, sym);
      return sym;
    } catch {
      this.symbols.set(contract, "");
      return null;
    }
  }

  async tick(): Promise<void> {
    try {
      if (this.base === null) {
        this.decimals = await this.chain.read<number>(this.oracle, "decimals", []);
        const b = await this.chain.read<Asset>(this.oracle, "base", []);
        this.base = b[1];
      }
      const baseSymbol = (await this.symbolOf(this.base)) ?? "base";
      const assets = await this.chain.read<Asset[]>(this.oracle, "assets", []);
      const now = Math.floor(Date.now() / 1000);
      const out: ShadowReading[] = [];
      for (const a of assets) {
        if (a[0] !== "Stellar") continue;
        const sym = await this.symbolOf(a[1]);
        if (!sym || !DOLLAR_SYMBOLS.has(sym) || sym === baseSymbol) continue;
        const p = await this.chain.read<PriceData>(this.oracle, "lastprice", [sv.sep40Stellar(a[1])]);
        if (!p) continue;
        const price = Number(p.price) / 10 ** this.decimals;
        const reading = { asset: sym, contract: a[1], price, timestamp: Number(p.timestamp) };
        out.push(reading);
        // One live oracle, no pool or yield signals: peg deviation and staleness only.
        const r = score({
          now,
          oracles: [{ source: "Reflector (mainnet)", price, timestamp: reading.timestamp }],
          resolution: 300,
          maxAge: 900,
          poolShare: null,
          exitPrice: null,
          pegDevBps60sAgo: null,
          yieldUtilization: null,
        });
        const wouldDo =
          r.band === "RED"
            ? `exit ${sym} now via the reflex (no model call), into the safe asset`
            : r.band === "AMBER"
              ? `ask the model whether to cut ${sym} exposure early`
              : "hold";
        this.onEvent({ id: randomUUID(), ts: Date.now(), asset: sym, score: r.score, band: r.band, wouldDo, reasons: r.reasons.length > 0 ? r.reasons : [`${sym} ${price.toFixed(4)} vs ${baseSymbol}`] });
      }
      this.readings = out;
      this.lastError = null;
    } catch (e) {
      this.lastError = String(e instanceof Error ? e.message : e).slice(0, 200);
      log.warn({ err: this.lastError }, "shadow tick failed");
    }
  }
}
