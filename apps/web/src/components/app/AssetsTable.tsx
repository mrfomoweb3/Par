"use client";

import { Fragment, useState } from "react";
import { ChevronRight } from "lucide-react";
import { WEIGHTS, type AssetState } from "@par/shared";
import { Coin } from "./Coin";
import { RiskBar } from "./RiskBar";
import { bandLabel, bandText, units, usd } from "./format";

const SIGNALS: { key: keyof typeof WEIGHTS; label: string }[] = [
  { key: "peg", label: "Peg" },
  { key: "pool", label: "Exit pool" },
  { key: "spread", label: "Oracle spread" },
  { key: "velocity", label: "Speed of move" },
  { key: "staleness", label: "Stale oracles" },
  { key: "yieldStress", label: "Yield stress" },
];

function Breakdown({ a, now }: { a: AssetState; now: number }) {
  const s = a.risk.signals;
  return (
    <div className="grid gap-8 px-5 pb-6 pt-2 md:grid-cols-[1.1fr_1fr_1fr]">
      <div>
        <h4 className="mb-3 text-[13px] text-mute">What drives the score</h4>
        <ul className="space-y-2">
          {SIGNALS.map(({ key, label }) => {
            const sub = a.risk.sub[key];
            return (
              <li key={key} className="grid grid-cols-[110px_1fr_70px] items-center gap-3 text-[13px]">
                <span className="text-paper/85">{label}</span>
                <span className="h-1 rounded-full bg-white/10">
                  <span className="block h-1 rounded-full bg-paper/80" style={{ width: `${sub}%` }} />
                </span>
                <span className="tabular text-right text-dim">
                  {Math.round(sub)} × {WEIGHTS[key]}
                </span>
              </li>
            );
          })}
        </ul>
        {a.risk.floor && <p className="mt-3 text-[13px] text-amber">Floor applied: {a.risk.floor}</p>}
      </div>
      <div>
        <h4 className="mb-3 text-[13px] text-mute">Oracles {a.testnetMock && <span className="text-dim">(testnet mocks)</span>}</h4>
        <ul className="space-y-1.5 text-[13px]">
          {a.oracles.length === 0 && <li className="text-dim">No answers</li>}
          {a.oracles.map((o) => {
            const age = now - o.timestamp;
            return (
              <li key={o.source} className="flex justify-between gap-4">
                <span className="text-paper/85">{o.source.replace(" (mock)", "")}</span>
                <span className={`tabular ${age > 900 ? "text-alarm" : "text-dim"}`}>
                  {o.price.toFixed(4)} · {age > 900 ? "stale" : `${age}s`}
                </span>
              </li>
            );
          })}
        </ul>
        <p className="mt-3 text-[13px] text-dim">
          Spread {s.oracleSpreadBps.toFixed(0)} bps · {s.freshCount} fresh
        </p>
      </div>
      <div>
        <h4 className="mb-3 text-[13px] text-mute">Exit and yield</h4>
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-[13px]">
          <dt className="text-paper/85">$10k exit</dt>
          <dd className="tabular text-right text-dim">{a.pool ? `${a.pool.exitPrice.toFixed(4)} per unit` : "no pool"}</dd>
          <dt className="text-paper/85">Pool balance</dt>
          <dd className="tabular text-right text-dim">{a.pool ? `${Math.round(a.pool.share * 100)} / ${100 - Math.round(a.pool.share * 100)}` : "n/a"}</dd>
          <dt className="text-paper/85">Yield APR</dt>
          <dd className="tabular text-right text-dim">{a.yieldApr === null ? "n/a" : `${(a.yieldApr * 100).toFixed(2)}%`}</dd>
          <dt className="text-paper/85">Utilization</dt>
          <dd className={`tabular text-right ${(a.yieldUtilization ?? 0) >= 0.95 ? "text-alarm" : "text-dim"}`}>
            {a.yieldUtilization === null ? "n/a" : `${(a.yieldUtilization * 100).toFixed(1)}%`}
          </dd>
        </dl>
      </div>
    </div>
  );
}

export function AssetsTable({ assets, now }: { assets: AssetState[]; now: number }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] border-collapse text-left">
        <thead>
          <tr className="text-[12px] text-dim">
            <th className="py-3 pl-5 font-normal">Asset</th>
            <th className="py-3 text-right font-normal">Holding</th>
            <th className="py-3 text-right font-normal">Price</th>
            <th className="w-[34%] py-3 pl-10 font-normal">Depeg risk</th>
            <th className="w-10 py-3 pr-5" />
          </tr>
        </thead>
        <tbody>
          {assets.map((a) => {
            const isOpen = open === a.symbol;
            const held = a.wallet + a.inYield;
            return (
              <Fragment key={a.symbol}>
                <tr
                  className="cursor-pointer border-t border-line transition-colors hover:bg-white/[0.03]"
                  onClick={() => setOpen(isOpen ? null : a.symbol)}
                >
                  <td className="py-4 pl-5">
                    <div className="flex items-center gap-3">
                      <Coin symbol={a.symbol} />
                      <div>
                        <div className="text-[15px] font-medium">{a.symbol}</div>
                        <div className="text-[12px] text-dim">mirrors {a.mirrors}</div>
                      </div>
                    </div>
                  </td>
                  <td className="tabular py-4 text-right">
                    <div className="text-[15px]">{units(held)}</div>
                    <div className="text-[12px] text-dim">{a.inYield > 0.005 ? `${units(a.inYield)} earning` : "in wallet"}</div>
                  </td>
                  <td className="tabular py-4 text-right">
                    <div className="text-[15px]">{a.price === null ? "n/a" : usd(a.price, 4)}</div>
                    <div className="text-[12px] text-dim">{a.price === null ? "no fresh oracle" : `${a.risk.signals.pegDevBps.toFixed(0)} bps off`}</div>
                  </td>
                  <td className="py-4 pl-10">
                    <div className="flex items-center gap-4">
                      <RiskBar score={a.risk.score} band={a.risk.band} />
                      <span className={`tabular w-[74px] shrink-0 text-right text-[13px] ${bandText[a.risk.band]}`}>
                        {bandLabel[a.risk.band]} {a.risk.score}
                      </span>
                    </div>
                    <div className="mt-1.5 truncate text-[12px] text-dim">{a.risk.reasons[0] ?? "all signals quiet"}</div>
                  </td>
                  <td className="py-4 pr-5 text-right">
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      aria-label={`${isOpen ? "Hide" : "Show"} ${a.symbol} signals`}
                      className="grid size-8 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-paper"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpen(isOpen ? null : a.symbol);
                      }}
                    >
                      <ChevronRight className={`size-4 transition-transform duration-200 ${isOpen ? "rotate-90" : ""}`} />
                    </button>
                  </td>
                </tr>
                {isOpen && (
                  <tr className="bg-white/[0.02]">
                    <td colSpan={5}>
                      <Breakdown a={a} now={now} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
