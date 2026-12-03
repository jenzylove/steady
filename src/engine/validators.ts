// Validator health for Solana stakers: offline, missing votes, earning less than the network, or charging more than it
// shows. Every number comes from Solana's own vote accounts and reward records. Nothing here names a cause it did not see.
import type { AdapterContext, AdapterResult, Source } from "./types.js";
import type { Finding } from "./advice/types.js";
import { chainSource, rpc } from "./adapters/lib.js";
import { readEpoch } from "./staking.js";

interface VoteRow { votePubkey: string; nodePubkey: string; activatedStake: number; commission: number; inflationRewardsCommissionBps?: number; epochCredits: [number, number, number][]; lastVote: number; rootSlot: number }

export const HEALTH = {
  /** Epochs compared; Solana keeps five on each vote account. */
  epochs: 4,
  /** Earning below this share of the network median, on average, counts as lagging. */
  lagging: 0.9,
  /** A fee charged this many points above the one shown is reported. */
  feeGapPts: 0.5,
  /** Only validators with this much stake set the median, so tiny ones cannot skew it. */
  medianMinStake: 1_000,
  /** Slots per second, to turn a vote gap into time. */
  slotsPerSec: 2.5,
} as const;

export interface EpochEarn { epoch: number; perSol: number }
export interface ValidatorHealth {
  vote: string;
  offline: boolean;
  /** How long since its last vote, in hours. */
  silentHours: number;
  stakeSol: number;
  feeShownPct: number;
  /** What it actually took from rewards last epoch, when the reward went to its vote account. */
  feeChargedPct?: number | undefined;
  /** Net rewards per staked SOL per epoch, newest last. */
  earned: EpochEarn[];
  /** Its average net rewards as a share of the network median over the same epochs (1 = median). */
  vsMedian: number;
  status: "offline" | "fee_above_shown" | "lagging" | "ok";
  source: Source;
}

export interface Network { epoch: number; epochDays: number; tip: number; median: Map<number, number>; rows: Map<string, VoteRow & { offline: boolean }>; slot: number }

const netRate = (r: VoteRow, epoch: number, fee: number): number | undefined => {
  const c = r.epochCredits.find((x) => x[0] === epoch);
  return c ? ((c[1] - c[2]) * (1 - fee)) / r.activatedStake : undefined;
};
const shownFee = (r: VoteRow) => (r.inflationRewardsCommissionBps ?? r.commission * 100) / 10_000;
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)]! : 0; };

/** One read of every validator, and the network's median net reward per staked SOL for each recent epoch. */
export async function readNetwork(ctx: AdapterContext): Promise<Network> {
  const [ep, va, tip] = await Promise.all([
    readEpoch(ctx),
    rpc<{ current: VoteRow[]; delinquent: VoteRow[] }>(ctx, "getVoteAccounts", []),
    rpc<number>(ctx, "getSlot", []),
  ]);
  const rows = new Map<string, VoteRow & { offline: boolean }>();
  for (const r of va.result.current) rows.set(r.votePubkey, { ...r, offline: false });
  for (const r of va.result.delinquent) rows.set(r.votePubkey, { ...r, offline: true });
  const big = [...rows.values()].filter((r) => r.activatedStake >= HEALTH.medianMinStake * 1e9);
  const med = new Map<number, number>();
  for (let e = ep.epoch - HEALTH.epochs; e < ep.epoch; e++) med.set(e, median(big.map((r) => netRate(r, e, shownFee(r))).filter((x): x is number => x !== undefined && x > 0)));
  return { epoch: ep.epoch, epochDays: ep.days, tip: tip.result, median: med, rows, slot: va.slot };
}

/** Health of one validator against the network. Pass the network read so many stakes share one read. */
/** feeTaken: the vote account's reward last epoch in lamports, when already read for many validators at once. */
export async function validatorHealth(ctx: AdapterContext, vote: string, net?: Network, feeTaken?: number | null): Promise<ValidatorHealth> {
  const n = net ?? (await readNetwork(ctx));
  const r = n.rows.get(vote);
  if (!r) throw new Error("this validator is not on Solana's list of validators right now");
  const fee = shownFee(r);
  const last = n.epoch - 1;
  // Since the fee left Solana's reward records, the vote account's reward over the epoch's earned credits is the fee it took.
  let feeCharged: number | undefined;
  const c = r.epochCredits.find((x) => x[0] === last);
  if (c && c[1] > c[2]) {
    const amount = feeTaken !== undefined ? feeTaken : await rpc<({ amount: number } | null)[]>(ctx, "getInflationReward", [[vote], { epoch: last }]).then((x) => x.result[0]?.amount ?? null).catch(() => null);
    if (amount && amount > 0) feeCharged = (amount / (c[1] - c[2])) * 100;
  }
  const charged = feeCharged !== undefined ? feeCharged / 100 : fee;
  const earned: EpochEarn[] = [];
  const shares: number[] = [];
  for (let e = n.epoch - HEALTH.epochs; e < n.epoch; e++) {
    const m = n.median.get(e) ?? 0;
    const v = netRate(r, e, e === last ? charged : fee) ?? 0;
    earned.push({ epoch: e, perSol: v });
    if (m > 0) shares.push(v / m);
  }
  const vsMedian = shares.length ? shares.reduce((a, b) => a + b, 0) / shares.length : 0;
  const status = r.offline ? "offline" : feeCharged !== undefined && feeCharged - fee * 100 > HEALTH.feeGapPts ? "fee_above_shown" : vsMedian < HEALTH.lagging ? "lagging" : "ok";
  return {
    vote, offline: r.offline, silentHours: Math.max(0, (n.tip - r.lastVote) / HEALTH.slotsPerSec / 3600), stakeSol: r.activatedStake / 1e9,
    feeShownPct: fee * 100, ...(feeCharged !== undefined ? { feeChargedPct: feeCharged } : {}), earned, vsMedian, status,
    source: chainSource(ctx, `getVoteAccounts and getInflationReward(${vote})`, n.slot),
  };
}

