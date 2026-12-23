import Link from "next/link";
import type { ReactNode } from "react";

type Tone = "light" | "glass" | "ghost";

const tones: Record<Tone, string> = {
  light: "bg-paper text-ink hover:bg-[#e9e9e9]",
  glass: "bg-white/16 text-paper backdrop-blur-md hover:bg-white/24",
  ghost: "text-paper ring-1 ring-inset ring-white/25 hover:ring-white/60",
};

const base =
  "inline-flex h-[46px] items-center justify-center gap-1.5 rounded-full px-[26px] text-[15px] leading-none whitespace-nowrap transition-[background-color,box-shadow,transform] duration-300 ease-[var(--ease-out-expo)] active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45";

/**
 * The reference's pill: a strong first part, then an em dash and a lighter tail,
 * e.g. "Hire Par — It's Free".
 */
export function PillLabel({ strong, tail }: { strong: string; tail?: string }) {
  return (
    <>
      <span className="font-semibold">{strong}</span>
      {tail !== undefined && <span className="font-normal opacity-80">— {tail}</span>}
    </>
  );
}

export function PillLink({
  href,
  tone = "light",
  children,
  className = "",
  external,
}: {
  href: string;
  tone?: Tone;
  children: ReactNode;
  className?: string;
  external?: boolean;
}) {
  const cls = `${base} ${tones[tone]} ${className}`;
  if (external) {
    return (
      <a href={href} className={cls} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={cls}>
      {children}
    </Link>
  );
}

export function PillButton({
  tone = "light",
  children,
  className = "",
  ...rest
}: {
  tone?: Tone;
  children: ReactNode;
  className?: string;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`${base} ${tones[tone]} ${className}`} {...rest}>
      {children}
    </button>
  );
}
