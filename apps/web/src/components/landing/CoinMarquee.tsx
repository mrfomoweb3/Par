/**
 * Stablecoin lockups (docs/brand). The 3D coins keep their own colour; the
 * wordmarks are recoloured white (public/coins) to sit on black like the
 * reference's partner strip.
 */
const COINS = [
  { src: "/coins/USDC.svg", name: "USDC", w: 292 },
  { src: "/coins/PYUSD.svg", name: "PayPal USD", w: 322 },
  { src: "/coins/EURC.svg", name: "EURC", w: 287 },
  { src: "/coins/USDe.svg", name: "Ethena USDe", w: 284 },
  { src: "/coins/USDT0.svg", name: "USDT0", w: 322 },
  { src: "/coins/YLDS.svg", name: "YLDS", w: 279 },
  { src: "/coins/MGUSD.svg", name: "MGUSD", w: 343 },
] as const;

const H = 128;
const SHOW_H = 60;

export function CoinMarquee() {
  const row = [...COINS, ...COINS];
  return (
    <section aria-label="Stablecoins Par watches" className="marquee relative mx-auto max-w-[1180px] overflow-hidden py-12">
      <ul className="marquee-track flex w-max items-center gap-[clamp(3rem,7vw,6.5rem)] pr-[clamp(3rem,7vw,6.5rem)]">
        {row.map((c, i) => (
          <li key={`${c.name}-${i}`} aria-hidden={i >= COINS.length} className="shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element -- tiny static SVGs */}
            <img
              src={c.src}
              alt={i < COINS.length ? c.name : ""}
              width={Math.round((c.w / H) * SHOW_H)}
              height={SHOW_H}
              loading="eager"
              decoding="async"
              className="h-[52px] w-auto md:h-[60px] opacity-90 saturate-[0.85] transition-[opacity,filter] duration-300 hover:opacity-100 hover:saturate-100"
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
