import { ArrowUpRight } from "lucide-react";
import type { ShadowEvent } from "@par/shared";
import type { AgentInfo } from "@/lib/useAgent";
import { bandLabel, bandText, short } from "./format";

/** Mainnet, read-only: what Par sees on real feeds and what it would have done. */
export function ShadowView({ info, events }: { info: AgentInfo | null; events: ShadowEvent[] }) {
  const readings = info?.shadow.readings ?? [];
  const latest = new Map<string, ShadowEvent>();
  for (const e of events) if (!latest.has(e.asset)) latest.set(e.asset, e);
  const now = Math.floor(Date.now() / 1000);
  return (
    <div className="grid gap-6 lg:grid-cols-[1.3fr_1fr]">
      <section className="rounded-[var(--radius-card)] bg-raise ring-1 ring-line">
        <header className="flex items-baseline justify-between px-5 pb-2 pt-5">
          <h2 className="text-[17px]">Mainnet stablecoins, live</h2>
          {info && (
            <a
              href={`https://stellar.expert/explorer/public/contract/${info.shadow.oracle}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-[12px] text-mute hover:text-paper"
            >
              Reflector {short(info.shadow.oracle, 4)} <ArrowUpRight className="size-3.5" aria-hidden />
            </a>
          )}
        </header>
        <p className="px-5 text-[13px] leading-[1.5] text-dim">
          Read-only. No key, no transactions. Prices come from the Reflector oracle on Stellar mainnet, quoted against USDC; asset names are read from each token contract.
        </p>
        {info?.shadow.error && <p className="px-5 pt-3 text-[13px] text-amber">Last read failed: {info.shadow.error}</p>}
        <table className="mt-4 w-full text-left">
          <thead>
            <tr className="text-[12px] text-dim">
              <th className="py-2.5 pl-5 font-normal">Asset</th>
              <th className="py-2.5 text-right font-normal">Price</th>
              <th className="py-2.5 text-right font-normal">Age</th>
              <th className="py-2.5 pl-8 pr-5 font-normal">Par would</th>
            </tr>
          </thead>
          <tbody>
            {readings.length === 0 && (
              <tr className="border-t border-line">
                <td colSpan={4} className="px-5 py-6 text-[14px] text-dim">
                  Waiting for the first mainnet read (every 60 seconds).
                </td>
              </tr>
            )}
            {readings.map((r) => {
              const e = latest.get(r.asset);
              return (
                <tr key={r.contract} className="border-t border-line">
                  <td className="py-3.5 pl-5">
                    <a href={`https://stellar.expert/explorer/public/contract/${r.contract}`} target="_blank" rel="noreferrer" className="text-[15px] hover:underline">
                      {r.asset}
                    </a>
                  </td>
                  <td className="tabular py-3.5 text-right text-[15px]">{r.price.toFixed(4)}</td>
                  <td className="tabular py-3.5 text-right text-[13px] text-dim">{Math.max(0, now - r.timestamp)}s</td>
                  <td className="py-3.5 pl-8 pr-5 text-[14px]">
                    {e ? (
                      <>
                        <span className={bandText[e.band]}>
                          {bandLabel[e.band]} {e.score}
                        </span>
                        <span className="text-mute"> · {e.wouldDo}</span>
                      </>
                    ) : (
                      <span className="text-dim">n/a</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="h-3" />
      </section>
      <section className="rounded-[var(--radius-card)] bg-raise ring-1 ring-line">
        <h2 className="px-5 pb-3 pt-5 text-[17px]">Would have done</h2>
        <ol className="max-h-[480px] overflow-y-auto">
          {events.length === 0 && <li className="px-5 pb-6 text-[14px] text-dim">Nothing yet.</li>}
          {events.slice(0, 40).map((e) => (
            <li key={e.id} className="border-t border-line px-5 py-3">
              <p className="text-[14px]">
                <span className={bandText[e.band]}>{e.asset}</span> <span className="text-paper/85">{e.wouldDo}</span>
              </p>
              <p className="tabular mt-0.5 text-[12px] text-dim">
                {new Date(e.ts).toLocaleTimeString("en-US", { hour12: false })} · {e.reasons[0]}
              </p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
