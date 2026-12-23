import type { Band } from "@par/shared";

export const usd = (x: number, digits = 2): string =>
  `${x < 0 ? "−" : ""}$${Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

export const units = (x: number): string => x.toLocaleString("en-US", { maximumFractionDigits: 2 });

export const short = (id: string | null | undefined, n = 4): string => (id ? `${id.slice(0, n)}…${id.slice(-n)}` : "n/a");

export const ago = (tsMs: number, now = Date.now()): string => {
  const s = Math.max(0, Math.round((now - tsMs) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
};

export const bandText: Record<Band, string> = { GREEN: "text-calm", AMBER: "text-amber", RED: "text-alarm" };
export const bandBg: Record<Band, string> = { GREEN: "bg-calm", AMBER: "bg-amber", RED: "bg-alarm" };
export const bandHex: Record<Band, string> = { GREEN: "#5fd39b", AMBER: "#f2b44c", RED: "#ff6159" };
export const bandLabel: Record<Band, string> = { GREEN: "Calm", AMBER: "Watch", RED: "Exit" };

/** Coin art for a testnet mock (mirrors the real coin's mark). */
export const coinArt: Record<string, string | undefined> = {
  tUSDC: "/coins/USDC.svg",
  tPYUSD: "/coins/PYUSD.svg",
  tUSDe: "/coins/USDe.svg",
  tUSDT0: "/coins/USDT0.svg",
  tBILL: undefined,
};
