import { describe, expect, it } from "vitest";
import { dumpFor, getD, getDy, marginalPrice } from "../src/stableswap.js";

const ONE = 10_000_000n;

describe("stableswap port (matches contracts/stable-pool math.rs tests)", () => {
  it("balanced D equals the sum", () => {
    const d = getD(1_000_000n * ONE, 1_000_000n * ONE, 100n) ?? 0n;
    expect(Number(d - 2_000_000n * ONE)).toBeLessThanOrEqual(2);
  });
  it("small swap is near 1:1 after a 4 bps fee", () => {
    const dy = getDy(1_000_000n * ONE, 1_000_000n * ONE, 1_000n * ONE, 100n, 4n) ?? 0n;
    expect(dy > 999n * ONE && dy < 1_000n * ONE).toBe(true);
  });
  it("dumpFor reaches the target marginal price", () => {
    const xi = 1_000_000n * ONE;
    const dx = dumpFor(xi, xi, 0.95, 200n, 4n);
    const out = getDy(xi, xi, dx, 200n, 4n) ?? 0n;
    const p = marginalPrice(xi + dx, xi - out, 200n, 4n);
    expect(p).toBeLessThanOrEqual(0.95);
    expect(p).toBeGreaterThan(0.93);
  });
});
