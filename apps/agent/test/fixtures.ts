import { score, type AssetState, type WorldState } from "@par/shared";

export function asset(symbol: string, o: { wallet?: number; inYield?: number; price?: number; exit?: number; util?: number; available?: number; share?: number } = {}): AssetState {
  const price = o.price ?? 1;
  const now = 1_000_000;
  const risk = score({
    now,
    oracles: [0, 1, 2, 3].map((i) => ({ source: `o${i}`, price, timestamp: now - 10 })),
    resolution: 300,
    maxAge: 900,
    poolShare: o.share ?? 0.5,
    exitPrice: o.exit ?? price,
    pegDevBps60sAgo: null,
    yieldUtilization: o.util ?? 0,
  });
  return {
    symbol,
    mirrors: symbol,
    wallet: o.wallet ?? 0,
    inYield: o.inYield ?? 0,
    price,
    oracles: [],
    pool: null,
    yieldApr: 0.05,
    yieldUtilization: o.util ?? 0,
    yieldAvailable: o.available ?? 1e9,
    risk,
    testnetMock: true,
  };
}

export function world(assets: AssetState[], ts = 1_000_000): WorldState {
  return {
    tick: 1,
    ts,
    mode: "live",
    network: "testnet",
    account: "C",
    totalUsd: 0,
    assets,
    worst: null,
    agent: { paused: false, revoked: false, ruleExpiresLedger: null },
    policy: { safeAsset: "tBILL", maxSlippageBps: 50, maxDailyUsd: 100_000, spent24hUsd: 0, minOracleQuorum: 3, validUntilLedger: null },
    liveReflector: [],
  };
}
