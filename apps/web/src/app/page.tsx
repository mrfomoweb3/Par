import Image from "next/image";
import Link from "next/link";
import { Globe, ArrowUpRight } from "lucide-react";
import { Nav } from "@/components/Nav";
import { PillLink, PillLabel } from "@/components/Pill";
import { CoinMarquee } from "@/components/landing/CoinMarquee";
import { Statement } from "@/components/landing/Statement";
import { ParWordmark } from "@/components/ParMark";

const DRAIN_TX = "6dbc6588fa2b9c4c99df7844caf25ace4369223f07ab161ffb800d0380d029b3";
const SWAP_TX = "08caa12683a579349d4a4bd86ab399a5700246a9259d35cd6ca84bfb019ce00d";
const EXPLORER = "https://stellar.expert/explorer/testnet/tx/";

const steps = [
  {
    title: "Watches",
    body: "Every five seconds it reads four price oracles, the exit pools and the lending reserves for each dollar you hold, and scores depeg risk from 0 to 100.",
  },
  {
    title: "Decides",
    body: "Calm: it earns yield. Uncertain: a model weighs the signals and past incidents. Depegging: fixed rules exit at once — a crisis never waits on a model.",
  },
  {
    title: "Acts",
    body: "It signs with a delegated key your account only accepts for swaps and deposits that pay back to you. Every decision is journaled on-chain.",
  },
];

const limits = [
  ["Send tokens", "Only into an approved pool or yield vault, and only as part of a swap or deposit it was approved for"],
  ["Swap", "Only between allowed assets, back to your own account, within your max loss versus the oracle price"],
  ["Lend", "Supply and withdraw. Borrowing is refused by the chain"],
  ["Daily limit", "Never moves more than the cap you set in 24 hours"],
  ["Expiry", "Its permission ends on the date you choose. One tap revokes it sooner"],
];

