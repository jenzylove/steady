import { describe, expect, it } from "vitest";
import type { FixSpec } from "../engine/advice/types.js";
import { withinRecommended } from "./recommend.js";

const SOL = "So11111111111111111111111111111111111111112", JITO = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", JUP = "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v";
const rec: FixSpec = {
  action: "swap", protocol: "jupiter", mintIn: SOL, mintOut: JITO, amount: 0.65, min: 0.2, max: 0.65, reason: "Stake as much as you like",
  choices: [{ mint: JITO, symbol: "JitoSOL" }, { mint: JUP, symbol: "JupSOL" }],
};

describe("a fix the person adjusted", () => {
  it("accepts any amount in the range and any pool offered", () => {
    expect(withinRecommended(rec, rec)).toBe(true);
    expect(withinRecommended(rec, { ...rec, amount: 0.3 })).toBe(true);
    expect(withinRecommended(rec, { ...rec, amount: 0.2, mintOut: JUP })).toBe(true);
  });
  it("refuses anything Steady did not offer", () => {
    expect(withinRecommended(rec, { ...rec, amount: 0.66 })).toBe(false); // more than is idle
    expect(withinRecommended(rec, { ...rec, amount: 0.1 })).toBe(false); // under the minimum
    expect(withinRecommended(rec, { ...rec, mintOut: "Dso1bDeDjCQxTrWHqUUi63oBvV7Mdm6WaobLbQ7gnPQ" })).toBe(false); // a pool not in the choices
    expect(withinRecommended(rec, { ...rec, reason: "something else" })).toBe(false); // words in a signed memo stay Steady's
    expect(withinRecommended(rec, { ...rec, max: 100, amount: 50 })).toBe(false); // the range itself cannot be widened
  });
  it("keeps a fixed fix fixed", () => {
    const fixed: FixSpec = { action: "repay", protocol: "kamino", account: "x", mintIn: SOL, amount: 1, reason: "Repay" };
    expect(withinRecommended(fixed, fixed)).toBe(true);
    expect(withinRecommended(fixed, { ...fixed, amount: 2 })).toBe(false);
  });
});
