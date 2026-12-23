/**
 * Depeg risk score, 0–100 per asset. Pure and deterministic.
 *
 * Six signals, each normalised to a 0–100 sub-score, then combined as a
 * weighted sum. A weighted sum alone dilutes one extreme signal (a 4% depeg
 * with calm everything else would read "AMBER 30"), so a few documented
 * floors lift the score when a single signal is unambiguous.
 *
 * Bands: GREEN < 30 ≤ AMBER < 70 ≤ RED.
 */

export type Band = "GREEN" | "AMBER" | "RED";

export interface OracleAnswer {
  source: string;
  /** USD price, plain number (1.0 = par). */
  price: number;
  /** Unix seconds. */
  timestamp: number;
}

export interface RiskInput {
  /** Unix seconds "now". */
  now: number;
  oracles: OracleAnswer[];
  /** Oracle resolution in seconds (SEP-40 `resolution`). */
  resolution: number;
  /** Seconds after which an answer counts as stale. */
  maxAge: number;
  /** Share of this asset in its exit pool, 0..1 (0.5 = balanced). */
  poolShare: number | null;
  /** Realised USD per unit when exiting a standard $10k size. */
  exitPrice: number | null;
  /** peg_dev (bps) observed ~60s ago, for velocity. */
  pegDevBps60sAgo: number | null;
  /** Lending utilization 0..1 of the yield reserve holding this asset. */
  yieldUtilization: number | null;
}

export interface Signals {
  pegDevBps: number;
  oracleSpreadBps: number;
  poolSkew: number;
  exitSlipBps: number;
  velocityBps: number;
  yieldUtilization: number;
  staleCount: number;
  freshCount: number;
  median: number | null;
}

export interface SubScores {
  peg: number;
  spread: number;
  pool: number;
  velocity: number;
  yieldStress: number;
  staleness: number;
}

export interface RiskScore {
  score: number;
  band: Band;
  signals: Signals;
  sub: SubScores;
  /** Plain-English reasons, strongest first. */
  reasons: string[];
  /** Which floor (if any) lifted the score. */
  floor: string | null;
}

/** Documented weights. They sum to 1. */
export const WEIGHTS: Readonly<SubScores> = Object.freeze({
  peg: 0.3,
  spread: 0.15,
  pool: 0.25,
  velocity: 0.15,
  yieldStress: 0.05,
  staleness: 0.1,
});

/** Each signal reaches sub-score 100 at this level. */
export const SATURATION = Object.freeze({
  pegDevBps: 200,
  oracleSpreadBps: 150,
  /** Pool share above 0.5 at which the pool sub-score is 100. */
  poolSkew: 0.3,
  exitSlipBps: 200,
  velocityBps: 50,
  /** Utilization above which stress starts, and where it saturates. */
  utilStart: 0.9,
  utilFull: 0.99,
});

export const BANDS = Object.freeze({ amber: 30, red: 70 });

const clamp = (x: number, lo = 0, hi = 100): number => Math.min(hi, Math.max(lo, x));
const round = (x: number, d = 1): number => Math.round(x * 10 ** d) / 10 ** d;

export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  if (s.length % 2 === 1) return s[m] ?? null;
  const lo = s[m - 1];
  const hi = s[m];
  return lo === undefined || hi === undefined ? null : (lo + hi) / 2;
}

export function bandOf(score: number): Band {
  if (score >= BANDS.red) return "RED";
  if (score >= BANDS.amber) return "AMBER";
  return "GREEN";
}

export function signalsOf(input: RiskInput): Signals {
  const fresh = input.oracles.filter((o) => o.price > 0 && input.now - o.timestamp <= input.maxAge);
  const prices = fresh.map((o) => o.price);
  const med = median(prices);
  const pegDevBps = med === null ? 0 : Math.abs(med - 1) * 10_000;
  const spread = prices.length >= 2 ? (Math.max(...prices) - Math.min(...prices)) * 10_000 : 0;
  const poolSkew = input.poolShare === null ? 0 : Math.max(0, input.poolShare - 0.5);
  const exitSlipBps = input.exitPrice === null ? 0 : Math.max(0, (1 - input.exitPrice) * 10_000);
  const velocityBps =
    input.pegDevBps60sAgo === null ? 0 : Math.max(0, pegDevBps - input.pegDevBps60sAgo);
  return {
    pegDevBps: round(pegDevBps),
    oracleSpreadBps: round(spread),
    poolSkew: round(poolSkew, 4),
    exitSlipBps: round(exitSlipBps),
    velocityBps: round(velocityBps),
    yieldUtilization: input.yieldUtilization ?? 0,
    staleCount: input.oracles.length - fresh.length,
    freshCount: fresh.length,
    median: med,
  };
}

