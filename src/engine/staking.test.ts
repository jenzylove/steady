import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const quorum = vi.fn();
vi.mock("../telegraph/client.js", () => ({ quorum: (...a: unknown[]) => quorum(...a), minersFor: async () => [{ id: "1" }, { id: "2" }, { id: "3" }] }));

import { decodeStakePool, plannedPct, stakeAnswers, STAKE_POOLS, stakingOpportunities, yearlyPct } from "./staking.js";
import { readPortfolio } from "./portfolio.js";
import { buildStakingRate } from "../ledger/make.js";
import { judge, readOutcome } from "../ledger/settle.js";
import { buildFix } from "../fix/build.js";
import { SOL_MINT } from "./adapters/lib.js";

// Real mainnet accounts of the six pools and their validator list headers, saved by the fixture script on Dec 3 2026 (Lagos).
const fx = JSON.parse(readFileSync(new URL("./__fixtures__/stake-pools.json", import.meta.url), "utf8")) as { epoch: number; pools: Record<string, string>; lists: Record<string, string> };
const buf = (s: string) => Buffer.from(s, "base64");

const APY: Record<string, number> = { JitoSOL: 4.74, JupSOL: 5.11, BNSOL: 4.84, bSOL: 4.84, dSOL: 4.99, hSOL: 5.0 };
function ctx(over: { apy?: Record<string, number>; tripPct?: number } = {}) {
  const apy = { ...APY, ...over.apy };
  const SLOT = fx.epoch * 432_000 + 1000;
  return {
    heliusRpcUrl: "https://rpc.test/?api-key=k", now: () => new Date("2026-12-03T00:00:00Z"),
    fetch: async (u: string, init?: { body?: string }) => {
      const url = String(u);
      const json = (x: unknown) => ({ ok: true, status: 200, json: async () => x, text: async () => JSON.stringify(x) });
      if (url.includes("llama")) return json({ data: STAKE_POOLS.map((p) => ({ chain: "Solana", project: p.project, symbol: p.symbol.toUpperCase(), apy: apy[p.symbol], tvlUsd: 1e8, pool: p.symbol })) });
      if (url.includes("jup.ag")) {
        const q = new URL(url).searchParams;
        const amount = Number(q.get("amount"));
        return json({ outAmount: String(Math.floor(q.get("inputMint") === SOL_MINT ? amount : amount * (1 - (over.tripPct ?? 0.01) / 100))) });
      }
      const { method, params } = JSON.parse(init!.body!) as { method: string; params: any[] };
      if (method === "getEpochInfo") return json({ result: { epoch: fx.epoch, absoluteSlot: SLOT, slotIndex: 1000, slotsInEpoch: 432_000 } });
      if (method === "getBlockTime") return json({ result: 1_790_000_000 + (params[0] - SLOT) * (1.0717 * 86_400 / 432_000) });
      if (method === "getMultipleAccounts") return json({ result: { context: { slot: SLOT }, value: (params[0] as string[]).map((k) => { const d = fx.pools[k] ?? fx.lists[k]; return d ? { data: [d, "base64"], owner: "x", lamports: 1, executable: false } : null; }) } });
      throw new Error(`unexpected ${method}`);
    },
  } as any;
}
const sol = (amount: number) => ({ protocol: "wallet", kind: "token", mint: SOL_MINT, symbol: "SOL", amount, extra: { native: true }, sources: [] });
const lst = (symbol: string, amount: number) => ({ protocol: "lst", kind: "stake", mint: STAKE_POOLS.find((p) => p.symbol === symbol)!.mint, symbol, amount, usd: amount * 100, sources: [] });
const port = (...positions: unknown[]) => ({ positions, loans: [], gaps: [] }) as any;
const agreed = { agreed: true, value: 5.11, costUsd: 0.03, answers: [{ intent: "CRYPTO_YIELD_RATE_GENERAL", ok: true, used: true, role: "answer", result: { supply_apy: 5.11 } }] };
const refused = { agreed: false, costUsd: 0.03, answers: [{ intent: "CRYPTO_YIELD_RATE_GENERAL", ok: true, used: false, role: "answer", result: { supply_apy: 511 }, rejectReason: "implausible 511% a year" }] };

