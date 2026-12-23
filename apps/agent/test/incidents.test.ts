import { describe, expect, it } from "vitest";
import { Incidents } from "../src/incidents.js";
import { asset, world } from "./fixtures.js";

const withPool = (a: ReturnType<typeof asset>, exit: number) => ({ ...a, pool: { id: "p", reserveAsset: 1, reserveQuote: 1, share: 0.5, exitPrice: exit } });

describe("Incidents counterfactual", () => {
  it("does not count ordinary pool fees as a loss", () => {
    const inc = new Incidents();
    inc.update(world([withPool(asset("tUSDe", { wallet: 4_000, price: 0.97 }), 0.9996)], 1));
    const { changed } = inc.update(world([withPool(asset("tUSDe", { wallet: 4_000, price: 0.97 }), 0.9996)], 2));
    expect(changed[0]?.passiveLossUsd).toBe(0);
    expect(changed[0]?.agentLossUsd).toBe(0);
  });

  it("measures passive loss at the worst exit and agent loss from swaps plus what is still held", () => {
    const inc = new Incidents();
    inc.update(world([withPool(asset("tPYUSD", { wallet: 10_000, price: 0.985 }), 0.985)], 1));
    // Par sells 10k at 0.996 average into tUSDC at $1.
    inc.attribute("tPYUSD", [{ amountIn: 10_000, amountOut: 9_960, priceOut: 1 }], ["swap"], "h");
    const { changed } = inc.update(world([withPool(asset("tPYUSD", { wallet: 0, price: 0.88 }), 0.87)], 2));
    const i = changed[0];
    // Baseline = exit price when the warning began (0.985).
    expect(i?.passiveLossUsd).toBeCloseTo(10_000 * (0.985 - 0.87), 2);
    // Par sold above the start exit price, so its loss floors at zero.
    expect(i?.agentLossUsd).toBe(0);
    expect(i?.lossAvoidedUsd).toBeCloseTo(1_150, 2);
  });

  it("closes after three calm ticks", () => {
    const inc = new Incidents();
    inc.update(world([asset("tUSDe", { wallet: 100, price: 0.97 })], 1));
    let closed = 0;
    for (let t = 2; t <= 4; t++) closed += inc.update(world([asset("tUSDe", { wallet: 100, price: 1 })], t)).closed.length;
    expect(closed).toBe(1);
    expect(inc.openFor("tUSDe")).toBeNull();
  });
});
