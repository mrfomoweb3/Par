import { describe, expect, it } from "vitest";
import { reflexPlan } from "../src/reflex.js";
import { asset, world } from "./fixtures.js";

describe("reflexPlan (RED, no model)", () => {
  it("exits a depegged coin to tUSDC, withdrawing from yield first", () => {
    const w = world([asset("tPYUSD", { wallet: 6_000, inYield: 4_000, price: 0.95 }), asset("tUSDC", { wallet: 100 })]);
    expect(w.assets[0]?.risk.band).toBe("RED");
    const p = reflexPlan(w);
    expect(p.actions[0]).toMatchObject({ type: "withdraw", asset_in: "tPYUSD" });
    expect(p.actions[1]).toMatchObject({ type: "swap", asset_in: "tPYUSD", asset_out: "tUSDC", max_slippage_bps: 50 });
    expect(p.actions[1]?.amount).toBe(10_000);
  });

  it("goes to the safe asset when tUSDC itself is at risk", () => {
    const p = reflexPlan(world([asset("tUSDe", { wallet: 1_000, price: 0.9 }), asset("tUSDC", { wallet: 50, price: 0.985 })]));
    expect(p.actions.find((a) => a.type === "swap")?.asset_out).toBe("tBILL");
  });

  it("only withdraws during a bank run with the peg intact, capped by free liquidity", () => {
    const p = reflexPlan(world([asset("tUSDC", { inYield: 5_000, util: 0.99, available: 1_000 })]));
    expect(p.actions).toHaveLength(1);
    expect(p.actions[0]).toMatchObject({ type: "withdraw", asset_in: "tUSDC" });
    expect(p.actions[0]?.amount).toBeCloseTo(980, 3);
  });

  it("does nothing when nothing held is RED", () => {
    expect(reflexPlan(world([asset("tPYUSD", { wallet: 10 })])).actions).toEqual([]);
  });
});
