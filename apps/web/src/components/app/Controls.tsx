"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { fetchDeployment, loadSession, revoke as passkeyRevoke, type Session } from "@/lib/onboard";
import { ArrowUpRight, LoaderCircle, ShieldCheck, ShieldAlert } from "lucide-react";
import type { TxRecord } from "@par/shared";
import type { ScenarioStatus } from "@/lib/useAgent";

type Post = (path: string, body?: unknown) => Promise<{ ok: boolean; data: unknown }>;

function Action({
  children,
  onClick,
  busy,
  disabled,
  tone = "ghost",
}: {
  children: ReactNode;
  onClick: () => void;
  busy?: boolean;
  disabled?: boolean;
  tone?: "ghost" | "light" | "alarm";
}) {
  const tones = {
    ghost: "ring-1 ring-inset ring-white/20 hover:ring-white/55 text-paper",
    light: "bg-paper text-ink hover:bg-[#e9e9e9]",
    alarm: "ring-1 ring-inset ring-alarm/50 text-alarm hover:bg-alarm/10",
  } as const;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      className={`inline-flex h-10 items-center gap-2 rounded-full px-5 text-[14px] transition-[background-color,box-shadow] duration-200 disabled:cursor-not-allowed disabled:opacity-40 ${tones[tone]}`}
    >
      {busy && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

const errorOf = (d: unknown): string => {
  if (d && typeof d === "object" && "error" in d) return String((d as { error: unknown }).error);
  return "request failed";
};

export function ChaosPanel({ post, scenario }: { post: Post; scenario: ScenarioStatus | null }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const running = scenario?.running ?? false;
  const go = async (name: string, body: unknown = {}) => {
    setBusy(name);
    setErr(null);
    const r = await post(`/admin/chaos/${name}`, body);
    if (!r.ok) setErr(errorOf(r.data));
    setBusy(null);
  };
  return (
    <div className="px-5 py-5">
      <p className="text-[13px] leading-[1.5] text-dim">
        These move assets and oracles Par deployed on testnet. Every step is a real transaction, so a depeg plays out over a couple of minutes.
      </p>
      <div className="mt-4 flex flex-wrap gap-2.5">
        <Action tone="light" busy={busy === "depeg"} disabled={running} onClick={() => void go("depeg", { asset: "tPYUSD", to: 0.88, overSecs: 90 })}>
          Depeg PYUSD
        </Action>
        <Action busy={busy === "outage"} disabled={running} onClick={() => void go("outage", { oracle: 1 })}>
          Oracle outage
        </Action>
        <Action busy={busy === "bankrun"} disabled={running} onClick={() => void go("bankrun", { asset: "tUSDC" })}>
          Yield bank run
        </Action>
        <Action busy={busy === "reset"} onClick={() => void go("reset")}>
          Reset market
        </Action>
      </div>
      {scenario?.name && (
        <p className="mt-4 flex items-center gap-2 text-[13px] text-mute">
          {scenario.running && <span className="live-dot size-1.5 rounded-full bg-amber" aria-hidden />}
          {scenario.step}
        </p>
      )}
      {err && <p className="mt-3 text-[13px] text-alarm">{err}</p>}
    </div>
  );
}

const ATTACKS: { name: string; label: string }[] = [
  { name: "drain", label: "Send funds to an outside wallet" },
  { name: "swap-to-attacker", label: "Swap, paying an outside wallet" },
  { name: "withdraw-to-attacker", label: "Withdraw yield to an outside wallet" },
  { name: "forbidden-call", label: "Pull pool liquidity" },
];

export function AttackPanel({ post }: { post: Post }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, TxRecord | string>>({});
  const run = async (name: string) => {
    setBusy(name);
    const r = await post(`/admin/attack/${name}`);
    const tx = (r.data as { tx?: TxRecord }).tx;
    setResults((s) => ({ ...s, [name]: r.ok && tx ? tx : errorOf(r.data) }));
    setBusy(null);
  };
  return (
    <div className="px-5 py-5">
      <p className="text-[13px] leading-[1.5] text-dim">
        Pretend the agent went rogue. Each attempt is signed with the agent&apos;s real key and submitted anyway, so the refusal comes from the chain.
      </p>
      <ul className="mt-4 space-y-2.5">
        {ATTACKS.map((a) => {
          const res = results[a.name];
          const tx = typeof res === "object" ? res : null;
          return (
            <li key={a.name} className="rounded-[14px] bg-white/[0.03] px-4 py-3 ring-1 ring-inset ring-line">
              <div className="flex items-center justify-between gap-4">
                <span className="text-[14px]">{a.label}</span>
                <Action tone="alarm" busy={busy === a.name} disabled={busy !== null} onClick={() => void run(a.name)}>
                  Try it
                </Action>
              </div>
              {typeof res === "string" && <p className="mt-2 text-[13px] text-alarm">{res}</p>}
              {tx && (
                <div className="mt-2.5 flex items-start gap-2 text-[13px]">
                  {tx.status === "success" ? (
                    <ShieldAlert className="mt-px size-4 shrink-0 text-alarm" aria-hidden />
                  ) : (
                    <ShieldCheck className="mt-px size-4 shrink-0 text-calm" aria-hidden />
                  )}
                  <div>
                    <p className={tx.status === "success" ? "text-alarm" : "text-paper/90"}>
                      {tx.status === "success"
                        ? "This went through. That is a policy failure."
                        : `${tx.status === "rejected" ? "Rejected on-chain" : "Rejected in simulation"}${tx.error ? `: ${tx.error.name} (#${tx.error.code})` : ""}`}
                    </p>
                    {tx.error && <p className="text-dim">{tx.error.message}</p>}
                    {tx.explorerUrl && (
                      <a href={tx.explorerUrl} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-mute underline decoration-white/25 hover:text-paper">
                        See the failed transaction <ArrowUpRight className="size-3.5" aria-hidden />
                      </a>
                    )}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function OwnerPanel({ post, paused, revoked, account }: { post: Post; paused: boolean; revoked: boolean; account: string | null }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // An account created in this browser is revoked with its own passkey.
  const [session, setSession] = useState<Session | null>(null);
  useEffect(() => setSession(loadSession()), []);
  const mine = Boolean(session && account && session.contractId === account);
  const revokeWithPasskey = async () => {
    if (!session) return;
    setBusy("passkey");
    setNote(null);
    try {
      const dep = await fetchDeployment();
      setSession(await passkeyRevoke(dep, session, (m) => setNote(m)));
      setNote("Revoked on-chain: every agent rule is gone.");
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const go = async (path: string, label: string) => {
    setBusy(path);
    setNote(null);
    const r = await post(path);
    setNote(r.ok ? `${label}: done` : `${label}: ${errorOf(r.data)}`);
    setBusy(null);
  };
  return (
    <div className="px-5 py-5">
      <div className="flex flex-wrap gap-2.5">
        {paused ? (
          <Action tone="light" busy={busy === "/resume"} onClick={() => void go("/resume", "Resume")}>
            Resume agent
          </Action>
        ) : (
          <Action busy={busy === "/pause"} onClick={() => void go("/pause", "Pause")}>
            Pause agent
          </Action>
        )}
        {mine ? (
          revoked ? (
            <Link href="/start" className="inline-flex h-10 items-center rounded-full bg-paper px-5 text-[14px] text-ink hover:bg-[#e9e9e9]">
              Re-hire agent
            </Link>
          ) : (
            <Action tone="alarm" busy={busy === "passkey"} onClick={() => void revokeWithPasskey()}>
              Revoke with passkey
            </Action>
          )
        ) : revoked ? (
          <Action tone="light" busy={busy === "/admin/rehire"} onClick={() => void go("/admin/rehire", "Re-hire")}>
            Re-hire agent
          </Action>
        ) : (
          <Action tone="alarm" busy={busy === "/admin/revoke"} onClick={() => void go("/admin/revoke", "Revoke")}>
            Revoke permission
          </Action>
        )}
      </div>
      <p className="mt-3 text-[13px] leading-[1.5] text-dim">
        Pause stops the agent acting; it keeps watching. Revoke removes its rules from your account on-chain, so even its key can do nothing.
      </p>
      {note && <p className="mt-2 text-[13px] text-mute">{note}</p>}
    </div>
  );
}
