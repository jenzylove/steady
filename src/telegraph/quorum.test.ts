import { beforeEach, describe, expect, it, vi } from "vitest";

// Each fake miner answers with its own id; the payment wrapper is replaced by a plain function.
const calls: string[] = [];
let book: Record<string, { price?: number; as?: string }> = {};
vi.mock("@x402/fetch", () => ({
  wrapFetchWithPaymentFromConfig: () => async (url: string) => {
    const id = /\/ask\/(.+)$/.exec(String(url))?.[1] ?? "routed";
    calls.push(id);
    const m = book[id];
    if (m?.price === undefined) return new Response(JSON.stringify({ error: "down" }), { status: 500 });
    return new Response(JSON.stringify({ miner_id: m.as ?? id, result: { price_usd: m.price }, cost_usd: 0.01, signal_hash: `0x${id}` }), { status: 200 });
  },
}));
process.env.TELEGRAPH_PAYER_KEY = `0x${"11".repeat(32)}`;
delete process.env.TELEGRAPH_SETTLE;
const { onePerHost, quorum } = await import("./client.js");

const opts = { intent: "CRYPTO_PRICE_USD", params: { symbol: "USDC" }, extract: (r: Record<string, unknown>) => r.price_usd as number, same: (a: number, b: number) => Math.abs(a - b) < 0.01, need: 3 };
const M = (id: string, host: string) => ({ id, slug: id, name: id, host });
beforeEach(() => { calls.length = 0; });

describe("three different miners", () => {
  it("does not agree when one miner answers twice (the Nov 30 2026 mistake)", async () => {
    book = { routed: { price: 1, as: "bitstamp" }, bitstamp: { price: 1 }, coinbase: { price: 1 } };
    const q = await quorum<number>({ ...opts, pinned: ["bitstamp", "coinbase"] });
    expect(q.agreed).toBe(false);
    expect(q.answers.filter((a) => a.used)).toHaveLength(2);
    expect(q.answers.map((a) => a.rejectReason)).toContain("the same miner already answered");
  });
  it("counts one miner per server", () => {
    expect(onePerHost([M("a", "x.com"), M("b", "x.com"), M("c", "y.com"), { id: "d", slug: "d", name: "d" }]).map((m) => m.id)).toEqual(["a", "c"]);
  });
  it("asks a spare when a miner fails, and never the routed miner", async () => {
    book = { a: { price: 1 }, c: { price: 1 }, d: { price: 1 } };
    const q = await quorum<number>({ ...opts, separate: [M("a", "1"), M("b", "2"), M("c", "3"), M("d", "4")] });
    expect(q.agreed).toBe(true);
    expect(calls).toEqual(["a", "b", "c", "d"]);
    expect(new Set(q.answers.filter((a) => a.used).map((a) => a.minerId)).size).toBe(3);
  });
  it("refuses to agree with fewer than three, or when one disagrees", async () => {
    book = { a: { price: 1 }, b: { price: 1 } };
    expect((await quorum<number>({ ...opts, separate: [M("a", "1"), M("b", "2")] })).agreed).toBe(false);
    book = { a: { price: 1 }, b: { price: 1 }, c: { price: 0.8 } };
    expect((await quorum<number>({ ...opts, separate: [M("a", "1"), M("b", "2"), M("c", "3")] })).agreed).toBe(false);
  });
});
