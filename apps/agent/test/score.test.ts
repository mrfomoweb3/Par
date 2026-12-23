import { describe, expect, it } from "vitest";
import { PegHistory } from "../src/score.js";

describe("PegHistory", () => {
  it("returns the reading closest to 60s ago, and nothing younger than 30s", () => {
    const h = new PegHistory();
    h.record("x", 100, 5);
    h.record("x", 140, 20);
    h.record("x", 155, 30);
    expect(h.ago60("x", 160)).toBe(5);
    expect(h.ago60("x", 120)).toBeNull();
  });
});
