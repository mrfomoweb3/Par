/**
 * Asset registry. Contract IDs come from `.env.deployed` (written by
 * scripts/deploy.ts) on testnet, and from DEPLOYMENTS.md for mainnet shadow.
 */

export type AssetKind = "stable" | "treasury";

export interface AssetMeta {
  symbol: string;
  /** Display name. */
  name: string;
  kind: AssetKind;
  /** Mainnet counterpart this testnet mock stands in for. */
  mirrors: string;
  /** Env var holding the deployed contract ID. */
  env: string;
  decimals: 7;
  /** True on testnet: an asset we issued, not the real coin. */
  testnetMock: boolean;
}

export const TESTNET_ASSETS: readonly AssetMeta[] = [
  { symbol: "tUSDC", name: "USD Coin (test)", kind: "stable", mirrors: "USDC", env: "TOKEN_TUSDC", decimals: 7, testnetMock: true },
  { symbol: "tPYUSD", name: "PayPal USD (test)", kind: "stable", mirrors: "PYUSD", env: "TOKEN_TPYUSD", decimals: 7, testnetMock: true },
  { symbol: "tUSDe", name: "Ethena USDe (test)", kind: "stable", mirrors: "USDe", env: "TOKEN_TUSDE", decimals: 7, testnetMock: true },
  { symbol: "tUSDT0", name: "USDT0 (test)", kind: "stable", mirrors: "USDT0", env: "TOKEN_TUSDT0", decimals: 7, testnetMock: true },
  { symbol: "tBILL", name: "Tokenized T-Bill (test)", kind: "treasury", mirrors: "tokenized treasuries", env: "TOKEN_TBILL", decimals: 7, testnetMock: true },
] as const;

export const SAFE_ASSET = "tBILL";
/** Every pool pairs an asset against tUSDC. */
export const QUOTE_ASSET = "tUSDC";

export const POOLS = [
  { id: "tUSDC/tPYUSD", a: "tUSDC", b: "tPYUSD", env: "POOL_TUSDC_TPYUSD" },
  { id: "tUSDC/tUSDe", a: "tUSDC", b: "tUSDe", env: "POOL_TUSDC_TUSDE" },
  { id: "tUSDC/tUSDT0", a: "tUSDC", b: "tUSDT0", env: "POOL_TUSDC_TUSDT0" },
  { id: "tUSDC/tBILL", a: "tUSDC", b: "tBILL", env: "POOL_TUSDC_TBILL" },
] as const;

export const ORACLES = [
  { label: "Pyth (mock)", env: "ORACLE_PYTH" },
  { label: "RedStone (mock)", env: "ORACLE_REDSTONE" },
  { label: "Chainlink (mock)", env: "ORACLE_CHAINLINK" },
  { label: "Reflector (mock)", env: "ORACLE_REFLECTOR" },
] as const;

/** 7-decimal stroop helpers (all SAC tokens use 7 decimals). */
export const UNIT = 10_000_000n;

export function toUnits(x: number): bigint {
  return BigInt(Math.round(x * 1e7));
}

export function fromUnits(x: bigint): number {
  return Number(x) / 1e7;
}

export function poolFor(symbol: string): (typeof POOLS)[number] | undefined {
  if (symbol === QUOTE_ASSET) return POOLS.find((p) => p.b === SAFE_ASSET);
  return POOLS.find((p) => p.b === symbol);
}
