import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { ParMark } from "./ParMark";
import { PillLink, PillLabel } from "./Pill";

const links: { label: string; href: string; menu?: boolean }[] = [
  { label: "Treasury", href: "/app", menu: true },
  { label: "How it Works", href: "/#how", menu: true },
  { label: "Proof", href: "/#proof" },
  { label: "GitHub", href: "https://github.com/" },
];

export function Nav({ section = "Treasury" }: { section?: string }) {
  return (
    <header className="relative z-20">
      <nav className="mx-auto flex h-[96px] max-w-[1180px] items-center justify-between px-6 md:px-10">
        <Link href="/" className="group flex items-center gap-3.5 text-[17px] text-paper" aria-label="Par home">
          <ParMark className="h-[30px] w-auto transition-transform duration-500 ease-[var(--ease-out-expo)] group-hover:rotate-[-8deg]" />
          <span className="font-normal tracking-[-0.01em] text-paper/95">/ {section}</span>
        </Link>

        <ul className="hidden items-center gap-9 text-[14px] text-paper/90 lg:flex">
          {links.map((l) => (
            <li key={l.label}>
              <a href={l.href} className="flex items-center gap-1.5 transition-colors hover:text-paper">
                {l.label}
                {l.menu && <ChevronDown className="size-3.5 opacity-80" strokeWidth={2} aria-hidden />}
              </a>
            </li>
          ))}
        </ul>

        <PillLink href="/start" className="h-[46px] px-8">
          <PillLabel strong="Hire Par" tail="It's Free" />
        </PillLink>
      </nav>
    </header>
  );
}
