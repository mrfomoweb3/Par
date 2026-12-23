"use client";

import { ArrowUpRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type Piece = { t: string } | { avatar: true } | { arrow: true };

/** The reference's centred statement: an em dash, an inline avatar, an arrow. */
const PIECES: Piece[] = [
  { t: "Now your dollars stay — at par" },
  { t: "even when a stablecoin" },
  { avatar: true },
  { t: "slips, because every limit is" },
  { t: "enforced" },
  { arrow: true },
  { t: "by the chain, not the prompt" },
];

const WORDS: { piece: number; text: string }[] = PIECES.flatMap((p, i) =>
  "t" in p ? p.t.split(" ").map((text) => ({ piece: i, text })) : [{ piece: i, text: "" }],
);

/**
 * The page's one authored motion: words light from grey to white as the
 * statement scrolls through the viewport. Static (half lit, like the
 * reference) when reduced motion is requested.
 */
export function Statement() {
  const ref = useRef<HTMLParagraphElement>(null);
  const [progress, setProgress] = useState(0.55);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0;
    const update = (): void => {
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight;
      // 0 when the block's top enters at 85% of the viewport, 1 when its bottom reaches 45%.
      const start = vh * 0.85;
      const end = vh * 0.45;
      const p = (start - r.top) / (start - end + r.height);
      setProgress(Math.min(1, Math.max(0, p)));
    };
    const onScroll = (): void => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  // The opening phrase is always lit, as in the reference; scrolling lights the rest.
  const lit = (0.42 + progress * 0.75) * WORDS.length;

  return (
    <section className="mx-auto max-w-[1180px] px-6 pb-36 pt-10 md:px-10">
      <p
        ref={ref}
        className="mx-auto max-w-[22ch] text-center text-[clamp(2.1rem,4.9vw,4rem)] leading-[1.24] font-normal tracking-[-0.03em] text-balance md:max-w-none"
      >
        {WORDS.map((w, i) => {
          const piece = PIECES[w.piece];
          const on = Math.min(1, Math.max(0, lit - i));
          const color = `rgb(${Math.round(124 + 131 * on)} ${Math.round(124 + 131 * on)} ${Math.round(124 + 131 * on)})`;
          if (piece && "avatar" in piece) {
            return (
              <span key={i} className="mx-[0.18em] inline-block align-[-0.12em]">
                {/* eslint-disable-next-line @next/next/no-img-element -- 80px inline avatar */}
                <img
                  src="/avatar.webp"
                  alt=""
                  width={80}
                  height={80}
                  loading="eager"
                  className="inline-block size-[0.92em] rounded-full object-cover ring-1 ring-white/20"
                  style={{ opacity: 0.55 + 0.45 * on }}
                />
              </span>
            );
          }
          if (piece && "arrow" in piece) {
            return (
              <span key={i} className="mx-[0.12em] inline-block align-[-0.08em]" style={{ color }}>
                <ArrowUpRight className="inline-block size-[0.85em]" strokeWidth={1.4} aria-hidden />
              </span>
            );
          }
          return (
            <span key={i} className="transition-colors duration-300" style={{ color }}>
              {w.text}{" "}
            </span>
          );
        })}
      </p>
    </section>
  );
}
