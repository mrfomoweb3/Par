import { describe, expect, it } from "vitest";
import { score, median, bandOf, WEIGHTS, type RiskInput } from "../src/risk.js";

const NOW = 1_750_000_000;

function input(over: Partial<RiskInput> & { prices?: number[] } = {}): RiskInput {
  const prices = over.prices ?? [1, 1, 1, 1];
  return {
    now: NOW,
    resolution: 300,
    maxAge: 600,
    oracles: prices.map((p, i) => ({ source: `o${i}`, price: p, timestamp: NOW - 10 })),
    poolShare: 0.5,
    exitPrice: 0.9996,
    pegDevBps60sAgo: 0,
    yieldUtilization: 0.6,
    ...over,
  };
}

describe("weights", () => {
  it("sum to one", () => {
    const sum = Object.values(WEIGHTS).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });
});

describe("median", () => {
  it("handles odd, even and empty", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe("fixtures", () => {
  it("calm market is GREEN", () => {
    const r = score(input());
    expect(r.band).toBe("GREEN");
    expect(r.score).toBeLessThan(10);
    expect(r.floor).toBeNull();
  });

  it("one oracle leading + mild skew is AMBER (the early warning)", () => {
    // Pyth reports 0.975 first; the others still say 1.00. Pool 58/42.
    const r = score(input({ prices: [0.975, 1, 1, 0.999], poolShare: 0.58, exitPrice: 0.994, pegDevBps60sAgo: 0 }));
    expect(r.band).toBe("AMBER");
    expect(r.signals.oracleSpreadBps).toBe(250);
    expect(r.reasons[0]).toMatch(/oracle spread|pool skew|exit/);
  });

  it("full depeg is RED", () => {
    const r = score(input({ prices: [0.9, 0.91, 0.92, 0.9], poolShare: 0.78, exitPrice: 0.89, pegDevBps60sAgo: 300 }));
    expect(r.band).toBe("RED");
    // Every market signal saturated: 0.30+0.15+0.25+0.15 = 85 (yield and staleness calm).
    expect(r.score).toBe(85);
  });

  it("a 3% depeg alone is lifted to RED by the floor", () => {
    const r = score(input({ prices: [0.97, 0.97, 0.97, 0.97], pegDevBps60sAgo: 300 }));
    expect(r.band).toBe("RED");
    expect(r.floor).toBe("peg off by 3% or more");
  });

  it("bank run on yield is RED even at par", () => {
    const r = score(input({ yieldUtilization: 0.99 }));
    expect(r.band).toBe("RED");
    expect(r.reasons.join(" ")).toMatch(/utilization/);
  });

  it("stale oracles raise staleness and drop out of the median", () => {
    const r = score(
      input({
        oracles: [
          { source: "a", price: 0.5, timestamp: NOW - 5_000 },
          { source: "b", price: 1, timestamp: NOW - 5_000 },
          { source: "c", price: 1, timestamp: NOW - 5_000 },
          { source: "d", price: 1, timestamp: NOW - 10 },
        ],
      }),
    );
    expect(r.signals.staleCount).toBe(3);
    expect(r.signals.median).toBe(1);
    expect(r.band).toBe("AMBER");
  });

  it("velocity raises the score before the peg is far off", () => {
    const slow = score(input({ prices: [0.996, 0.996, 0.996, 0.996], pegDevBps60sAgo: 35 }));
    const fast = score(input({ prices: [0.996, 0.996, 0.996, 0.996], pegDevBps60sAgo: 0 }));
    expect(fast.score).toBeGreaterThan(slow.score);
  });

  it("is deterministic", () => {
    const i = input({ prices: [0.98, 0.99, 1, 0.97], poolShare: 0.66 });
    expect(score(i)).toEqual(score(i));
  });
});

describe("bands", () => {
  it("edges", () => {
    expect(bandOf(29)).toBe("GREEN");
    expect(bandOf(30)).toBe("AMBER");
    expect(bandOf(69)).toBe("AMBER");
    expect(bandOf(70)).toBe("RED");
  });
});
