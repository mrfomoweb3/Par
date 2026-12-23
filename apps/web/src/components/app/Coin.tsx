import { Landmark } from "lucide-react";
import { coinArt } from "./format";

/** The coin disc from the brand art (each SVG is coin + wordmark; we show the coin only). */
export function Coin({ symbol, size = 28 }: { symbol: string; size?: number }) {
  const src = coinArt[symbol];
  if (!src) {
    return (
      <span className="grid shrink-0 place-items-center rounded-full bg-raise-2 ring-1 ring-line" style={{ width: size, height: size }}>
        <Landmark className="size-[55%] text-mute" strokeWidth={1.75} aria-hidden />
      </span>
    );
  }
  return (
    <span className="block shrink-0 overflow-hidden" style={{ width: size, height: size }} aria-hidden>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="" loading="eager" className="max-w-none" style={{ height: size }} />
    </span>
  );
}
