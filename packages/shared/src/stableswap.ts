/**
 * TypeScript port of contracts/stable-pool/src/math.rs (n = 2), in bigint.
 * Used off-chain to size testnet chaos dumps and to estimate exits; the pool
 * contract stays the source of truth (callers re-quote with get_dy on chain).
 */
const N = 2n;
const MAX_ITER = 64;
const BPS = 10_000n;
const abs = (x: bigint): bigint => (x < 0n ? -x : x);

export function getD(x0: bigint, x1: bigint, amp: bigint): bigint | null {
  if (x0 < 0n || x1 < 0n || amp <= 0n) return null;
  const s = x0 + x1;
  if (s === 0n) return 0n;
  if (x0 === 0n || x1 === 0n) return null;
  const ann = amp * N;
  let d = s;
  for (let i = 0; i < MAX_ITER; i++) {
    let dP = (d * d) / (x0 * N);
    dP = (dP * d) / (x1 * N);
    const prev = d;
    const num = (ann * s + dP * N) * d;
    const den = (ann - 1n) * d + (N + 1n) * dP;
    d = num / den;
    if (abs(d - prev) <= 1n) return d;
  }
  return null;
}

export function getY(x: bigint, d: bigint, amp: bigint): bigint | null {
  if (x <= 0n || d <= 0n || amp <= 0n) return null;
  const ann = amp * N;
  let c = (d * d) / (x * N);
  c = (c * d) / (ann * N);
  const b = x + d / ann;
  let y = d;
  for (let i = 0; i < MAX_ITER; i++) {
    const prev = y;
    const den = y * 2n + b - d;
    if (den <= 0n) return null;
    y = (y * y + c) / den;
    if (abs(y - prev) <= 1n) return y;
  }
  return null;
}

/** Output after fee for swapping `dx` of the input side; reserves ordered input first. */
export function getDy(xi: bigint, xj: bigint, dx: bigint, amp: bigint, feeBps: bigint): bigint | null {
  if (dx <= 0n || xi <= 0n || xj <= 0n) return null;
  const d = getD(xi, xj, amp);
  if (d === null) return null;
  const y = getY(xi + dx, d, amp);
  if (y === null) return null;
  const dy = xj - y - 1n;
  if (dy <= 0n) return null;
  return dy - (dy * feeBps) / BPS;
}

/** Marginal output per unit after fee, probed with `probe` units. */
export function marginalPrice(xi: bigint, xj: bigint, amp: bigint, feeBps: bigint, probe = 1_000_000_000n): number {
  const dy = getDy(xi, xj, probe, amp, feeBps);
  return dy === null ? 0 : Number(dy) / Number(probe);
}

/**
 * Smallest dump `dx` (input side) after which the marginal price is at or
 * below `target`. Binary search over [0, 50 × xi].
 */
export function dumpFor(xi: bigint, xj: bigint, target: number, amp: bigint, feeBps: bigint): bigint {
  if (marginalPrice(xi, xj, amp, feeBps) <= target) return 0n;
  let lo = 0n;
  let hi = xi * 50n;
  for (let i = 0; i < 80 && hi - lo > 10_000_000n; i++) {
    const mid = (lo + hi) / 2n;
    const out = getDy(xi, xj, mid, amp, feeBps);
    if (out === null) {
      hi = mid;
      continue;
    }
    const p = marginalPrice(xi + mid, xj - out, amp, feeBps);
    if (p <= target) hi = mid;
    else lo = mid;
  }
  return hi;
}
