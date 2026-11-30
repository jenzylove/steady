import { describe, expect, it } from "vitest";
import { decideDepeg, tickDepeg, type DepegGuard } from "./depeg.js";
import type { AdapterContext } from "../engine/types.js";

const ctx = { heliusRpcUrl: "http://x", fetch: (async () => { throw new Error("no network in tests"); }) as unknown as typeof fetch, now: () => new Date() } as AdapterContext;
const quote = (value: number | undefined, agreed: boolean) => async () => ({
  intent: "CRYPTO_PRICE_USD", agreed, value, costUsd: 0.03,
  answers: [1, 2, 3].map((i) => ({ used: agreed, signalHash: `0xsig${i}`, value })) as never,
});
const armed = (line = 0.98): DepegGuard => ({
  kind: "depeg", wallet: "W", symbol: "USDT", mint: "M", amount: 10, outSymbol: "USDC", outMint: "O", line, floor: 0.9,
  nonceAccount: "N", nonceValue: "V", preparedMessage: "h", summary: "", signedTx: "AQ==", status: "armed", createdAt: "2026-11-30T00:00:00Z",
  lastSimAt: new Date().toISOString(), events: [],
});
const deps = (free: number | undefined, q: ReturnType<typeof quote>, sent: string[] = []) => ({
  free: async () => free, ask: q as never, simulate: async () => ({ ok: true }),
  send: async (tx: string) => { sent.push(tx); return "SIG"; }, confirm: async () => true,
});

describe("depeg guard", () => {
  it("fires only when all three miners agree the price is at or below the line", async () => {
    expect((await decideDepeg("USDT", 0.98, quote(0.975, true) as never)).fire).toBe(true);
    expect((await decideDepeg("USDT", 0.98, quote(0.985, true) as never)).fire).toBe(false);
    expect((await decideDepeg("USDT", 0.98, quote(0.9, false) as never)).fire).toBe(false); // miners disagree: never fire
  });

  it("sends the signed swap when the miners agree, and records their signals", async () => {
    const g = armed(), sent: string[] = [];
    await tickDepeg(ctx, [g], deps(0.976, quote(0.975, true), sent));
    expect(g.status).toBe("fired");
    expect(sent).toEqual(["AQ=="]);
    expect(g.events.at(-1)?.note).toContain("0xsig1");
  });

  it("does not pay for miners while the free price is far from the line", async () => {
    const g = armed(); let asked = 0;
    await tickDepeg(ctx, [g], deps(1.0, (async () => { asked++; return quote(1, true)(); }) as never));
    expect(asked).toBe(0);
    expect(g.status).toBe("armed");
  });

  it("does not fire when the free price dips but the miners do not agree", async () => {
    const g = armed();
    await tickDepeg(ctx, [g], deps(0.97, quote(0.97, false)));
    expect(g.status).toBe("armed");
    expect(g.lastCheck?.agreed).toBe(false);
  });

  it("a test fire above $1 goes out once the miners agree on the price", async () => {
    const g = armed(1.003);
    await tickDepeg(ctx, [g], deps(1.0, quote(0.9998, true)));
    expect(g.status).toBe("fired");
  });
});
