import { describe, expect, it } from "vitest";
import { applySellableValues } from "./sellable.js";
import { holdingFindings, totalUsd } from "../advice/rules.js";
import type { Position } from "../types.js";

const pos = (mint: string, symbol: string, usd: number): Position => ({
  protocol: "wallet", kind: "token", mint, symbol, amount: 1000, usd, extra: { decimals: 6 }, sources: [{ kind: "chain", ref: "x", fetchedAt: "2026-11-30T00:00:00Z" }],
});
const ctxWith = (fn: (url: string) => Response | Promise<Response>) =>
  ({ heliusRpcUrl: "", now: () => new Date("2026-11-30T00:00:00Z"), fetch: (async (u: string) => fn(String(u))) as unknown as typeof fetch });
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const SPDR = "SPDRmintxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";

describe("sellable value", () => {
  it("values an illiquid token at its sell quote and flags the gap", async () => {
    const calls: string[] = [];
    const ctx = ctxWith((u) => { calls.push(u); return new Response(JSON.stringify({ outAmount: "1200000000" }), { status: 200 }); });
    const positions = [pos(SPDR, "SPDR", 881_509), pos(JUP, "JUP", 50_000), pos("small", "TINY", 500)];
    const gaps: string[] = [];
    await applySellableValues(positions, ctx, gaps);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("lite-api.jup.ag/swap/v1/quote");
    expect(calls[0]).toContain("amount=1000000000");
    expect(positions[0]!.usd).toBe(1200);
    expect(positions[0]!.extra).toMatchObject({ faceUsd: 881_509, sellableUsd: 1200 });
    expect(positions[1]!.usd).toBe(50_000);
    expect(totalUsd({ positions, loans: [], gaps })).toBe(51_700);
    const f = holdingFindings(positions);
    expect(f.find((x) => x.code === "illiquid")!.title).toBe("SPDR is priced at $881,509 but only about $1,200 can be sold right now, so Steady counts it at that");
    expect(f.some((x) => x.code === "concentration" && x.title.includes("SPDR"))).toBe(false);
  });

  it("counts a token with no route as zero", async () => {
    const ctx = ctxWith(() => new Response(JSON.stringify({ errorCode: "COULD_NOT_FIND_ANY_ROUTE" }), { status: 400 }));
    const positions = [pos(SPDR, "SPDR", 20_000)];
    await applySellableValues(positions, ctx, []);
    expect(positions[0]!.usd).toBe(0);
    expect(positions[0]!.extra).toMatchObject({ faceUsd: 20_000, sellableUsd: 0 });
  });

  it("keeps the quoted price and says so when the quote cannot be checked", async () => {
    const ctx = ctxWith(() => { throw new Error("timeout"); });
    const positions = [pos(SPDR, "SPDR", 20_000)];
    const gaps: string[] = [];
    await applySellableValues(positions, ctx, gaps);
    expect(positions[0]!.usd).toBe(20_000);
    expect(gaps[0]).toContain("Could not check whether SPDR");
  });

  it("checks at most five tokens", async () => {
    let n = 0;
    const ctx = ctxWith(() => { n++; return new Response(JSON.stringify({ outAmount: "1" }), { status: 200 }); });
    const positions = Array.from({ length: 8 }, (_, i) => pos(`m${i}`, `T${i}`, 5000 + i));
    await applySellableValues(positions, ctx, []);
    expect(n).toBe(5);
  });
});
