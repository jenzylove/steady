import { describe, expect, it } from "vitest";
import { classifyReserve, planDollars, type CoinView, type Holding } from "./stablecoins.js";

const coin = (symbol: string, o: Partial<CoinView> = {}): CoinView => ({ symbol, issuer: symbol, mint: `${symbol}-mint`, backing: "matches_supply", price: 1, ...o });
const hold = (symbol: string, wallet: number, lent = 0): Holding => ({ symbol, mint: `${symbol}-mint`, wallet, lent, lentIn: lent ? ["kamino"] : [] });
const cheap = () => 0.01;

describe("where your dollars should sit", () => {
  it("suggests nothing when every coin holds its dollar, and protects the biggest one in the wallet", () => {
    const p = planDollars([hold("USDC", 500), hold("USDT", 900, 100)], [coin("USDC"), coin("USDT", { backing: "covered" })], cheap);
    expect(p).toMatchObject({ total: 1500, atRisk: [], protect: "USDT" });
    expect(p.move).toBeUndefined();
  });
  it("never moves money only because a reserve report could not be found", () => {
    const p = planDollars([hold("PYUSD", 600)], [coin("PYUSD", { backing: "unknown" }), coin("USDC")], cheap);
    expect(p.atRisk).toEqual([]);
    expect(p.move).toBeUndefined();
  });
  it("moves a coin that lost its peg into one that is holding, and says why", () => {
    const p = planDollars([hold("USDT", 600.555)], [coin("USDT", { price: 0.98 }), coin("USDC"), coin("PYUSD", { backing: "unknown" })], cheap);
    expect(p.move).toMatchObject({ from: "USDT", to: "USDC", amount: 600.55 });
    expect(p.move!.why).toMatch(/0\.9800/);
  });
  it("moves a coin whose reserves are clearly short", () => {
    const p = planDollars([hold("USDT", 50)], [coin("USDT", { backing: "short" }), coin("USDC")], cheap);
    expect(p.move?.to).toBe("USDC");
  });
  it("does not suggest a move that costs more than the coin has lost, and never one for coins lent out", () => {
    expect(planDollars([hold("USDT", 600)], [coin("USDT", { price: 0.993 }), coin("USDC")], () => 3).move).toBeUndefined();
    const lentOnly = planDollars([hold("USDT", 0, 600)], [coin("USDT", { price: 0.98 }), coin("USDC")], cheap);
    expect(lentOnly.atRisk).toHaveLength(1);
    expect(lentOnly.move).toBeUndefined();
  });
  it("never moves into a coin that is itself off its peg", () => {
    expect(planDollars([hold("USDT", 600)], [coin("USDT", { price: 0.97 }), coin("USDC", { price: 0.99 })], cheap).move).toBeUndefined();
  });
});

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
