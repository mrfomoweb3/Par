/**
 * App-wide notifications. Call `toast.success(...)` etc. from anywhere; <Toaster /> in the root
 * layout renders them top right. Each closes itself after 6 seconds (paused while hovered or
 * focused); a "loading" toast stays until it is updated to another tone.
 */
export type ToastTone = "success" | "error" | "warning" | "info" | "loading";

export type ToastInput = {
  title: string;
  body?: string;
  href?: string;
  linkLabel?: string;
};

export type Toast = ToastInput & { id: number; tone: ToastTone; version: number; leaving: boolean };

export const TOAST_MS = 6_000;
const MAX = 4;

let items: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const snapshot = () => items;
const EMPTY: Toast[] = [];
export const serverSnapshot = () => EMPTY;

function show(tone: ToastTone, input: ToastInput | string): number {
  const t = typeof input === "string" ? { title: input } : input;
  const id = nextId++;
  items = [{ ...t, id, tone, version: 0, leaving: false }, ...items].slice(0, MAX);
  emit();
  return id;
}

/** Changes a toast in place (e.g. loading → success) and restarts its 6 seconds. */
function update(id: number, tone: ToastTone, input: ToastInput | string): void {
  const t = typeof input === "string" ? { title: input } : input;
  if (!items.some((x) => x.id === id)) {
    show(tone, t);
    return;
  }
  items = items.map((x) => (x.id === id ? { ...t, id, tone, version: x.version + 1, leaving: false } : x));
  emit();
}

/** Starts the exit animation; the toast is removed once it has played. */
function dismiss(id: number): void {
  items = items.map((x) => (x.id === id ? { ...x, leaving: true } : x));
  emit();
  setTimeout(() => {
    items = items.filter((x) => x.id !== id);
    emit();
  }, 200);
}

export const toast = {
  success: (t: ToastInput | string) => show("success", t),
  error: (t: ToastInput | string) => show("error", t),
  warning: (t: ToastInput | string) => show("warning", t),
  info: (t: ToastInput | string) => show("info", t),
  loading: (t: ToastInput | string) => show("loading", t),
  update,
  dismiss,
};