/** SOL a stake missed against the network median over the compared epochs (0 when it did as well or better). */
export function missedSol(h: ValidatorHealth, stakeSol: number, net: Network): number {
  let missed = 0;
  for (const x of h.earned) missed += Math.max(0, (net.median.get(x.epoch) ?? 0) - x.perSol) * stakeSol;
  return missed;
}

const r2 = (x: number) => Math.round(x * 100) / 100;
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const short = (k: string) => `${k.slice(0, 4)}…${k.slice(-4)}`;
const hours = (h: number) => (h >= 48 ? `${Math.round(h / 24)} days` : `${Math.max(1, Math.round(h))} hours`);

/** Vote account rewards of last epoch for many validators, 100 per call. */
async function feesTaken(ctx: AdapterContext, votes: string[], epoch: number): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  for (let i = 0; i < votes.length; i += 100) {
    const part = votes.slice(i, i + 100);
    const r = await rpc<({ amount: number } | null)[]>(ctx, "getInflationReward", [part, { epoch }]).then((x) => x.result).catch(() => part.map(() => null));
    part.forEach((v, k) => out.set(v, r[k]?.amount ?? null));
  }
  return out;
}

/** One finding per validator the wallet stakes with: how it is doing, what it cost, and the way out. */
export async function validatorFindings(r: AdapterResult, ctx: AdapterContext): Promise<{ findings: Finding[]; gaps: string[] }> {
  const stakes = r.positions.filter((p) => p.protocol === "native-stake" && p.extra?.voteAccount && (p.extra?.state === "active" || p.extra?.state === "activating") && p.amount > 0);
  if (!stakes.length) return { findings: [], gaps: [] };
  const byVote = new Map<string, typeof stakes>();
  for (const p of stakes) { const v = String(p.extra!.voteAccount); byVote.set(v, [...(byVote.get(v) ?? []), p]); }
  const net = await readNetwork(ctx);
  const fees = await feesTaken(ctx, [...byVote.keys()], net.epoch - 1);
  const findings: Finding[] = [];
  const gaps: string[] = [];
  let fine = 0, fineSol = 0;
  for (const [vote, ps] of byVote) {
    let h: ValidatorHealth;
    try { h = await validatorHealth(ctx, vote, net, fees.get(vote) ?? null); } catch { gaps.push(`validator ${short(vote)}: not found in Solana's validator list right now`); continue; }
    const sol = ps.reduce((t, p) => t + p.amount, 0);
    if (h.status === "ok" && byVote.size > 6) { fine++; fineSol += sol; continue; }
    const lost = missedSol(h, sol, net);
    const days = Math.round(HEALTH.epochs * net.epochDays);
    const biggest = [...ps].sort((a, b) => b.amount - a.amount)[0]!;
    const many = ps.length > 1 ? ` (${ps.length} stake accounts)` : "";
    const title =
      h.status === "offline" ? `The validator holding ${r2(sol)} SOL of yours${many} is offline. It last voted ${hours(h.silentHours)} ago, so this stake earns nothing`
      : h.status === "fee_above_shown" ? `Your validator shows a ${r2(h.feeShownPct)}% fee but took ${r2(h.feeChargedPct!)}% of rewards last epoch`
      : h.status === "lagging" ? `Your validator earned ${Math.round((1 - h.vsMedian) * 100)}% less than the network median over the last ${days} days`
      : `Your validator is doing fine: it earned ${Math.round(h.vsMedian * 100)}% of the network median over the last ${days} days`;
    findings.push({
      id: `${h.status === "ok" ? "opportunity" : "risk"}:validator_${h.status}:${vote}`, kind: h.status === "ok" ? "opportunity" : "risk", code: h.status === "ok" ? "validator_ok" : `validator_${h.status}`,
      severity: h.status === "offline" ? "high" : h.status === "ok" ? "info" : "medium",
      title,
      numbers: {
        validator: vote, stakedSol: r2(sol), vsNetworkPct: Math.round(h.vsMedian * 100), feeShownPct: r2(h.feeShownPct),
        ...(h.feeChargedPct !== undefined ? { feeChargedPct: r2(h.feeChargedPct) } : {}),
        ...(lost > 0 && h.status !== "ok" ? { missedSol: r4(lost), missedOver: `${days} days` } : {}),
        ...(h.offline ? { lastVote: `${hours(h.silentHours)} ago` } : {}),
      },
      sources: [...biggest.sources, h.source], evidence: [],
      ...(h.status === "ok" ? {} : { fix: { action: "unstake" as const, protocol: "native-stake", account: biggest.account!, amount: r2(biggest.amount),
        reason: `Unstake ${r2(biggest.amount)} SOL${ps.length > 1 ? `, the largest of these ${ps.length} accounts` : ""}. It takes about 2 days, then you can stake with a healthy validator` } }),
    });
  }
  if (fine) findings.push({ id: "opportunity:validator_ok:many", kind: "opportunity", code: "validator_ok", severity: "info", title: `${fine} more of your validators are doing fine, holding ${r2(fineSol)} SOL`, numbers: { validatorsFine: fine, stakedSol: r2(fineSol) }, sources: [], evidence: [] });
  return { findings, gaps };
}
