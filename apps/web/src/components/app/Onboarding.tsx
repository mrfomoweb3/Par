"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight, Check, Fingerprint, LoaderCircle } from "lucide-react";
import { ParMark } from "../ParMark";
import {
  createAccount,
  fetchDeployment,
  getTestDollars,
  hire,
  loadSession,
  saveSession,
  type Deployment,
  type Session,
} from "@/lib/onboard";
import { short } from "./format";
import { toast } from "@/lib/toast";

type StepState = "todo" | "active" | "done";

function Step({ state, title, detail, children }: { state: StepState; title: string; detail: ReactNode; children?: ReactNode }) {
  return (
    <li className="grid grid-cols-[28px_1fr] gap-x-4 border-t border-line py-7 first:border-t-0">
      <span
        className={`mt-[3px] grid size-[22px] place-items-center rounded-full ${
          state === "done" ? "bg-calm text-ink" : state === "active" ? "ring-1 ring-inset ring-paper" : "ring-1 ring-inset ring-white/20"
        }`}
        aria-hidden
      >
        {state === "done" && <Check className="size-3.5" strokeWidth={2.5} />}
      </span>
      <div>
        <h2 className={`text-[19px] tracking-[-0.01em] ${state === "todo" ? "text-dim" : "text-paper"}`}>{title}</h2>
        <div className={`mt-1.5 max-w-[56ch] text-[14px] leading-[1.55] ${state === "todo" ? "text-dim" : "text-mute"}`}>{detail}</div>
        {state === "active" && children && <div className="mt-5">{children}</div>}
      </div>
    </li>
  );
}

