/**
 * Testnet market controls (admin key). Used by seed, chaos and the agent's
 * admin API. Everything here moves **testnet mocks** only.
 */
import { Keypair, xdr } from "@stellar/stellar-sdk";
import { Chain, invoke, type InvokeResult } from "./invoke.js";
import { loadDeployed, type Deployed } from "./config.js";
import { sv } from "./scval.js";
import { ORACLES, POOLS, TESTNET_ASSETS } from "@par/shared";

export interface Market {
  chain: Chain;
  d: Deployed;
  admin: Keypair;
  /** Market maker: holds test assets (trustlines), provides liquidity, dumps in chaos. */
  mm: Keypair;
}

export function market(adminSecret = process.env.ADMIN_SECRET_KEY, mmSecret = process.env.MM_SECRET_KEY): Market {
  if (!adminSecret || !mmSecret) throw new Error("ADMIN_SECRET_KEY / MM_SECRET_KEY missing (run deploy first; it writes .env)");
  return { chain: new Chain(), d: loadDeployed(), admin: Keypair.fromSecret(adminSecret), mm: Keypair.fromSecret(mmSecret) };
}

export const tokenId = (d: Deployed, symbol: string): string => {
  const a = TESTNET_ASSETS.find((x) => x.symbol === symbol);
  if (!a) throw new Error(`unknown asset ${symbol}`);
  return (d as Record<string, string>)[a.env] ?? "";
};

export const oracleIds = (d: Deployed): string[] => ORACLES.map((o) => (d as Record<string, string>)[o.env] ?? "");

export const poolId = (d: Deployed, symbol: string): string => {
  const p = POOLS.find((x) => x.b === symbol);
  if (!p) throw new Error(`no pool for ${symbol}`);
  return (d as Record<string, string>)[p.env] ?? "";
};

async function call(m: Market, contractId: string, fn: string, args: xdr.ScVal[], source: Keypair): Promise<InvokeResult> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await invoke(m.chain, { source, contractId, fn, args });
    if (r.ok || r.stage === "enforce" || r.stage === "record") return r;
    await new Promise((res) => setTimeout(res, 1500));
  }
  return invoke(m.chain, { source, contractId, fn, args });
}

export async function must(
  m: Market,
  contractId: string,
  fn: string,
  args: xdr.ScVal[],
  source: Keypair = m.admin,
): Promise<InvokeResult & { ok: true }> {
  const r = await call(m, contractId, fn, args, source);
  if (!r.ok) throw new Error(`${fn} on ${contractId.slice(0, 6)} failed at ${r.stage}: ${r.detail.split("\n")[0]}`);
  return r;
}

/** Sets `price` (USD) for `symbol` on one oracle (index into ORACLES). */
export async function setPrice(m: Market, oracleIndex: number, symbol: string, price: number): Promise<string> {
  const o = oracleIds(m.d)[oracleIndex];
  if (!o) throw new Error(`no oracle ${oracleIndex}`);
  const r = await must(m, o, "set_price", [sv.sep40Stellar(tokenId(m.d, symbol)), sv.i128(BigInt(Math.round(price * 1e7)))]);
  return r.hash;
}

export async function setPriceAll(m: Market, symbol: string, price: number): Promise<void> {
  for (let i = 0; i < ORACLES.length; i++) await setPrice(m, i, symbol, price);
}

export async function mint(m: Market, symbol: string, to: string, amount: number): Promise<void> {
  await must(m, tokenId(m.d, symbol), "mint", [sv.addr(to), sv.i128(BigInt(Math.round(amount * 1e7)))]);
}

export async function poolReserves(m: Market, symbol: string): Promise<[number, number]> {
  const r = await m.chain.read<[bigint, bigint]>(poolId(m.d, symbol), "reserves", []);
  return [Number(r[0]) / 1e7, Number(r[1]) / 1e7];
}

/** Admin swaps `amount` of `symbol` into its pool (a market dump). */
export async function dump(m: Market, symbol: string, amount: number): Promise<string> {
  const pool = poolId(m.d, symbol);
  const usdc = tokenId(m.d, "tUSDC");
  const tin = tokenId(m.d, symbol);
  const units = BigInt(Math.round(amount * 1e7));
  const mm = m.mm.publicKey();
  await mint(m, symbol, mm, amount);
  const r = await must(m, pool, "swap", [sv.addr(mm), sv.addr(tin), sv.addr(usdc), sv.i128(units), sv.i128(0n), sv.addr(mm)], m.mm);
  return r.hash;
}

/** Admin buys `symbol` back from its pool with tUSDC (rebalances after a depeg). */
export async function buyBack(m: Market, symbol: string, usdcAmount: number): Promise<string> {
  const pool = poolId(m.d, symbol);
  const usdc = tokenId(m.d, "tUSDC");
  const tout = tokenId(m.d, symbol);
  const units = BigInt(Math.round(usdcAmount * 1e7));
  const mm = m.mm.publicKey();
  await mint(m, "tUSDC", mm, usdcAmount);
  const r = await must(m, pool, "swap", [sv.addr(mm), sv.addr(usdc), sv.addr(tout), sv.i128(units), sv.i128(0n), sv.addr(mm)], m.mm);
  return r.hash;
}

export async function setUtilization(m: Market, symbol: string, bps: number): Promise<string> {
  const r = await must(m, m.d.YIELD_VAULT, "set_utilization", [sv.addr(tokenId(m.d, symbol)), sv.u32(bps)]);
  return r.hash;
}

/** Brings a pool back to 50/50 by trading against the heavy side. */
export async function rebalancePool(m: Market, symbol: string): Promise<void> {
  const [usdc, asset] = await poolReserves(m, symbol);
  const gap = (asset - usdc) / 2;
  if (gap > 1) await buyBack(m, symbol, gap);
  else if (gap < -1) await dump(m, symbol, -gap);
}
