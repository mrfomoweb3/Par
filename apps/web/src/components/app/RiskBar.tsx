import type { Band } from "@par/shared";
import { bandBg } from "./format";

/** 0–100 risk on a track with the band edges (30, 70) marked. */
export function RiskBar({ score, band }: { score: number; band: Band }) {
  return (
    <div className="relative h-1.5 w-full rounded-full bg-white/10" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={score} aria-label="Depeg risk">
      <div className={`absolute inset-y-0 left-0 rounded-full ${bandBg[band]} transition-[width] duration-500 ease-[var(--ease-out-expo)]`} style={{ width: `${Math.max(2, score)}%` }} />
      <span className="absolute inset-y-[-3px] left-[30%] w-px bg-white/25" aria-hidden />
      <span className="absolute inset-y-[-3px] left-[70%] w-px bg-white/25" aria-hidden />
    </div>
  );
}