beforeEach(() => { quorum.mockReset(); stakeAnswers.clear(); });

describe("stake pool accounts", () => {
  it("reads all six real pools, with the right token and a rate above 1 SOL", () => {
    for (const p of STAKE_POOLS) {
      const s = decodeStakePool(buf(fx.pools[p.pool]!));
      expect(s.mint).toBe(p.mint);
      expect(s.solPerToken).toBeGreaterThan(1);
      const pct = yearlyPct(s.solPerToken / s.lastSolPerToken - 1, 1, 1.0717);
      expect(pct).toBeGreaterThan(3);
      expect(pct).toBeLessThan(7);
    }
  });
  it("refuses anything that is not a stake pool", () => {
    expect(() => decodeStakePool(Buffer.alloc(611))).toThrow();
    expect(() => decodeStakePool(Buffer.alloc(10, 1))).toThrow();
  });
});

describe("idle SOL", () => {
  it("recommends the best paying pool that is spread out, and keeps SOL for fees", async () => {
    quorum.mockResolvedValue(agreed);
    const o = await stakingOpportunities(port(sol(10)), ctx(), { telegraph: true });
    expect(o.findings).toHaveLength(1);
    const f = o.findings[0]!;
    expect(f.numbers.stakeInto).toBe("JupSOL");
    expect(f.fix).toMatchObject({ action: "swap", mintIn: SOL_MINT, amount: 9.98 });
    expect(Number(f.numbers.validators)).toBeGreaterThanOrEqual(5);
  });
  it("never recommends a one validator pool, even when it pays the most", async () => {
    quorum.mockResolvedValue(agreed);
    const o = await stakingOpportunities(port(sol(10)), ctx({ apy: { dSOL: 6.2, hSOL: 6.2 } }), { telegraph: true });
    expect(["dSOL", "hSOL"]).not.toContain(o.findings[0]!.numbers.stakeInto);
  });
  it("gives no sign button when no Telegraph miner confirms a rate", async () => {
    quorum.mockResolvedValue(refused);
    const o = await stakingOpportunities(port(sol(10)), ctx(), { telegraph: true });
    expect(o.findings).toEqual([]);
    expect(o.gaps.join(" ")).toMatch(/no Telegraph miner confirmed/);
  });
  it("checks each miner answer against what the pool paid on chain", async () => {
    quorum.mockResolvedValue(agreed);
    await stakingOpportunities(port(sol(10)), ctx(), { telegraph: true });
    const { valid, pinned } = quorum.mock.calls[0]![0] as { valid: (v: number) => string | undefined; pinned: string[] };
    expect(valid(511)).toMatch(/implausible/);
    expect(valid(9)).toMatch(/far from/);
    expect(valid(5.1)).toBeUndefined();
    expect(pinned).toEqual(["2", "3"]);
  });
  it("never shows a miner's raw error", async () => {
    quorum.mockResolvedValue({ ...agreed, answers: [...agreed.answers, { intent: "x", ok: false, used: false, error: 'miner "zk" request input "project" violates its declared contract' }, { intent: "x", ok: true, used: false, rejectReason: "field missing", result: {} }] });
    const o = await stakingOpportunities(port(sol(10)), ctx(), { telegraph: true });
    expect(o.findings[0]!.evidence.map((e) => e.rejectReason)).toEqual([undefined, "this miner could not answer the question", "its answer had no rate in it"]);
  });
  it("skips pools that cost too much to leave", async () => {
    quorum.mockResolvedValue(agreed);
    expect((await stakingOpportunities(port(sol(10)), ctx({ tripPct: 2 }), { telegraph: true })).findings).toEqual([]);
  });
  it("leaves out a pool whose published rate disagrees with the chain", async () => {
    quorum.mockResolvedValue(agreed);
    const o = await stakingOpportunities(port(sol(10)), ctx({ apy: { JupSOL: 12 } }), { telegraph: true });
    expect(o.findings[0]!.numbers.stakeInto).not.toBe("JupSOL");
    expect(o.gaps.join(" ")).toMatch(/JupSOL: the chain and the public rate disagree/);
  });
  it("stays quiet and reads nothing for dust", async () => {
    const none = { ...ctx(), fetch: async () => { throw new Error("should not be called"); } };
    expect((await stakingOpportunities(port(sol(0.1)), none, { telegraph: true })).findings).toEqual([]);
  });
  it("buys an answer once for repeat checks", async () => {
    quorum.mockResolvedValue(agreed);
    const c = ctx();
    expect((await stakingOpportunities(port(sol(10)), c, { telegraph: true })).cost).toBe(0.03);
    expect((await stakingOpportunities(port(sol(10)), c, { telegraph: true })).cost).toBe(0);
  });
});

