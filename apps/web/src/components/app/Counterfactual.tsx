import { ArrowUpRight } from "lucide-react";
import type { Incident } from "@par/shared";
import { bandText, usd } from "./format";

/** Par versus a holder who did nothing, for the latest incident. Measured from pool quotes and executed swaps. */
export function Counterfactual({ incident }: { incident: Incident | null }) {
  if (!incident) {
    return (
      <div className="px-5 py-6">
        <p className="text-[15px] text-paper/90">No incidents yet.</p>
        <p className="mt-1 text-[13px] leading-[1.5] text-dim">
          When a coin you hold slips, this compares what Par lost with what a holder who did nothing would have lost, using live pool quotes.
        </p>
      </div>
    );
  }
  const live = incident.endedAt === null;
  const saved = incident.lossAvoidedUsd ?? 0;
  return (
    <div className="px-5 py-5">
      <div className="flex items-baseline justify-between">
        <p className="text-[15px]">
          {incident.asset} <span className={bandText[incident.band]}>peak risk {incident.peakScore}</span>
        </p>
        <span className="text-[12px] text-dim">{live ? "in progress" : "closed"}</span>
      </div>
      <dl className="mt-5 grid grid-cols-2 gap-5">
        <div>
          <dt className="text-[12px] text-dim">Did nothing</dt>
          <dd className={`tabular mt-1 text-[28px] font-light tracking-[-0.02em] ${(incident.passiveLossUsd ?? 0) > 0 ? "text-alarm" : ""}`}>{usd(-(incident.passiveLossUsd ?? 0))}</dd>
        </div>
        <div>
          <dt className="text-[12px] text-dim">With Par</dt>
          <dd className={`tabular mt-1 text-[28px] font-light tracking-[-0.02em] ${saved > 0.005 ? "text-calm" : ""}`}>
            {saved > 0.005 ? `+${usd(saved)}` : usd(0)}
          </dd>
          <dd className="mt-1 text-[12px] leading-[1.5] text-dim">
            <span className="block">vs doing nothing</span>
            {saved > 0.005 && <span className="block">Par's own loss {usd(incident.agentLossUsd ?? 0)}</span>}
          </dd>
        </div>
      </dl>
      {saved <= 0.005 && (
        <p className="mt-4 text-[14px] text-mute">
          {(incident.passiveLossUsd ?? 0) > 0.005 ? "Par hasn't sold yet. It sells when risk turns red." : "No losses so far."}
        </p>
      )}
      {incident.actions.length > 0 && (
        <ul className="mt-4 space-y-1 text-[13px] text-mute">
          {incident.actions.slice(0, 5).map((a, i) => (
            <li key={i}>{a}</li>
          ))}
        </ul>
      )}
      {incident.journalTx && (
        <a
          href={`https://stellar.expert/explorer/testnet/tx/${incident.journalTx}`}
          target="_blank"
          rel="noreferrer"
          className="mt-4 inline-flex items-center gap-1 text-[13px] text-mute underline decoration-white/25 hover:text-paper"
        >
          Journal entry on-chain <ArrowUpRight className="size-3.5" aria-hidden />
        </a>
      )}
      <p className="mt-4 text-[12px] leading-[1.5] text-dim">
        Measured against the exit price when the warning began; ordinary pool fees are not counted as losses.
      </p>
    </div>
  );
}
