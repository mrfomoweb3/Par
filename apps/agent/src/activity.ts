/**
 * Idle mode: when nobody has used the API for a while and no dashboard is connected, the agent
 * keeps watching but ticks slower, so a hosted deployment does not burn compute for an empty room.
 * Any request wakes it at once.
 */
let lastSeen = Date.now();
let streams = 0;
let idleAfterMs = 0;
const wakers = new Set<() => void>();

/** 0 disables idle mode. */
export function configureIdle(afterMs: number): void {
  idleAfterMs = afterMs;
}

export function isIdle(): boolean {
  return idleAfterMs > 0 && streams === 0 && Date.now() - lastSeen > idleAfterMs;
}

/** Records activity; if the agent was idle, its loops run again right away. */
export function touch(): void {
  const wasIdle = isIdle();
  lastSeen = Date.now();
  if (wasIdle) wakers.forEach((w) => w());
}

export function streamOpened(): void {
  touch();
  streams++;
}

export function streamClosed(): void {
  streams = Math.max(0, streams - 1);
  lastSeen = Date.now();
}

/** Called when the agent leaves idle mode. Returns an unsubscribe function. */
export function onWake(f: () => void): () => void {
  wakers.add(f);
  return () => wakers.delete(f);
}

/** Picks the active or idle interval. */
export const pace = (activeMs: number, idleMs: number): number => (isIdle() ? Math.max(activeMs, idleMs) : activeMs);
