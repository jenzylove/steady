import { describe, expect, it } from "vitest";
import { classifyReserve } from "./stablecoins.js";

const SUPPLY = 171_771_288_096;

describe("sorting a reserve answer", () => {
  it("counts a figure that names the issuer's own report", () => {
    expect(classifyReserve({ attested_reserve: 178_144_928_859, source: "Tether transparency report (https://app.tether.to/transparency.json)" }, SUPPLY, "Tether")).toMatchObject({ kind: "issuer_report" });
  });
  it("scales back a figure given in raw 6 decimal units", () => {
    const r = classifyReserve({ attested_reserve: 178_144_928_859_446_200, source: "Tether transparency report" }, SUPPLY, "Tether");
    expect(r.kind).toBe("issuer_report");
    expect(r.valueUsd).toBeCloseTo(178_144_928_859, -3);
  });
  it("sets aside the supply restated as reserves", () => {
    expect(classifyReserve({ attested_reserve: SUPPLY * 1.001, source: "x" }, SUPPLY, "Tether").kind).toBe("supply_restated");
    expect(classifyReserve({ attested_reserve: 178e9, source: "defillama-stablecoins" }, SUPPLY, "Tether").kind).toBe("supply_restated");
  });
  it("rejects empty, impossible or unsourced figures", () => {
    expect(classifyReserve({ attested_reserve: null }, SUPPLY, "Tether").kind).toBe("rejected");
    expect(classifyReserve({ attested_reserve: 5e9, source: "Tether transparency" }, SUPPLY, "Tether").kind).toBe("rejected");
    expect(classifyReserve({ attested_reserve: 178e9 }, SUPPLY, "Tether").kind).toBe("rejected");
  });
});
