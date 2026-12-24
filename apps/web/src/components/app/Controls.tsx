"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { fetchDeployment, loadSession, revoke as passkeyRevoke, type Session } from "@/lib/onboard";
import { LoaderCircle } from "lucide-react";
import type { TxRecord } from "@par/shared";
import { toast } from "@/lib/toast";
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

const SCENARIOS = {
  depeg: { title: "Depeg started", body: "tPYUSD slides toward $0.88 over about 90 seconds. Watch Par's thoughts." },
  outage: { title: "Oracle outage started", body: "One price feed goes silent. Par should keep its nerve." },
  bankrun: { title: "Bank run started", body: "tUSDC yield vault withdrawals are draining." },
  reset: { title: "Resetting the market", body: "Pools and oracles return to $1.00. Takes about 2 minutes." },
} as const;

export function ChaosPanel({ post, scenario }: { post: Post; scenario: ScenarioStatus | null }) {
  const [busy, setBusy] = useState<string | null>(null);
  const running = scenario?.running ?? false;
  const go = async (name: keyof typeof SCENARIOS, body: unknown = {}) => {
    setBusy(name);
    const r = await post(`/admin/chaos/${name}`, body);
    if (r.ok) toast.info(SCENARIOS[name]);
    else toast.error({ title: `Couldn't start: ${SCENARIOS[name].title.toLowerCase()}`, body: errorOf(r.data) });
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
  const run = async (name: string, label: string) => {
    setBusy(name);
    const r = await post(`/admin/attack/${name}`);
    const tx = (r.data as { tx?: TxRecord }).tx;
    if (!r.ok || !tx) toast.error({ title: "Couldn't run the attack", body: errorOf(r.data) });
    else {
      const link = tx.explorerUrl ? { href: tx.explorerUrl, linkLabel: tx.status === "success" ? "See the transaction" : "See the failed transaction" } : {};
      if (tx.status === "success") toast.error({ title: "This attack went through", body: `${label}. That is a policy failure.`, ...link });
      else
        toast.success({
          title: tx.status === "rejected" ? "Blocked on-chain" : "Blocked in simulation",
          body: `${label}${tx.error ? `: ${tx.error.name} (#${tx.error.code}). ${tx.error.message}` : "."}`,
          ...link,
        });
    }
    setBusy(null);
  };
  return (
    <div className="px-5 py-5">
      <p className="text-[13px] leading-[1.5] text-dim">
        Pretend the agent went rogue. Each attempt is signed with the agent&apos;s real key and submitted anyway, so the refusal comes from the chain.
      </p>
      <ul className="mt-4 space-y-2.5">
        {ATTACKS.map((a) => (
          <li key={a.name} className="flex items-center justify-between gap-4 rounded-[14px] bg-white/[0.03] px-4 py-3 ring-1 ring-inset ring-line">
            <span className="text-[14px]">{a.label}</span>
            <Action tone="alarm" busy={busy === a.name} disabled={busy !== null} onClick={() => void run(a.name, a.label)}>
              Try it
            </Action>
          </li>
        ))}
      </ul>
    </div>
  );
}

const OWNER = {
  "/pause": { verb: "pause the agent", done: { title: "Agent paused", body: "It keeps watching but won't act until you resume." } },
  "/resume": { verb: "resume the agent", done: { title: "Agent resumed", body: "Par is acting on its own again." } },
  "/admin/revoke": { verb: "revoke permission", done: { title: "Permission revoked on-chain", body: "Every agent rule is gone. Par can only watch." } },
  "/admin/rehire": { verb: "re-hire the agent", done: { title: "Agent re-hired", body: "Its rules are back on the account." } },
} as const;

export function OwnerPanel({ post, paused, revoked, account }: { post: Post; paused: boolean; revoked: boolean; account: string | null }) {
  const [busy, setBusy] = useState<string | null>(null);
  // An account created in this browser is revoked with its own passkey.
  const [session, setSession] = useState<Session | null>(null);
  useEffect(() => setSession(loadSession()), []);
  const mine = Boolean(session && account && session.contractId === account);
  const revokeWithPasskey = async () => {
    if (!session) return;
    setBusy("passkey");
    const id = toast.loading({ title: "Revoking with your passkey", body: "Waiting for the passkey signature." });
    try {
      const dep = await fetchDeployment();
      setSession(await passkeyRevoke(dep, session, (m) => toast.update(id, "loading", { title: "Revoking with your passkey", body: m })));
      toast.update(id, "success", { title: "Permission revoked on-chain", body: "Every agent rule is gone. Par can only watch." });
    } catch (e) {
      toast.update(id, "error", { title: "Couldn't revoke", body: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };
  const go = async (path: keyof typeof OWNER) => {
    setBusy(path);
    const r = await post(path);
    if (r.ok) toast.success(OWNER[path].done);
    else toast.error({ title: `Couldn't ${OWNER[path].verb}`, body: errorOf(r.data) });
    setBusy(null);
  };
  return (
    <div className="px-5 py-5">
      <div className="flex flex-wrap gap-2.5">
        {paused ? (
          <Action tone="light" busy={busy === "/resume"} onClick={() => void go("/resume")}>
            Resume agent
          </Action>
        ) : (
          <Action busy={busy === "/pause"} onClick={() => void go("/pause")}>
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
          <Action tone="light" busy={busy === "/admin/rehire"} onClick={() => void go("/admin/rehire")}>
            Re-hire agent
          </Action>
        ) : (
          <Action tone="alarm" busy={busy === "/admin/revoke"} onClick={() => void go("/admin/revoke")}>
            Revoke permission
          </Action>
        )}
      </div>
      <p className="mt-3 text-[13px] leading-[1.5] text-dim">
        Pause stops the agent acting; it keeps watching. Revoke removes its rules from your account on-chain, so even its key can do nothing.
      </p>
    </div>
  );
}
