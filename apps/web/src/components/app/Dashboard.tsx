"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { useAgent } from "@/lib/useAgent";
import { toast } from "@/lib/toast";
import { ParMark } from "../ParMark";
import { AssetsTable } from "./AssetsTable";
import { AttackPanel, ChaosPanel, OwnerPanel } from "./Controls";
import { Counterfactual } from "./Counterfactual";
import { Donut, donutColor } from "./Donut";
import { ShadowView } from "./ShadowView";
import { ThoughtStream } from "./ThoughtStream";
import { TxFeed } from "./TxFeed";
import { bandLabel, bandText, short, usd } from "./format";

function Panel({ title, aside, children, className = "" }: { title: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-[var(--radius-card)] bg-raise ring-1 ring-line ${className}`}>
      <header className="flex items-baseline justify-between gap-4 px-5 pb-2 pt-5">
        <h2 className="whitespace-nowrap text-[17px] tracking-[-0.01em]">{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

function Skeleton({ className }: { className: string }) {
  return <div className={`animate-pulse rounded-[var(--radius-card)] bg-white/[0.04] ${className}`} />;
}

export function Dashboard() {
  const { snap, conn, post } = useAgent();
  const [tab, setTab] = useState<"testnet" | "mainnet">("testnet");
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);

  const s = snap.state;
  const paused = snap.control.paused;
  const revoked = s?.agent.revoked ?? false;
  // Connection changes and failed mainnet reads become notifications, once per change.
  const wasOffline = useRef(false);
  useEffect(() => {
    if (conn === "offline" && !wasOffline.current) {
      wasOffline.current = true;
      toast.error({ title: "The agent is not reachable", body: "Start it with pnpm --filter @par/agent dev. This page reconnects on its own." });
    } else if (conn === "live" && wasOffline.current) {
      wasOffline.current = false;
      toast.success("Reconnected to the agent");
    }
  }, [conn]);
  const shadowError = snap.info?.shadow.error ?? null;
  useEffect(() => {
    if (shadowError && tab === "mainnet") toast.warning({ title: "Mainnet read failed", body: shadowError });
  }, [shadowError, tab]);

  const status = conn === "offline" ? "Offline" : revoked ? "Revoked" : paused ? "Paused" : s ? "Watching" : "Connecting";
  const statusDot = conn === "offline" || revoked ? "bg-alarm" : paused ? "bg-amber" : "bg-calm";
  const held = s ? s.assets.filter((a) => a.wallet + a.inYield > 0.005) : [];
  const earning = s ? s.assets.reduce((acc, a) => acc + a.inYield * (a.price ?? 1), 0) : 0;
  const latest = snap.incidents[0] ?? null;

  return (
    <div className="min-h-dvh">
      <header className="border-b border-line">
        <div className="page-x flex h-[72px] items-center justify-between gap-6">
          <div className="flex items-center gap-8">
            <Link href="/" className="flex items-center gap-3 text-[16px]" aria-label="Par home">
              <ParMark className="h-[26px] w-auto" />
            </Link>
            <nav className="flex rounded-full bg-white/[0.05] p-1 text-[13px]" aria-label="Network">
              {(["testnet", "mainnet"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTab(t)}
                  aria-pressed={tab === t}
                  className={`h-8 rounded-full px-4 transition-colors duration-200 ${tab === t ? "bg-paper text-ink" : "text-mute hover:text-paper"}`}
                >
                  {t === "testnet" ? "Testnet account" : "Mainnet shadow"}
                </button>
              ))}
            </nav>
          </div>
          <div className="flex items-center gap-5 text-[13px]">
            {snap.info?.account && (
              <a
                href={`https://stellar.expert/explorer/testnet/contract/${snap.info.account}`}
                target="_blank"
                rel="noreferrer"
                className="tabular hidden items-center gap-1 text-mute hover:text-paper md:inline-flex"
              >
                {short(snap.info.account, 5)} <ArrowUpRight className="size-3.5" aria-hidden />
              </a>
            )}
            <span className="flex items-center gap-2 rounded-full px-3.5 py-1.5 ring-1 ring-inset ring-line">
              <span className={`size-1.5 rounded-full ${statusDot} ${status === "Watching" ? "live-dot" : ""}`} aria-hidden />
              {status}
            </span>
          </div>
        </div>
      </header>

      <main className="page-x pb-20 pt-8">
        {tab === "mainnet" ? (
          <ShadowView info={snap.info} events={snap.shadow} />
        ) : !s ? (
          <div className="grid gap-6 lg:grid-cols-[1fr_400px]">
            <Skeleton className="h-[640px]" />
            <Skeleton className="h-[640px]" />
          </div>
        ) : (
          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_400px]">
            <div className="space-y-6">
              <section className="grid gap-8 rounded-[var(--radius-card)] bg-raise px-6 py-6 ring-1 ring-line md:grid-cols-[auto_1fr]">
                <div className="flex items-center gap-7">
                  <div className="relative">
                    <Donut assets={s.assets} />
                    <div className="absolute inset-0 grid place-items-center text-center">
                      <div>
                        <p className="text-[12px] text-dim">Total</p>
                        <p className="tabular text-[22px] font-light tracking-[-0.02em]">{usd(s.totalUsd, 0)}</p>
                      </div>
                    </div>
                  </div>
                </div>
                <div className="flex flex-col justify-between gap-6">
                  <div>
                    <p className="text-[15px] text-mute">
                      {s.worst && s.worst.band !== "GREEN" ? (
                        <>
                          <span className={bandText[s.worst.band]}>
                            {s.worst.symbol} needs attention: {bandLabel[s.worst.band].toLowerCase()} {s.worst.score}
                          </span>
                          . {s.assets.find((a) => a.symbol === s.worst?.symbol)?.risk.reasons[0] ?? ""}
                        </>
                      ) : (
                        "Every coin you hold is trading at par."
                      )}
                    </p>
                    <p className="mt-1 text-[13px] text-dim">
                      {usd(earning, 0)} earning yield · daily limit {s.policy ? `${usd(s.policy.spent24hUsd, 0)} of ${usd(s.policy.maxDailyUsd, 0)} used` : "unknown"} · max loss per trade{" "}
                      {s.policy ? `${s.policy.maxSlippageBps / 100}%` : "n/a"}
                    </p>
                  </div>
                  <ul className="flex flex-wrap gap-x-7 gap-y-2.5">
                    {held.map((a) => {
                      const v = (a.wallet + a.inYield) * (a.price ?? a.pool?.exitPrice ?? 1);
                      return (
                        <li key={a.symbol} className="flex items-center gap-2.5 text-[13px]">
                          <span className="size-2 rounded-full" style={{ background: donutColor(s.assets, a.symbol) }} aria-hidden />
                          <span className="text-paper/90">{a.symbol}</span>
                          <span className="tabular text-dim">{s.totalUsd > 0 ? `${((v / s.totalUsd) * 100).toFixed(0)}%` : "n/a"}</span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </section>

              <Panel title="Holdings and risk" aside={<span className="text-[12px] text-dim">testnet mocks of real coins · tick {s.tick}</span>}>
                <AssetsTable assets={s.assets} now={now} />
              </Panel>

              <Panel title="Transactions">
                <TxFeed txs={snap.txs} />
              </Panel>

              <div className="grid gap-6 md:grid-cols-2">
                <Panel title="Stress the market" aside={<span className="text-[12px] text-amber">testnet only</span>}>
                  <ChaosPanel post={post} scenario={snap.scenario} />
                </Panel>
                <Panel title="Your controls">
                  <OwnerPanel post={post} paused={paused} revoked={revoked} account={typeof snap.info?.account === "string" ? snap.info.account : null} />
                </Panel>
              </div>

              <Panel title="Tell it to steal">
                <AttackPanel post={post} />
              </Panel>
            </div>

            <div className="space-y-6 lg:sticky lg:top-6">
              <Panel title="Par versus doing nothing">
                <Counterfactual incident={latest} />
              </Panel>
              <Panel
                title="What the agent is thinking"
                aside={<span className="truncate text-[12px] text-dim">{snap.info?.claude ? snap.info.claude : "rule-based fallback"}</span>}
              >
                <ThoughtStream thoughts={snap.thoughts} />
              </Panel>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