export function subScoresOf(s: Signals, totalOracles: number): SubScores {
  const util = s.yieldUtilization;
  return {
    peg: clamp((s.pegDevBps / SATURATION.pegDevBps) * 100),
    spread: clamp((s.oracleSpreadBps / SATURATION.oracleSpreadBps) * 100),
    pool: Math.max(
      clamp((s.poolSkew / SATURATION.poolSkew) * 100),
      clamp((s.exitSlipBps / SATURATION.exitSlipBps) * 100),
    ),
    velocity: clamp((s.velocityBps / SATURATION.velocityBps) * 100),
    yieldStress: clamp(((util - SATURATION.utilStart) / (SATURATION.utilFull - SATURATION.utilStart)) * 100),
    staleness: totalOracles === 0 ? 100 : clamp((s.staleCount / totalOracles) * 100),
  };
}

/**
 * Floors: an unambiguous single signal sets a minimum score.
 * Returned in priority order; the highest applicable floor wins.
 */
export function floorOf(s: Signals, totalOracles: number): { min: number; name: string } | null {
  const floors: { min: number; name: string; hit: boolean }[] = [
    { min: 80, name: "peg off by 3% or more", hit: s.pegDevBps >= 300 },
    { min: 75, name: "exit price 3% or more below par", hit: s.exitSlipBps >= 300 },
    { min: 70, name: "yield reserve over 97% utilized", hit: s.yieldUtilization >= 0.97 },
    { min: 45, name: "peg off by 1% or more", hit: s.pegDevBps >= 100 },
    { min: 40, name: "oracles disagree by 1% or more", hit: s.oracleSpreadBps >= 100 },
    { min: 40, name: "exit price 1% or more below par", hit: s.exitSlipBps >= 100 },
    {
      min: 35,
      name: "too few fresh oracles",
      hit: totalOracles > 0 && s.freshCount < Math.ceil(totalOracles / 2),
    },
  ];
  const hit = floors.filter((f) => f.hit).sort((a, b) => b.min - a.min)[0];
  return hit ? { min: hit.min, name: hit.name } : null;
}

function reasonsOf(s: Signals, sub: SubScores): string[] {
  const r: { w: number; text: string }[] = [];
  if (s.pegDevBps >= 5) r.push({ w: sub.peg, text: `price ${s.median?.toFixed(4) ?? "?"} (${s.pegDevBps.toFixed(0)} bps off par)` });
  if (s.oracleSpreadBps >= 5) r.push({ w: sub.spread, text: `oracle spread ${s.oracleSpreadBps.toFixed(0)} bps` });
  if (s.poolSkew > 0.02)
    r.push({ w: sub.pool, text: `pool skew ${Math.round((0.5 + s.poolSkew) * 100)}/${Math.round((0.5 - s.poolSkew) * 100)}` });
  if (s.exitSlipBps >= 10) r.push({ w: sub.pool, text: `$10k exit costs ${s.exitSlipBps.toFixed(0)} bps` });
  if (s.velocityBps >= 5) r.push({ w: sub.velocity, text: `peg moved ${s.velocityBps.toFixed(0)} bps in 60s` });
  if (s.yieldUtilization >= 0.9) r.push({ w: sub.yieldStress, text: `yield utilization ${(s.yieldUtilization * 100).toFixed(1)}%` });
  if (s.staleCount > 0) r.push({ w: sub.staleness, text: `${s.staleCount} oracle(s) stale` });
  return r.sort((a, b) => b.w - a.w).map((x) => x.text);
}

export function score(input: RiskInput): RiskScore {
  const signals = signalsOf(input);
  const total = input.oracles.length;
  const sub = subScoresOf(signals, total);
  const weighted =
    sub.peg * WEIGHTS.peg +
    sub.spread * WEIGHTS.spread +
    sub.pool * WEIGHTS.pool +
    sub.velocity * WEIGHTS.velocity +
    sub.yieldStress * WEIGHTS.yieldStress +
    sub.staleness * WEIGHTS.staleness;
  const floor = floorOf(signals, total);
  const value = Math.round(clamp(Math.max(weighted, floor?.min ?? 0)));
  return {
    score: value,
    band: bandOf(value),
    signals,
    sub: {
      peg: round(sub.peg),
      spread: round(sub.spread),
      pool: round(sub.pool),
      velocity: round(sub.velocity),
      yieldStress: round(sub.yieldStress),
      staleness: round(sub.staleness),
    },
    reasons: reasonsOf(signals, sub),
    floor: floor && floor.min > weighted ? floor.name : null,
  };
}
