"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { ArrowUpRight, CircleAlert, CircleCheck, Info, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { TOAST_MS, serverSnapshot, snapshot, subscribe, toast, type Toast, type ToastTone } from "@/lib/toast";

const ICON: Record<ToastTone, { Icon: typeof Info; cls: string }> = {
  success: { Icon: CircleCheck, cls: "text-calm" },
  error: { Icon: CircleAlert, cls: "text-alarm" },
  warning: { Icon: TriangleAlert, cls: "text-amber" },
  info: { Icon: Info, cls: "text-mute" },
  loading: { Icon: LoaderCircle, cls: "text-paper animate-spin" },
};

function ToastItem({ t }: { t: Toast }) {
  const remaining = useRef(TOAST_MS);
  const started = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stop = () => {
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = null;
    remaining.current -= Date.now() - started.current;
  };
  const start = () => {
    if (t.tone === "loading" || t.leaving || timer.current) return;
    started.current = Date.now();
    timer.current = setTimeout(() => toast.dismiss(t.id), Math.max(0, remaining.current));
  };

  // Every new version (e.g. loading → success) gets a fresh 6 seconds.
  useEffect(() => {
    remaining.current = TOAST_MS;
    start();
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t.version, t.tone, t.leaving]);

  const { Icon, cls } = ICON[t.tone];
  return (
    <li
      role={t.tone === "error" ? "alert" : "status"}
      onMouseEnter={stop}
      onMouseLeave={start}
      onFocus={stop}
      onBlur={start}
      className={`toast pointer-events-auto grid grid-cols-[20px_1fr_28px] items-start gap-x-3 rounded-[16px] bg-raise-2 py-3.5 pl-4 pr-2.5 ring-1 ring-inset ring-line ${t.leaving ? "toast-leave" : ""}`}
    >
      <Icon className={`mt-px size-5 ${cls}`} strokeWidth={1.75} aria-hidden />
      <div className="min-w-0 pt-px">
        <p className="text-[14px] leading-[1.4] text-paper">{t.title}</p>
        {t.body && <p className="mt-1 text-[13px] leading-[1.5] break-words text-mute">{t.body}</p>}
        {t.href && (
          <a
            href={t.href}
            target="_blank"
            rel="noreferrer"
            className="mt-1.5 inline-flex items-center gap-1 text-[13px] text-paper/90 underline decoration-white/30 underline-offset-4 hover:decoration-paper"
          >
            {t.linkLabel ?? "Open"} <ArrowUpRight className="size-3.5" aria-hidden />
          </a>
        )}
      </div>
      <button
        type="button"
        onClick={() => toast.dismiss(t.id)}
        className="grid size-7 place-items-center rounded-full text-dim transition-colors duration-150 hover:bg-white/[0.06] hover:text-paper focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-paper/60"
        aria-label="Dismiss notification"
      >
        <X className="size-4" aria-hidden />
      </button>
    </li>
  );
}

/** Top-right notification stack, newest first. Mounted once in the root layout. */
export function Toaster() {
  const items = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  return (
    <section aria-label="Notifications" className="pointer-events-none fixed top-4 right-4 z-[100] w-[min(380px,calc(100vw-2rem))] sm:top-5 sm:right-5">
      <ol className="grid gap-2.5">
        {items.map((t) => (
          <ToastItem key={t.id} t={t} />
        ))}
      </ol>
    </section>
  );
}
