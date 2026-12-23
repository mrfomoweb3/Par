import { describe, expect, it } from "vitest";
import { decodeContractError } from "../src/errors.js";
import { counterfactual, formatUsd } from "../src/counterfactual.js";

describe("decodeContractError", () => {
  it("prefers the GuardPolicy code over the host wrapper", () => {
    const d = decodeContractError("HostError: Error(Context, InvalidAction) ... Error(Contract, #4101) ...");
    expect(d?.name).toBe("DestinationNotAllowed");
    expect(d?.source).toBe("GuardPolicy");
    expect(d?.message).toMatch(/Blocked by GuardPolicy/);
  });

  it("reads the stellar-sdk 17 JSON diagnostic form", () => {
    const j = '{"topics":[{"symbol":"error"},{"error":{"auth":"invalid_action"}}]} {"topics":[{"symbol":"error"},{"error":{"contract":4101}}]}';
    expect(decodeContractError(j)?.name).toBe("DestinationNotAllowed");
  });

  it("maps a revoked rule", () => {
    expect(decodeContractError("Error(Contract, #3000)")?.name).toBe("ContextRuleNotFound");
  });

  it("falls back to a generic auth failure", () => {
    expect(decodeContractError("Error(Context, InvalidAction)")?.name).toBe("AuthFailed");
  });

  it("returns null for unrelated text", () => {
    expect(decodeContractError("all good")).toBeNull();
  });
});

describe("counterfactual", () => {
  it("computes agent vs passive", () => {
    const cf = counterfactual(
      [{ amountIn: 10_000, amountOut: 9_995.6, priceOut: 1 }],
      { units: 10_000, worstExitPrice: 0.8688, endExitPrice: 0.9 },
    );
    expect(cf.agentLossUsd).toBe(4.4);
    expect(cf.passiveLossWorstUsd).toBe(1_312);
    expect(cf.lossAvoidedUsd).toBe(1_307.6);
  });

  it("formats", () => {
    expect(formatUsd(-1312)).toBe("−$1,312.00");
    expect(formatUsd(0.4)).toBe("$0.40");
  });
  it("names a per-contract code only when the called contract is known", () => {
    expect(decodeContractError("Error(Contract, #4)", "YieldVault")?.name).toBe("InsufficientShares");
    expect(decodeContractError("Error(Contract, #4)", "StablePool")?.name).toBe("SlippageExceeded");
    const amb = decodeContractError("Error(Contract, #4)");
    expect(amb?.source).toBe("Unknown");
    expect(amb?.message).toContain("StablePool SlippageExceeded or YieldVault InsufficientShares");
    expect(decodeContractError("Error(Contract, #10)")?.name).toBe("BalanceError");
  });
});
