import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { endFlash, healthMetas, jup, startFlash } from "./marginfi.js";
import { guardHealth, rescueSize } from "../guard/guard.js";
import type { LoanAccount } from "../engine/types.js";

const key = (n: number) => new PublicKey(Buffer.alloc(32, n)).toBase58();
const owner = new PublicKey(key(9));
const loan = (over: Partial<LoanAccount> = {}): LoanAccount => ({
  protocol: "marginfi", account: key(1), sources: [],
  collaterals: [{ mint: key(2), symbol: "SOL", amount: 10, usd: 1000, factor: 0.8 }],
  borrows: [{ mint: key(3), symbol: "USDC", amount: 600, usd: 600, factor: 1 }], ...over,
});

describe("marginfi flash loan instructions", () => {
  it("points the opening step at the closing one", () => {
    const ix = startFlash(key(1), owner, 10);
    expect(ix.data.readBigUInt64LE(8)).toBe(10n);
    expect(ix.keys[1]).toMatchObject({ isSigner: true });
  });
  it("puts the group second when closing, as the live program expects", () => {
    const ix = endFlash(key(1), key(2), owner, []);
    expect(ix.keys.map((k) => k.pubkey.toBase58())).toEqual([key(1), key(2), owner.toBase58()]);
    expect(ix.keys.map((k) => k.isSigner)).toEqual([false, false, true]);
  });
  it("lists every bank with its price accounts in order, and refuses when one is missing", () => {
    const banks = new Map([[key(4), { address: key(4), oracleAccounts: [key(5)] }], [key(6), { address: key(6), oracleAccounts: [] }]]) as any;
    expect(healthMetas([{ bank: key(4) }, { bank: key(6) }], banks).map((k) => k.pubkey.toBase58())).toEqual([key(4), key(5), key(6)]);
    expect(() => healthMetas([{ bank: key(7) }], banks)).toThrow();
  });
});

describe("guard on a marginfi loan", () => {
  it("acts only on the health marginfi computes fresh, never on its stored prices", () => {
    expect(guardHealth(loan({ protocolReported: { healthFactor: 1.21 } }))).toBe(1.21);
    expect(() => guardHealth(loan())).toThrow(/fresh health/);
    expect(guardHealth(loan({ protocol: "kamino" }))).toBeCloseTo(800 / 600, 4);
  });
  it("sizes the fall from the fresh health it is given", () => {
    expect(rescueSize(loan(), 1.1, 1.35, 1.25).atDropPct).toBeCloseTo(1 - 1.1 / 1.25 + 0.04, 6);
  });
});

describe("a busy swap service", () => {
  it("is retried, and never reported as a missing route", async () => {
    let n = 0;
    const ctx = { fetch: async () => (++n < 3 ? new Response("slow down", { status: 429 }) : new Response(JSON.stringify({ outAmount: "5" }), { status: 200 })) } as any;
    expect(await jup(ctx, "/quote", undefined, 1)).toEqual({ outAmount: "5" });
    const down = { fetch: async () => new Response("no", { status: 429 }) } as any;
    await expect(jup(down, "/quote", undefined, 1)).rejects.toThrow(/busy/);
  });
});
