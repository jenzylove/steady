// Where to stake SOL: what each staking pool really paid (from its own on chain exchange rate), what it costs to get in
// and out at this size, and how many validators it spreads over. A pool that cannot be read is left out, never estimated.
import type { AdapterContext, AdapterResult, Source } from "./types.js";
import type { Evidence, Finding } from "./advice/types.js";
import { apiSource, chainSource, getMultiple, pk, rpc, SOL_MINT, u64 } from "./adapters/lib.js";
import { minersFor, quorum, type QuorumResult } from "../telegraph/client.js";

export const STAKE_POOLS = [
  { symbol: "JitoSOL", project: "jito-liquid-staking", mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", pool: "Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb" },
  { symbol: "JupSOL", project: "jupiter-staked-sol", mint: "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v", pool: "8VpRhuxa7sUUepdY3kQiTmX9rS5vx4WgaXiAnXq4KCtr" },
  { symbol: "BNSOL", project: "binance-staked-sol", mint: "BNso1VUJnh4zcfpZa6986Ea66P6TCp59hvtNJ8b1X85", pool: "Hr9pzexrBge3vgmBNRR8u42CNQgBXdHm4UkUN2DH4a7r" },
  { symbol: "bSOL", project: "blazestake", mint: "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", pool: "stk9ApL5HeVAwPLr3TLhDXdZS8ptVu7zp6ov8HFDuMi" },
  { symbol: "dSOL", project: "drift-staked-sol", mint: "Dso1bDeDjCQxTrWHqUUi63oBvV7Mdm6WaobLbQ7gnPQ", pool: "9mhGNSPArRMHpLDMSmxAvuoizBqtBGqYdT8WGuqgxNdn" },
  { symbol: "hSOL", project: "helius-staked-sol", mint: "he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A", pool: "3wK2g8ZdzAH8FJ7PKr2RcvGh7V9VYson5hrVsJM5Lmws" },
] as const;

/** P2P.org's main Solana validator. The vote account is published on https://p2p.org/networks/solana and names itself P2P.org on chain. */
export const P2P_VALIDATOR = { name: "P2P.org", vote: "FKsC411dik9ktS6xPADxs4Fk2SCENvAiuccQHLAPndvk", page: "https://p2p.org/networks/solana" } as const;

export interface ValidatorRate { feePct: number; stakeSol: number; paidPct: number; source: Source }
/** What the validator's stakers earned last epoch, after its fee and before tips. Throws when it is offline or cannot be read. */
export async function readValidator(ctx: AdapterContext, vote: string, ep: { epoch: number; days: number }): Promise<ValidatorRate> {
  const { result, slot } = await rpc<{ current: { votePubkey: string; activatedStake: number; commission: number; inflationRewardsCommissionBps?: number; epochCredits: [number, number, number][] }[] }>(ctx, "getVoteAccounts", [{ votePubkey: vote }]);
  const v = result.current.find((x) => x.votePubkey === vote);
  if (!v || !(v.activatedStake > 0)) throw new Error("validator is offline or not found");
  // Since the fee left the reward records, an epoch's credits are the rewards it earned in lamports (checked on Dec 2 2026: fee paid over credits matched the shown fee on 630 of 632 validators).
  const c = v.epochCredits.find((x) => x[0] === ep.epoch - 1);
  if (!c || c[1] <= c[2]) throw new Error("no finished epoch to read");
  const fee = (v.inflationRewardsCommissionBps ?? v.commission * 100) / 10_000;
  return { feePct: fee * 100, stakeSol: v.activatedStake / 1e9, paidPct: yearlyPct(((c[1] - c[2]) * (1 - fee)) / v.activatedStake, 1, ep.days), source: chainSource(ctx, `getVoteAccounts(${vote})`, slot) };
}

/** minDirect: Solana refuses to delegate less than 1 SOL to a validator (seen in simulation, Dec 3 2026); the rest covers the account deposit. */
export const STAKING = { minStake: 0.2, minDirect: 1.01, keepForFees: 0.02, minValidators: 5, maxRoundTripPct: 0.5, maxGapPct: 1.5, minGainToMovePct: 0.5, tries: 3 } as const;
const LLAMA_POOLS = "https://yields.llama.fi/pools";
const JUP_QUOTE = "https://lite-api.jup.ag/swap/v1/quote";

export interface PoolState {
  mint: string; validatorList: string; solPerToken: number; lastSolPerToken: number; epoch: number;
  /** For a direct SOL deposit: the pool's reserve, fee account and token program, who may deposit SOL (null: anyone), and the deposit fee. */
  reserve: string; managerFee: string; tokenProgram: string; solDepositAuthority: string | null; solDepositFeePct: number;
}

/** SPL stake pool account (also used by the Sanctum pools). Optional fields before the last epoch totals are skipped by their tag. */
export function decodeStakePool(d: Buffer): PoolState {
  if (d.length < 450 || d[0] !== 1) throw new Error("not a stake pool account");
  let o = 346; // after the fixed header, the lockup and the epoch fee
  const opt = (n: number) => { const tag = d[o++]!; if (tag > 2) throw new Error("stake pool layout not recognised"); const at = o; if (tag) o += n; return tag ? at : -1; };
  opt(16); opt(32); opt(32); o += 32; opt(16); o += 1;
  const authAt = opt(32);
  const feeDen = Number(u64(d, o)), feeNum = Number(u64(d, o + 8)); o += 16;
  o += 1; opt(32); o += 16; opt(16);
  const supply = Number(u64(d, 266)), lastSupply = Number(u64(d, o)), lastLamports = Number(u64(d, o + 8));
  if (!(supply > 0) || !(lastSupply > 0)) throw new Error("stake pool has no supply");
  return {
    validatorList: pk(d, 98), mint: pk(d, 162), solPerToken: Number(u64(d, 258)) / supply, lastSolPerToken: lastLamports / lastSupply, epoch: Number(u64(d, 274)),
    reserve: pk(d, 130), managerFee: pk(d, 194), tokenProgram: pk(d, 226), solDepositAuthority: authAt >= 0 ? pk(d, authAt) : null, solDepositFeePct: feeDen > 0 ? (feeNum / feeDen) * 100 : 0,
  };
}

/** Where each pool's own site lets you stake and unstake, for anyone who would rather do it there. */
export const POOL_SITES: Record<string, string> = {
  JitoSOL: "https://www.jito.network/staking/", JupSOL: "https://jup.ag/", BNSOL: "https://www.binance.com/",
  bSOL: "https://stake.solblaze.org/", dSOL: "https://app.drift.trade/", hSOL: "https://www.helius.dev/",
};

/** Yearly rate in percent from growth over a number of epochs. */
export const yearlyPct = (growth: number, epochs: number, epochDays: number) => ((1 + growth) ** (365 / (epochs * epochDays)) - 1) * 100;

/** Length in days of the last finished epoch, from block times. */
export async function readEpoch(ctx: AdapterContext): Promise<{ epoch: number; days: number; slot: number }> {
  const { result: e } = await rpc<{ epoch: number; absoluteSlot: number; slotIndex: number; slotsInEpoch: number }>(ctx, "getEpochInfo", []);
  const start = e.absoluteSlot - e.slotIndex;
  const timeNear = async (slot: number): Promise<number> => {
    for (let i = 0; i < 12; i++) { // a slot can be skipped; take the next one that has a block
      const t = await rpc<number | null>(ctx, "getBlockTime", [slot + i]).then((r) => r.result).catch(() => null);
      if (t) return t;
    }
    throw new Error("epoch start time not available");
  };
  const days = ((await timeNear(start)) - (await timeNear(start - e.slotsInEpoch))) / 86_400;
  if (!(days > 0.5 && days < 4)) throw new Error("epoch length is out of range");
  return { epoch: e.epoch, days, slot: e.absoluteSlot };
}

export interface StakeRate { symbol: string; project: string; mint: string; pool: string; solPerToken: number; poolEpoch: number; chainPct: number; publicPct: number; validators: number; sources: Source[] }
export interface StakeRates { rates: StakeRate[]; epochDays: number; epoch: number; gaps: string[] }
type PoolMeta = (typeof STAKE_POOLS)[number];

export async function readPools(ctx: AdapterContext): Promise<{ pools: { meta: PoolMeta; state: PoolState; validators: number }[]; slot: number; gaps: string[] }> {
  const gaps: string[] = [];
  const { accounts, slot } = await getMultiple(ctx, STAKE_POOLS.map((p) => p.pool));
  const ok: { meta: PoolMeta; state: PoolState }[] = [];
  STAKE_POOLS.forEach((meta, i) => {
    try {
      const state = decodeStakePool(accounts[i]!.data);
      if (state.mint !== meta.mint) throw new Error("token does not match the pool");
      ok.push({ meta, state });
    } catch { gaps.push(`${meta.symbol}: its staking pool could not be read, so it was left out`); }
  });
  const lists = ok.length ? await getMultiple(ctx, ok.map((x) => x.state.validatorList)) : { accounts: [] };
  // Validator list account: 1 byte type, u32 capacity, u32 count.
  return { pools: ok.map((x, i) => ({ ...x, validators: lists.accounts[i] ? lists.accounts[i]!.data.readUInt32LE(5) : 0 })), slot, gaps };
}

interface LlamaPool { chain: string; project: string; symbol: string; apy?: number | null; tvlUsd: number; pool: string }

export async function stakeRates(ctx: AdapterContext): Promise<StakeRates> {
  const [ep, read, llama] = await Promise.all([readEpoch(ctx), readPools(ctx), ctx.fetch(LLAMA_POOLS).then((r) => r.json() as Promise<{ data: LlamaPool[] }>)]);
  const gaps = [...read.gaps];
  const rates: StakeRate[] = [];
  for (const { meta, state, validators } of read.pools) {
    const pub = llama.data
      .filter((x) => x.chain === "Solana" && x.project === meta.project && x.symbol.toUpperCase() === meta.symbol.toUpperCase() && typeof x.apy === "number")
      .sort((a, b) => b.tvlUsd - a.tvlUsd)[0];
    if (!pub) { gaps.push(`${meta.symbol}: no public rate to compare with, so it was left out`); continue; }
    if (state.epoch < ep.epoch - 1) { gaps.push(`${meta.symbol}: its pool has not updated recently, so it was left out`); continue; }
    const chainPct = yearlyPct(state.solPerToken / state.lastSolPerToken - 1, 1, ep.days);
    if (Math.abs(chainPct - pub.apy!) > STAKING.maxGapPct) { gaps.push(`${meta.symbol}: the chain and the public rate disagree, so it was left out`); continue; }
    rates.push({
      symbol: meta.symbol, project: meta.project, mint: meta.mint, pool: meta.pool, solPerToken: state.solPerToken, poolEpoch: state.epoch, chainPct, publicPct: pub.apy!, validators,
      sources: [chainSource(ctx, `getMultipleAccounts(stake pool ${meta.pool})`, read.slot), apiSource(ctx, "price_api", `${LLAMA_POOLS} pool ${pub.pool}`)],
    });
  }
  return { rates, epochDays: ep.days, epoch: ep.epoch, gaps };
}

/** The rate Steady plans with: the lower of what the chain shows and what is published. */
export const plannedPct = (r: Pick<StakeRate, "chainPct" | "publicPct">) => Math.min(r.chainPct, r.publicPct);

async function quoteOut(ctx: AdapterContext, from: string, to: string, raw: number): Promise<number> {
  const res = await ctx.fetch(`${JUP_QUOTE}?inputMint=${from}&outputMint=${to}&amount=${raw}&slippageBps=50`);
  const out = res.ok ? Number(((await res.json()) as { outAmount?: string }).outAmount) : NaN;
  if (!(out > 0)) throw new Error("no swap price right now");
  return out;
}

/** Cost in percent of swapping this much SOL into the staking token and straight back out. */
export async function roundTripPct(ctx: AdapterContext, mint: string, sol: number): Promise<number> {
  const raw = Math.floor(sol * 1e9);
  const tokens = await quoteOut(ctx, SOL_MINT, mint, raw);
  return (1 - (await quoteOut(ctx, mint, SOL_MINT, tokens)) / raw) * 100;
}

// One set of paid answers per token is reused for 3 hours, so the 15 minute watch sweep does not buy the same rate again.
const TTL_MS = 3 * 3600_000;
export const stakeAnswers = new Map<string, { at: number; q: QuorumResult<number> }>();
export async function telegraphRate(r: StakeRate, now: number): Promise<{ q: QuorumResult<number>; cost: number }> {
  const hit = stakeAnswers.get(r.symbol);
  if (hit && now - hit.at < TTL_MS) return { q: hit.q, cost: 0 };
  const q = await quorum<number>({
    intent: "CRYPTO_YIELD_RATE_GENERAL",
    params: { project: r.project, symbol: r.symbol.toUpperCase(), chain: "Solana" },
    extract: (x) => (typeof x.supply_apy === "number" ? x.supply_apy : undefined),
    valid: (v) => (v < 0 || v > 60 ? `implausible ${v}% a year` : Math.abs(v - r.chainPct) > STAKING.maxGapPct ? `far from the ${r.chainPct.toFixed(2)}% the pool paid on chain` : undefined),
    same: (a, b) => Math.abs(a - b) <= 0.5,
    // The routed answer comes from the top miner, so pin the next two: three answers from different miners.
    pinned: (await minersFor("CRYPTO_YIELD_RATE_GENERAL", 3).catch(() => [])).slice(1).map((m) => m.id),
    need: 1,
  });
  if (q.agreed) stakeAnswers.set(r.symbol, { at: now, q });
  return { q, cost: q.costUsd };
}

const evidenceOf = (q: QuorumResult<number>): Evidence[] => q.answers.map((a) => ({
  intent: a.intent, minerId: a.minerId, minerName: a.minerName, role: a.role, used: a.used,
  // Miner and node errors are technical; the page shows one plain sentence instead.
  rejectReason: a.used ? undefined : !a.ok ? "this miner could not answer the question" : a.rejectReason === "field missing" ? "its answer had no rate in it" : a.rejectReason,
  signalHash: a.signalHash, receiptHash: (a.receipt as { receipt_hash?: string } | undefined)?.receipt_hash, costUsd: a.costUsd,
  summary: typeof a.result?.supply_apy === "number" ? `said ${a.result.supply_apy}% a year` : "no usable rate",
}));
const r2 = (x: number) => Math.round(x * 100) / 100;
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const held6 = (x: number) => Math.floor(x * 1e6) / 1e6;

/** Idle SOL that could be earning, and staking tokens already held compared with the best pool. */
export async function stakingOpportunities(r: AdapterResult, ctx: AdapterContext, opts: { telegraph: boolean }): Promise<{ findings: Finding[]; cost: number; gaps: string[] }> {
  const native = r.positions.find((p) => p.protocol === "wallet" && p.mint === SOL_MINT && p.extra?.native === true);
  const idle = Math.floor(Math.max(0, (native?.amount ?? 0) - STAKING.keepForFees) * 1000) / 1000;
  const held = r.positions.filter((p) => p.protocol === "lst" && STAKE_POOLS.some((s) => s.mint === p.mint));
  if (idle < STAKING.minStake && held.length === 0) return { findings: [], cost: 0, gaps: [] };

  const { rates, gaps, epoch, epochDays } = await stakeRates(ctx);
  const ranked = rates.filter((x) => x.validators >= STAKING.minValidators).sort((a, b) => plannedPct(b) - plannedPct(a));
  const findings: Finding[] = [];
  let cost = 0;

  if (idle >= STAKING.minStake) {
    const seen: Evidence[] = [];
    for (const c of ranked.slice(0, STAKING.tries)) {
      const trip = await roundTripPct(ctx, c.mint, idle).catch(() => undefined);
      if (trip === undefined) { gaps.push(`${c.symbol}: no swap price right now, so it was skipped`); continue; }
      if (trip > STAKING.maxRoundTripPct) continue;
      if (opts.telegraph) {
        const t = await telegraphRate(c, ctx.now().getTime());
        cost += t.cost;
        seen.push(...evidenceOf(t.q));
        if (!t.q.agreed) { gaps.push(`${c.symbol}: no Telegraph miner confirmed its rate, so it was skipped`); continue; }
      }
      const pct = plannedPct(c), yearly = (idle * pct) / 100;
      const spread = [...ranked].sort((a, b) => b.validators - a.validators)[0]!;
      // Every pool that passed the checks, best first; the person picks one. Only the suggested one was asked of Telegraph miners.
      const choices = ranked.map((x) => ({ mint: x.mint, symbol: x.symbol, pct: r2(plannedPct(x)), validators: x.validators, site: POOL_SITES[x.symbol] ?? "", confirmed: x.mint === c.mint && opts.telegraph }));
      findings.push({
        id: `opportunity:idle_sol:${SOL_MINT}`, kind: "opportunity", code: "idle_sol", severity: "info",
        title: `${idle} SOL is idle; ${c.symbol} pays about ${pct.toFixed(2)}% a year (about ${r4(yearly)} SOL)`,
        numbers: { stakeInto: c.symbol, paidOnChainPct: r2(c.chainPct), publishedPct: r2(c.publicPct), costInAndOutPct: Math.max(0, r2(trip)), validators: c.validators, ...(spread.mint === c.mint ? {} : { widestSpread: `${spread.symbol}: ${spread.validators} validators, ${r2(plannedPct(spread))}%` }), ...(idle < STAKING.minDirect ? { p2pDirect: `from ${STAKING.minDirect} SOL` } : {}) },
        sources: [...(native?.sources ?? []), ...c.sources], evidence: seen,
        fix: { action: "swap", protocol: "jupiter", mintIn: SOL_MINT, mintOut: c.mint, amount: idle, min: STAKING.minStake, max: idle, unit: "SOL", choices,
          reason: `Stake as much of your idle SOL as you like into a staking pool. ${STAKING.keepForFees} SOL stays in your wallet for fees. The pool's token comes to your own wallet, and you can swap it back to SOL at any time` },
      });
      break;
    }
  }

  // Second way: stake directly with P2P.org's validator. The SOL stays in the owner's own stake account, not in a token.
  if (idle >= STAKING.minDirect) {
    try {
      const v = await readValidator(ctx, P2P_VALIDATOR.vote, { epoch, days: epochDays });
      if (!(v.paidPct > 1 && v.paidPct < 15)) throw new Error("rate out of range");
      findings.push({
        id: `opportunity:idle_sol_p2p:${P2P_VALIDATOR.vote}`, kind: "opportunity", code: "idle_sol_p2p", severity: "info",
        title: `Or stake it directly with P2P.org's validator: about ${v.paidPct.toFixed(2)}% a year before tips (about ${r4((idle * v.paidPct) / 100)} SOL)`,
        numbers: { validatorPaidPct: r2(v.paidPct), validatorFeePct: r2(v.feePct), validatorStakeSol: Math.round(v.stakeSol).toLocaleString("en-US"), gettingOut: "About 2 days to unstake" },
        sources: [...(native?.sources ?? []), v.source, apiSource(ctx, "protocol_api", P2P_VALIDATOR.page)], evidence: [],
        fix: { action: "stake", protocol: "p2p.org", account: P2P_VALIDATOR.vote, mintIn: SOL_MINT, amount: idle, min: STAKING.minDirect, max: idle, unit: "SOL",
          reason: `Stake as much of your idle SOL as you like with P2P.org's validator (at least ${STAKING.minDirect} SOL). ${STAKING.keepForFees} SOL stays in your wallet for fees. It sits in your own stake account and only you can unstake it` },
      });
    } catch { gaps.push("P2P.org: its validator could not be read right now, so it was left out"); }
  }

  const best = ranked[0];
  for (const p of held) {
    const cur = rates.find((x) => x.mint === p.mint);
    if (!cur || !best) continue;
    const sol = p.amount * cur.solPerToken, gain = Math.max(0, plannedPct(best) - plannedPct(cur));
    if (sol < STAKING.minStake) continue;
    const trip = best.mint === cur.mint ? 0 : await roundTripPct(ctx, best.mint, sol).catch(() => undefined);
    const move = trip !== undefined && gain - Math.max(0, trip) >= STAKING.minGainToMovePct;
    findings.push({
      id: `opportunity:staked_sol:${p.mint}`, kind: "opportunity", code: move ? "staked_sol_move" : "staked_sol_stay", severity: "info",
      title: move
        ? `Your ${cur.symbol} pays about ${plannedPct(cur).toFixed(2)}% a year; ${best.symbol} pays ${plannedPct(best).toFixed(2)}%`
        : `Your ${cur.symbol} pays about ${plannedPct(cur).toFixed(2)}% a year: stay put, moving is not worth it`,
      numbers: { worthSol: r2(sol), paidOnChainPct: r2(cur.chainPct), publishedPct: r2(cur.publicPct), validators: cur.validators, ...(best.mint === cur.mint ? {} : { bestOther: `${best.symbol} at ${r2(plannedPct(best))}%`, extraSolPerYear: r4((sol * gain) / 100) }) },
      sources: [...p.sources, ...cur.sources], evidence: [],
      // The way out: swap the token back to SOL at the market price, any amount up to what is held.
      fix: { action: "swap", protocol: "jupiter", mintIn: cur.mint, mintOut: SOL_MINT, amount: held6(p.amount), min: 0.000001, max: held6(p.amount), unit: cur.symbol,
        ...(move ? { choices: [{ mint: SOL_MINT, symbol: "SOL" }, { mint: best.mint, symbol: best.symbol, pct: r2(plannedPct(best)), validators: best.validators, site: POOL_SITES[best.symbol] ?? "" }] } : {}),
        reason: move ? `Swap your ${cur.symbol} back to SOL, or into ${best.symbol}, at the market price. Any amount, right away` : `Swap your ${cur.symbol} back to SOL at the market price. Any amount, right away` },
    });
  }
  return { findings, cost, gaps };
}