describe("staking tokens already held", () => {
  it("says stay put when the gain is small, with no fix", async () => {
    const o = await stakingOpportunities(port(lst("JitoSOL", 10)), ctx(), { telegraph: true });
    expect(o.findings[0]).toMatchObject({ code: "staked_sol_stay" });
    expect(o.findings[0]!.fix).toBeUndefined();
    expect(quorum).not.toHaveBeenCalled();
  });
  it("suggests a move only when the gain clearly beats the cost", async () => {
    const o = await stakingOpportunities(port(lst("JitoSOL", 10)), ctx({ apy: { JitoSOL: 3.6 } }), { telegraph: true });
    expect(o.findings[0]!.code).toBe("staked_sol_move");
  });
});

describe("net worth", () => {
  it("counts a staking token once", async () => {
    const jito = lst("JitoSOL", 2);
    const r = await readPortfolio("w", {} as any, [
      { id: "wallet", read: async () => port({ ...jito, protocol: "wallet", kind: "token" }, sol(1)) } as any,
      { id: "stake", read: async () => port(jito) } as any,
    ]);
    expect(r.positions.filter((p) => p.mint === jito.mint)).toHaveLength(1);
    expect(r.positions).toHaveLength(2);
  });
});

describe("ledger call", () => {
  it("plans with the lower rate and settles inside or outside its band", () => {
    const p = buildStakingRate({ symbol: "JitoSOL", mint: "m", pool: "Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb", solPerToken: 1.3, poolEpoch: 1103, chainPct: 4.9, publicPct: 4.7 }, 1.07, new Date("2026-12-03T00:00:00Z"));
    expect(p.steady.value).toBe(plannedPct({ chainPct: 4.9, publicPct: 4.7 }));
    expect(p.settleAt).toBe("2026-12-06T00:00:00.000Z");
    expect(judge(p, 4.8)).toBe(true);
    expect(judge(p, 2)).toBe(false);
  });
  it("settles from the pool account, and waits when no epoch has finished", async () => {
    const meta = STAKE_POOLS[0], now = decodeStakePool(buf(fx.pools[meta.pool]!));
    const make = (solPerToken: number, poolEpoch: number) => buildStakingRate({ ...meta, solPerToken, poolEpoch, chainPct: 4.7, publicPct: 4.7 }, 1.07, new Date());
    const out = await readOutcome(ctx(), make(now.lastSolPerToken, now.epoch - 1));
    expect(out.value).toBeCloseTo(yearlyPct(now.solPerToken / now.lastSolPerToken - 1, 1, 1.07), 6);
    await expect(readOutcome(ctx(), make(now.solPerToken, now.epoch))).rejects.toThrow(/left open/);
  });
});

describe("the swap you sign", () => {
  it("is not prepared when it would lose value against the pool", async () => {
    const base = ctx();
    const c = { ...base, fetch: async (u: string, i?: { body?: string }) => {
      if (String(u).includes("/quote")) return { ok: true, json: async () => ({ outAmount: "500000000", otherAmountThreshold: "490000000" }) };
      if (i?.body?.includes("getTokenSupply")) return { ok: true, json: async () => ({ result: { value: { decimals: 9 } } }) };
      return base.fetch(u, i);
    } } as any;
    const b = await buildFix(c, "w", { action: "swap", protocol: "jupiter", mintIn: SOL_MINT, mintOut: STAKE_POOLS[0].mint, amount: 1, reason: "" }, []);
    expect(b.transaction).toBeUndefined();
    expect(b.unsupported).toMatch(/will not prepare it/);
  });
});
