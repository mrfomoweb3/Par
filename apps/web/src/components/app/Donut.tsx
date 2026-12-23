import type { AssetState } from "@par/shared";
import { bandHex } from "./format";

const NEUTRAL = ["#f4f4f4", "#c9c9c9", "#9d9d9d", "#737373", "#4d4d4d"];

/** Allocation ring. Calm assets are neutral steps; an asset under watch or exit takes its band colour. */
export function Donut({ assets, size = 176 }: { assets: AssetState[]; size?: number }) {
  const rows = assets
    .map((a) => ({ a, v: (a.wallet + a.inYield) * (a.price ?? a.pool?.exitPrice ?? 1) }))
    .filter((r) => r.v > 0.005);
  const total = rows.reduce((s, r) => s + r.v, 0);
  const r = 44;
  const c = 2 * Math.PI * r;
  const gap = rows.length > 1 ? 1.6 : 0;
  let offset = 0;
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} role="img" aria-label="Allocation by asset">
      <circle cx="50" cy="50" r={r} fill="none" stroke="rgb(255 255 255 / 0.08)" strokeWidth="9" />
      {total > 0 &&
        rows.map(({ a, v }, i) => {
          const len = (v / total) * c;
          const color = a.risk.band === "GREEN" ? (NEUTRAL[i % NEUTRAL.length] ?? "#ccc") : bandHex[a.risk.band];
          const el = (
            <circle
              key={a.symbol}
              cx="50"
              cy="50"
              r={r}
              fill="none"
              stroke={color}
              strokeWidth="9"
              strokeDasharray={`${Math.max(0, len - gap)} ${c}`}
              strokeDashoffset={-offset}
              transform="rotate(-90 50 50)"
              style={{ transition: "stroke-dasharray 400ms var(--ease-out-expo), stroke 300ms" }}
            >
              <title>{`${a.symbol} ${((v / total) * 100).toFixed(1)}%`}</title>
            </circle>
          );
          offset += len;
          return el;
        })}
    </svg>
  );
}

export function donutColor(assets: AssetState[], symbol: string): string {
  const held = assets.filter((a) => (a.wallet + a.inYield) * (a.price ?? 1) > 0.005);
  const i = held.findIndex((a) => a.symbol === symbol);
  const a = held[i];
  if (!a) return "transparent";
  return a.risk.band === "GREEN" ? (NEUTRAL[i % NEUTRAL.length] ?? "#ccc") : bandHex[a.risk.band];
}
