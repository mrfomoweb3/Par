import { ArrowUpRight } from "lucide-react";
import type { TxRecord } from "@par/shared";
import { short } from "./format";

const STATUS: Record<TxRecord["status"], { label: string; cls: string }> = {
  pending: { label: "Pending", cls: "text-mute" },
  success: { label: "Landed", cls: "text-calm" },
  rejected: { label: "Rejected on-chain", cls: "text-alarm" },
  failed: { label: "Failed", cls: "text-alarm" },
  "simulated-rejected": { label: "Rejected in simulation", cls: "text-amber" },
};

export function TxFeed({ txs }: { txs: TxRecord[] }) {
  if (txs.length === 0) {
    return <p className="px-5 py-8 text-[14px] text-dim">Every transaction the agent sends, and every one the chain refuses, shows up here with a link to the explorer.</p>;
  }
  return (
    <ul className="max-h-[420px] overflow-y-auto">
      {txs.map((t) => {
        const st = STATUS[t.status];
        return (
          <li key={t.id} className="grid grid-cols-[1fr_auto] items-start gap-4 border-t border-line px-5 py-3.5 first:border-t-0">
            <div className="min-w-0">
              <p className="text-[14px] text-paper/90">{t.summary}</p>
              <p className="mt-0.5 text-[12px]">
                <span className={st.cls}>{st.label}</span>
                {t.error && <span className="text-dim"> · {t.error.name} — {t.error.message}</span>}
              </p>
            </div>
            {t.explorerUrl ? (
              <a href={t.explorerUrl} target="_blank" rel="noreferrer" className="tabular flex items-center gap-1 whitespace-nowrap text-[12px] text-mute hover:text-paper">
                {short(t.hash, 5)} <ArrowUpRight className="size-3.5" aria-hidden />
              </a>
            ) : (
              <span className="text-[12px] text-dim">not sent</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
