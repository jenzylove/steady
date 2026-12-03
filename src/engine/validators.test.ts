import { describe, expect, it } from "vitest";
import { HEALTH, missedSol, readNetwork, validatorFindings, validatorHealth } from "./validators.js";

const EPOCH = 1104, SLOT = EPOCH * 432_000 + 5000;
const k = (n: number) => `${String(n).padStart(2, "V")}${"1".repeat(42)}`.slice(0, 44);
// Every healthy validator earns 1.5e-4 lamports of reward per staked lamport each epoch, before its fee.
const credits = (rate: number, stake: number) => Array.from({ length: 5 }, (_, i) => [EPOCH - 5 + i, 1e15 + (i + 1) * rate * stake, 1e15 + i * rate * stake]);
const row = (n: number, o: { rate?: number; fee?: number; stake?: number; lastVote?: number } = {}) => {
  const stake = (o.stake ?? 100_000) * 1e9;
  return { votePubkey: k(n), nodePubkey: k(n + 50), activatedStake: stake, commission: o.fee ?? 5, epochCredits: credits(o.rate ?? 1.5e-4, stake), lastVote: o.lastVote ?? SLOT, rootSlot: SLOT };
};

function ctx(current: any[], delinquent: any[] = [], feePaid: Record<string, number> = {}) {
  return {
    heliusRpcUrl: "x", now: () => new Date("2026-12-03T00:00:00Z"),
    fetch: async (_u: string, init: { body: string }) => {
      const { method, params } = JSON.parse(init.body);
      const out = (result: unknown) => ({ ok: true, json: async () => ({ result }) });
      if (method === "getEpochInfo") return out({ epoch: EPOCH, absoluteSlot: SLOT, slotIndex: 5000, slotsInEpoch: 432_000 });
      if (method === "getBlockTime") return out(1_790_000_000 + (params[0] - SLOT) * (1.07 * 86_400 / 432_000));
      if (method === "getSlot") return out(SLOT);
      if (method === "getVoteAccounts") return out({ current, delinquent });
      if (method === "getInflationReward") return out((params[0] as string[]).map((v) => (feePaid[v] !== undefined ? { amount: feePaid[v] } : null)));
      throw new Error(method);
    },
  } as any;
}
const fleet = (...extra: any[]) => [...Array.from({ length: 9 }, (_, i) => row(i + 10)), ...extra];

describe("validator health", () => {
  it("calls a validator that stopped voting offline, with the time since its last vote", async () => {
    const off = row(1, { lastVote: SLOT - 9000 });
    const h = await validatorHealth(ctx(fleet(), [off]), off.votePubkey);
    expect(h.status).toBe("offline");
    expect(h.silentHours).toBeCloseTo(9000 / HEALTH.slotsPerSec / 3600, 3);
  });
  it("reports a fee taken above the one shown, from what its own account was paid", async () => {
    const v = row(1, { fee: 0 });
    const earned = 1.5e-4 * v.activatedStake;
    const h = await validatorHealth(ctx(fleet(v), [], { [v.votePubkey]: earned }), v.votePubkey);
    expect(h.status).toBe("fee_above_shown");
    expect(h.feeChargedPct).toBeCloseTo(100, 6);
  });
  it("calls a validator lagging when its stakers earn under 90% of the median, and fine otherwise", async () => {
    const slow = row(1, { rate: 1.2e-4 }), good = row(2);
    const c = ctx(fleet(slow, good));
    expect((await validatorHealth(c, slow.votePubkey)).status).toBe("lagging");
    const h = await validatorHealth(c, good.votePubkey);
    expect(h.status).toBe("ok");
    expect(h.vsMedian).toBeCloseTo(1, 6);
  });
  it("counts the SOL a stake missed against the median", async () => {
    const slow = row(1, { rate: 1.2e-4, fee: 5 });
    const c = ctx(fleet(slow));
    const net = await readNetwork(c);
    const h = await validatorHealth(c, slow.votePubkey, net);
    expect(missedSol(h, 1000, net)).toBeCloseTo(HEALTH.epochs * (1.5e-4 - 1.2e-4) * 0.95 * 1000, 6);
  });
  it("refuses an address that is not a validator", async () => {
    await expect(validatorHealth(ctx(fleet()), k(99))).rejects.toThrow(/not on Solana's list/);
  });
});

describe("findings for a wallet's stake", () => {
  const stake = (vote: string, amount: number, account: string) => ({ protocol: "native-stake", kind: "stake", account, amount, extra: { voteAccount: vote, state: "active" }, sources: [] });
  it("gives one finding per validator with the total stake, and an unstake fix for the biggest account", async () => {
    const off = row(1, { lastVote: SLOT - 900_000 });
    const r = { positions: [stake(off.votePubkey, 10, "A".repeat(44)), stake(off.votePubkey, 30, "B".repeat(44))], loans: [], gaps: [] } as any;
    const { findings } = await validatorFindings(r, ctx(fleet(), [off]));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: "high", code: "validator_offline", numbers: { stakedSol: 40 } });
    expect(findings[0]!.fix).toMatchObject({ action: "unstake", account: "B".repeat(44), amount: 30 });
  });
  it("offers no fix for a healthy validator, and ignores stake that is already unstaking", async () => {
    const good = row(2);
    const r = { positions: [stake(good.votePubkey, 5, "C".repeat(44)), { ...stake(good.votePubkey, 9, "D".repeat(44)), extra: { voteAccount: good.votePubkey, state: "deactivating" } }], loans: [], gaps: [] } as any;
    const { findings } = await validatorFindings(r, ctx(fleet(good)));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ code: "validator_ok", numbers: { stakedSol: 5 } });
    expect(findings[0]!.fix).toBeUndefined();
  });
});