function Button({ children, onClick, busy, disabled, type = "button" }: { children: ReactNode; onClick?: () => void; busy?: boolean; disabled?: boolean; type?: "button" | "submit" }) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || busy}
      className="inline-flex h-11 items-center gap-2 rounded-full bg-paper px-6 text-[14px] text-ink transition-colors duration-200 hover:bg-[#e9e9e9] disabled:cursor-not-allowed disabled:opacity-40"
    >
      {busy && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

function Field({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-[14px] text-paper">{label}</span>
      <span className="mt-0.5 block text-[13px] text-dim">{hint}</span>
      <span className="mt-2 block">{children}</span>
    </label>
  );
}

const input =
  "h-11 w-full rounded-xl bg-white/[0.04] px-4 text-[15px] tabular-nums text-paper ring-1 ring-inset ring-white/15 placeholder:text-dim focus:outline-none focus:ring-paper/70";

export function Onboarding() {
  const [dep, setDep] = useState<Deployment | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [funded, setFunded] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [policy, setPolicy] = useState({ safeAsset: "tBILL", maxSlippageBps: 50, maxDailyUsd: 100_000, days: 30 });

  useEffect(() => {
    setSession(loadSession());
    // Keep trying until the agent answers; tell the user once, and again when it comes back.
    let stopped = false;
    let warned = false;
    const load = () =>
      fetchDeployment()
        .then((d) => {
          if (stopped) return;
          setDep(d);
          if (warned) toast.success("Connected to the Par agent");
        })
        .catch(() => {
          if (stopped) return;
          if (!warned) toast.error({ title: "Can't reach the Par agent", body: "Check that it's running. Retrying every 10 seconds." });
          warned = true;
          setTimeout(load, 10_000);
        });
    void load();
    return () => {
      stopped = true;
    };
  }, []);

  const hired = Boolean(session?.rules);
  const steps: StepState[] = !session ? ["active", "todo", "todo"] : hired ? ["done", "done", "done"] : funded ? ["done", "done", "active"] : ["done", "active", "todo"];

  /** Runs a step behind one toast: loading while it works, then success or the error. */
  const run = async (step: { working: string; done: { title: string; body?: string }; failed: string }, f: (progress: (m: string) => void) => Promise<void>) => {
    setBusy(true);
    const id = toast.loading(step.working);
    try {
      await f((m) => toast.update(id, "loading", { title: step.working, body: m }));
      toast.update(id, "success", step.done);
    } catch (e) {
      toast.update(id, "error", { title: step.failed, body: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-dvh">
      <header className="border-b border-line">
        <div className="page-x flex h-[72px] items-center justify-between">
          <Link href="/" className="flex items-center gap-3 text-[16px]" aria-label="Par home">
            <ParMark className="h-[26px] w-auto" />
            <span className="text-paper/95">/ Get started</span>
          </Link>
          <span className="rounded-full bg-amber/10 px-3 py-1 text-[12px] text-amber">Testnet</span>
        </div>
      </header>

      <main className="mx-auto max-w-[720px] px-6 pb-24 pt-14">
        <h1 className="text-balance text-[44px] font-light leading-[1.05] tracking-[-0.03em]">Hire Par for your dollars</h1>
        <p className="mt-4 max-w-[58ch] text-[16px] leading-[1.55] text-mute">
          A passkey owns your account, so there is no seed phrase. Par gets a narrow permission that the chain enforces, and you can take it back with one tap.
        </p>

        <ol className="mt-10">
          <Step
            state={steps[0] ?? "todo"}
            title="Create your account"
            detail={
              session ? (
                <>
                  Smart account{" "}
                  <a className="text-paper underline decoration-white/30 underline-offset-4 hover:decoration-paper" href={`https://stellar.expert/explorer/testnet/contract/${session.contractId}`} target="_blank" rel="noreferrer">
                    {short(session.contractId)}
                  </a>
                  , owned by your passkey.
                </>
              ) : (
                "Your device creates a passkey; Stellar deploys a smart account that only that passkey can administer."
              )
            }
          >
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!dep) return;
                void run(
                  { working: "Creating your account", done: { title: "Account created", body: "Your passkey owns it. Next, get test dollars." }, failed: "Couldn't create the account" },
                  async () => setSession(await createAccount(dep, name.trim() || "Par user")),
                );
              }}
            >
              <div className="min-w-[240px] flex-1">
                <Field label="Name for the passkey" hint="Shown by your device when it asks to sign.">
                  <input className={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Treasury" maxLength={40} autoComplete="username webauthn" />
                </Field>
              </div>
              <Button type="submit" busy={busy} disabled={!dep}>
                <Fingerprint className="size-4" aria-hidden />
                Create with passkey
              </Button>
            </form>
          </Step>

          <Step state={steps[1] ?? "todo"} title="Get test dollars" detail="Mints 1,000 each of tUSDC, tPYUSD, tUSDe and tUSDT0 to your account. Testnet stand-ins, not real money.">
            <div className="flex flex-wrap items-center gap-4">
              <Button
                busy={busy}
                disabled={!session || !dep?.faucet}
                onClick={() =>
                  void run(
                    { working: "Minting test dollars", done: { title: "Test dollars arrived", body: "1,000 each of tUSDC, tPYUSD, tUSDe and tUSDT0." }, failed: "Couldn't mint test dollars" },
                    async () => {
                      if (!session) return;
                      await getTestDollars(session.contractId);
                      setFunded(true);
                    },
                  )
                }
              >
                Get test dollars
              </Button>
              <button type="button" className="text-[14px] text-dim underline decoration-white/20 underline-offset-4 hover:text-paper" onClick={() => setFunded(true)}>
                I already have test dollars
              </button>
            </div>
          </Step>

          <Step
            state={steps[2] ?? "todo"}
            title="Set limits and hire Par"
            detail={
              hired
                ? `Par holds ${Object.keys(session?.rules ?? {}).length} permission rules on your account, each checked by GuardPolicy on every call.`
                : "These limits are written on-chain. Par can't exceed them, whatever it decides."
            }
          >
            <form
              className="grid gap-6"
              onSubmit={(e) => {
                e.preventDefault();
                if (!dep || !session) return;
                void run(
                  { working: "Hiring Par", done: { title: "Par is hired", body: "Its limits are on-chain. Open your treasury to watch it work." }, failed: "Couldn't hire Par" },
                  async (progress) => {
                  const next = await hire(
                    dep,
                    session,
                    {
                      safeAsset: policy.safeAsset,
                      maxSlippageBps: policy.maxSlippageBps,
                      maxDailyUsd: policy.maxDailyUsd,
                      minOracleQuorum: 3,
                      maxOracleAgeSecs: 900,
                      validForLedgers: policy.days * 17_280,
                    },
                    progress,
                  );
                  setSession(next);
                  },
                );
              }}
            >
              <div className="grid gap-6 sm:grid-cols-2">
                <Field label="Safe asset" hint="Where Par moves money when a dollar breaks.">
                  <select className={input} value={policy.safeAsset} onChange={(e) => setPolicy({ ...policy, safeAsset: e.target.value })}>
                    <option value="tBILL">tBILL (tokenized treasuries)</option>
                    <option value="tUSDC">tUSDC</option>
                  </select>
                </Field>
                <Field label="Max loss per trade" hint="Versus the oracle price, in basis points.">
                  <input className={input} type="number" min={5} max={500} value={policy.maxSlippageBps} onChange={(e) => setPolicy({ ...policy, maxSlippageBps: Number(e.target.value) })} />
                </Field>
                <Field label="Daily move limit" hint="Total dollars Par may move in 24 hours.">
                  <input className={input} type="number" min={100} step={100} value={policy.maxDailyUsd} onChange={(e) => setPolicy({ ...policy, maxDailyUsd: Number(e.target.value) })} />
                </Field>
                <Field label="Permission expires" hint="In days. Re-hire to extend.">
                  <input className={input} type="number" min={1} max={30} value={policy.days} onChange={(e) => setPolicy({ ...policy, days: Number(e.target.value) })} />
                </Field>
              </div>
              <div className="flex items-center gap-4">
                <Button type="submit" busy={busy}>
                  <Fingerprint className="size-4" aria-hidden />
                  Hire agent
                </Button>
                <span className="text-[13px] text-dim">One passkey signature.</span>
              </div>
            </form>
          </Step>
        </ol>


        {hired && (
          <div className="mt-6 flex flex-wrap items-center gap-4 border-t border-line pt-8">
            <Link href="/app" className="inline-flex h-11 items-center gap-2 rounded-full bg-paper px-6 text-[14px] text-ink hover:bg-[#e9e9e9]">
              Open your treasury
              <ArrowUpRight className="size-4" aria-hidden />
            </Link>
            <button
              type="button"
              className="text-[14px] text-dim underline decoration-white/20 underline-offset-4 hover:text-paper"
              onClick={() => {
                saveSession(null);
                setSession(null);
                setFunded(false);
              }}
            >
              Start over with a new passkey
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