export default function Landing() {
  return (
    <main className="overflow-x-clip">
      <Nav />

      {/* Hero */}
      <section className="mx-auto max-w-[1180px] px-6 pt-10 md:px-10 md:pt-16">
        <div className="grid items-end gap-10 md:grid-cols-[1.05fr_1fr_auto] md:gap-12">
          <h1 className="rise text-[clamp(3.4rem,7.2vw,5.6rem)] leading-[1.02] font-normal tracking-[-0.035em]">
            Keep Every
            <br />
            Dollar at
            <br />
            Par
          </h1>
          <p className="rise max-w-[28ch] pb-2 text-[19px] leading-[1.6] text-mute [animation-delay:120ms]">
            An AI treasurer that watches your stablecoins and gets you out of a depeg before most people notice.
          </p>
          <div className="rise pb-2 [animation-delay:200ms]">
            <PillLink href="/start" className="h-[50px] px-[26px]">
              <PillLabel strong="Hire Par" tail="" />
            </PillLink>
          </div>
        </div>

        {/* Photo card */}
        <div className="relative mt-24 overflow-hidden rounded-[var(--radius-card)] md:mt-[100px]">
          <Image
            src="/hero.webp"
            alt="Three colleagues laughing at a wooden table over their laptops"
            width={2600}
            height={1733}
            priority
            sizes="(min-width: 1180px) 1100px, 100vw"
            className="h-[min(78vh,600px)] min-h-[460px] w-full object-cover object-[50%_42%]"
          />
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_top,rgb(0_0_0/0.62)_0%,rgb(0_0_0/0.18)_42%,transparent_66%),linear-gradient(to_right,rgb(0_0_0/0.35),transparent_55%)]"
          />
          <Link
            href="/app"
            aria-label="Open the live treasury"
            className="absolute top-7 left-7 grid size-[62px] place-items-center rounded-full bg-paper text-ink transition-transform duration-500 ease-[var(--ease-out-expo)] hover:rotate-[20deg]"
          >
            <Globe className="size-7" strokeWidth={1.5} />
          </Link>
          <div className="absolute bottom-10 left-7 md:bottom-12 md:left-[50px]">
            <p className="max-w-[16ch] text-[clamp(2rem,4.1vw,3.15rem)] leading-[1.22] font-medium tracking-[-0.045em] text-paper">
              Out of a depeg in — Seconds, not a weekend
            </p>
            <div className="mt-9 flex flex-wrap gap-4">
              <PillLink href="/app" className="h-[48px] px-8">
                <span className="font-medium">Try Par — Free</span>
              </PillLink>
              <PillLink href="#proof" tone="glass" className="h-[48px] px-6">
                See the Proof
              </PillLink>
            </div>
          </div>
        </div>
      </section>

      <CoinMarquee />

      <Statement />

      {/* How it works */}
      <section id="how" className="mx-auto max-w-[1180px] scroll-mt-10 px-6 pb-36 md:px-10">
        <h2 className="max-w-[18ch] text-[clamp(2.2rem,4.4vw,3.5rem)] leading-[1.08] font-normal tracking-[-0.035em]">
          A treasurer that never sleeps — and never holds the keys
        </h2>
        <div className="mt-16 divide-y divide-line border-y border-line">
          {steps.map((s) => (
            <div key={s.title} className="grid gap-4 py-10 md:grid-cols-[1fr_1.35fr] md:gap-16">
              <h3 className="text-[clamp(1.8rem,3vw,2.4rem)] font-normal tracking-[-0.03em]">{s.title}</h3>
              <p className="max-w-[56ch] text-[18px] leading-[1.65] text-mute">{s.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Proof */}
      <section id="proof" className="mx-auto max-w-[1180px] scroll-mt-10 px-6 pb-36 md:px-10">
        <div className="grid gap-14 md:grid-cols-[1fr_1.1fr] md:gap-20">
          <div>
            <h2 className="max-w-[14ch] text-[clamp(2.2rem,4.4vw,3.5rem)] leading-[1.08] font-normal tracking-[-0.035em]">
              Tell it to drain your account. The chain says no.
            </h2>
            <p className="mt-7 max-w-[46ch] text-[18px] leading-[1.65] text-mute">
              We signed a transfer of your dollars to an attacker with the agent&rsquo;s own key and sent it to Stellar.
              Your smart account asked GuardPolicy, and GuardPolicy refused: <span className="text-paper">DestinationNotAllowed</span>.
            </p>
            <div className="mt-10 flex flex-wrap gap-4">
              <PillLink href={`${EXPLORER}${DRAIN_TX}`} external className="h-[48px]">
                <span className="font-medium">Rejected drain</span>
                <ArrowUpRight className="size-4" strokeWidth={1.8} aria-hidden />
              </PillLink>
              <PillLink href={`${EXPLORER}${SWAP_TX}`} external tone="ghost" className="h-[48px]">
                Allowed swap
                <ArrowUpRight className="size-4" strokeWidth={1.8} aria-hidden />
              </PillLink>
            </div>
          </div>

          <dl className="divide-y divide-line border-y border-line">
            {limits.map(([k, v]) => (
              <div key={k} className="grid grid-cols-[8.5rem_1fr] gap-6 py-6">
                <dt className="text-[16px] text-paper">{k}</dt>
                <dd className="text-[16px] leading-[1.6] text-mute">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
        <p className="mt-8 text-[13px] text-dim">
          Stellar testnet. Test dollars (tUSDC, tPYUSD, tUSDe, tUSDT0, tBILL) and the four oracles are testnet mocks.
        </p>
      </section>

      {/* Closing */}
      <section className="border-t border-line">
        <div className="mx-auto flex max-w-[1180px] flex-col gap-12 px-6 py-24 md:flex-row md:items-end md:justify-between md:px-10">
          <ParWordmark className="h-[clamp(4.5rem,11vw,8.5rem)] w-auto" />
          <div className="flex flex-col items-start gap-6 md:items-end">
            <p className="max-w-[30ch] text-[18px] leading-[1.6] text-mute md:text-right">
              Set your limits once. Par keeps watch, on-chain rules keep Par honest.
            </p>
            <PillLink href="/start" className="h-[50px] px-8">
              <PillLabel strong="Hire Par" tail="It's Free" />
            </PillLink>
          </div>
        </div>
        <footer className="mx-auto flex max-w-[1180px] flex-wrap justify-between gap-4 px-6 pb-10 text-[13px] text-dim md:px-10">
          <span>Built on Stellar smart accounts, four oracles and StableSwap pools.</span>
          <span>
            Photo:{" "}
            <a className="underline hover:text-paper" href="https://unsplash.com/photos/g1Kr4Ozfoac" target="_blank" rel="noreferrer">
              Brooke Cagle / Unsplash
            </a>
          </span>
        </footer>
      </section>
    </main>
  );
}
