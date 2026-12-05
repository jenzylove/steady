// Stablecoin health for Solana holders: is the coin backed, is it holding its dollar, what does it cost to get out at
// your size, and where does it sit. Reserves are bought from Telegraph miners and each answer is sorted: an issuer's own
// report counts, a restated supply figure is set aside, and an empty or impossible answer is rejected.
import type { AdapterContext, AdapterResult, Source } from "./types.js";
import type { Evidence, Finding } from "./advice/types.js";
import { apiSource, getPrices } from "./adapters/lib.js";
import { ask, minersFor, type Answer } from "../telegraph/client.js";

export const COINS = [
  { symbol: "USDC", issuer: "Circle", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", llama: "2", decimals: 6, exitTo: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", exitSymbol: "USDT" },
  { symbol: "USDT", issuer: "Tether", mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", llama: "1", decimals: 6, exitTo: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", exitSymbol: "USDC" },
  { symbol: "PYUSD", issuer: "Paxos for PayPal", mint: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", llama: "120", decimals: 6, exitTo: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", exitSymbol: "USDC" },
] as const;
export type Coin = (typeof COINS)[number];

const LLAMA = "https://stablecoins.llama.fi/stablecoins";
const JUP_QUOTE = "https://lite-api.jup.ag/swap/v1/quote";
const INTENT = "ASSET_RESERVE_ATTESTATION_GENERAL";
/** Published reserves within this share of supply count as matching: issuers publish on their own schedule. */
export const MATCH_BAND = 0.015;
/** Reserves are only called short when they sit this far below the lowest supply of the past month: a report can be weeks old. */
export const SHORT_GAP = 0.03;
/** An answer within this share of the supply figure is the supply restated, not a reserve report. */
const SAME_AS_SUPPLY = 0.002;

export type ReserveKind = "issuer_report" | "supply_restated" | "rejected";
export interface ReserveAnswer { minerId?: string | undefined; minerName?: string | undefined; valueUsd?: number | undefined; source?: string | undefined; kind: ReserveKind; why: string; signalHash?: string | undefined; costUsd?: number | undefined }

/** Sort one miner answer. Values a million times too big (raw 6 decimal units) are scaled back when that lands near supply. */
export function classifyReserve(result: Record<string, unknown> | undefined, supplyUsd: number, issuer: string): Omit<ReserveAnswer, "minerId" | "minerName" | "signalHash" | "costUsd"> {
  let v = typeof result?.attested_reserve === "number" ? result.attested_reserve : undefined;
  const source = typeof result?.source === "string" ? result.source : undefined;
  if (v === undefined || !(v > 0)) return { kind: "rejected", why: "the answer had no reserve figure" };
  if (v > supplyUsd * 1000 && Math.abs(v / 1e6 / supplyUsd - 1) < 0.5) v = v / 1e6;
  if (Math.abs(v / supplyUsd - 1) > 0.5) return { kind: "rejected", valueUsd: v, source, why: "far from the coin's supply, so it is not a believable reserve figure" };
  if (Math.abs(v / supplyUsd - 1) <= SAME_AS_SUPPLY || /defillama/i.test(source ?? "")) return { kind: "supply_restated", valueUsd: v, source, why: "this is the coin's supply restated, not the issuer's reserves" };
  const names = new RegExp(`transparen|attest|reserve|${issuer.split(" ")[0]}`, "i");
  if (!source || !names.test(source)) return { kind: "rejected", valueUsd: v, source, why: "it does not say where the figure comes from" };
  return { kind: "issuer_report", valueUsd: v, source, why: "names the issuer's own report" };
}

export interface CoinHealth {
  symbol: string; issuer: string; mint: string;
  supplyUsd: number; solanaSupplyUsd: number; price?: number | undefined;
  reservesUsd?: number | undefined; reservesSource?: string | undefined;
  backing: "covered" | "matches_supply" | "short" | "unknown";
  answers: ReserveAnswer[]; costUsd: number; sources: Source[];
}

interface LlamaCoin { id: string; circulating: { peggedUSD: number }; circulatingPrevWeek?: { peggedUSD?: number }; circulatingPrevMonth?: { peggedUSD?: number }; chainCirculating?: Record<string, { current?: { peggedUSD?: number } }> }

/** Reserves for one coin from up to four reserve miners, sorted. */
async function buyReserves(c: Coin, supplyUsd: number): Promise<{ answers: ReserveAnswer[]; costUsd: number }> {
  const miners = (await minersFor(INTENT, 6).catch(() => [])).map((m) => m.id);
  const asks: Promise<Answer>[] = miners.length ? miners.slice(0, 4).map((id) => ask(INTENT, { asset: c.symbol }, id)) : [ask(INTENT, { asset: c.symbol })];
  const got = await Promise.all(asks);
  const answers = got.map((a): ReserveAnswer => {
    const base = { minerId: a.minerId, minerName: a.minerName, signalHash: a.signalHash, costUsd: a.costUsd };
    if (!a.ok) return { ...base, kind: "rejected", why: "this miner could not answer" };
    return { ...base, ...classifyReserve(a.result, supplyUsd, c.issuer) };
  });
  return { answers, costUsd: got.reduce((t, a) => t + (a.costUsd ?? 0), 0) };
}

// One paid round per coin is reused for 6 hours: issuers publish reserves at most daily.
const TTL_MS = 6 * 3600_000;
let cache: { at: number; coins: CoinHealth[] } | undefined;

export async function stablecoinHealth(ctx: AdapterContext, opts: { telegraph: boolean } = { telegraph: true }): Promise<CoinHealth[]> {
  if (opts.telegraph && cache && Date.now() - cache.at < TTL_MS) return cache.coins;
  const [llama, prices] = await Promise.all([
    ctx.fetch(LLAMA).then((r) => r.json() as Promise<{ peggedAssets: LlamaCoin[] }>),
    getPrices(ctx, COINS.map((c) => c.mint)).catch(() => new Map<string, number>()),
  ]);
  const out: CoinHealth[] = [];
  for (const c of COINS) {
    const l = llama.peggedAssets.find((x) => x.id === c.llama);
    if (!l) continue;
    const supplyUsd = l.circulating.peggedUSD;
    const { answers, costUsd } = opts.telegraph ? await buyReserves(c, supplyUsd) : { answers: [], costUsd: 0 };
    const report = answers.filter((a) => a.kind === "issuer_report").sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0))[0];
    const ratio = report?.valueUsd ? report.valueUsd / supplyUsd : undefined;
    const lowest = Math.min(supplyUsd, l.circulatingPrevWeek?.peggedUSD ?? supplyUsd, l.circulatingPrevMonth?.peggedUSD ?? supplyUsd);
    const short = report?.valueUsd !== undefined && report.valueUsd < lowest * (1 - SHORT_GAP);
    out.push({
      symbol: c.symbol, issuer: c.issuer, mint: c.mint, supplyUsd, solanaSupplyUsd: l.chainCirculating?.Solana?.current?.peggedUSD ?? 0, price: prices.get(c.mint),
      reservesUsd: report?.valueUsd, reservesSource: report?.source,
      backing: ratio === undefined ? "unknown" : short ? "short" : ratio >= 1 + MATCH_BAND ? "covered" : "matches_supply",
      answers, costUsd, sources: [apiSource(ctx, "price_api", `${LLAMA} id ${c.llama}`), apiSource(ctx, "price_api", "https://lite-api.jup.ag/price/v3")],
    });
  }
  if (opts.telegraph) cache = { at: Date.now(), coins: out };
  return out;
}

/** Cost in percent of swapping this much of the coin into another stablecoin (the other main one by default), at your size. */
export async function exitCostPct(ctx: AdapterContext, c: Coin, amount: number, toMint: string = c.exitTo): Promise<number | undefined> {
  const raw = Math.floor(amount * 10 ** c.decimals);
  if (raw <= 0) return undefined;
  try {
    const r = await ctx.fetch(`${JUP_QUOTE}?inputMint=${c.mint}&outputMint=${toMint}&amount=${raw}&slippageBps=50`);
    const q = (await r.json()) as { outAmount?: string };
    return q.outAmount ? (1 - Number(q.outAmount) / raw) * 100 : undefined;
  } catch { return undefined; }
}

const r2 = (x: number) => Math.round(x * 100) / 100;
const bn = (x: number) => `$${(x / 1e9).toFixed(2)} billion`;

export function reserveEvidence(h: CoinHealth): Evidence[] {
  return h.answers.map((a) => ({
    intent: INTENT, minerId: a.minerId, minerName: a.minerName, used: a.kind === "issuer_report", rejectReason: a.kind === "issuer_report" ? undefined : a.why,
    signalHash: a.signalHash, costUsd: a.costUsd, summary: a.valueUsd ? `said ${bn(a.valueUsd)}${a.source ? `, from ${a.source.slice(0, 80)}` : ""}` : "no reserve figure",
  }));
}

/** A coin is at risk when it trades this far from $1, or its published reserves sit clearly below its supply. */
export const OFF_PEG = 0.005;
/** A move is suggested only when it costs less than this percent, or less than the coin has already lost. */
export const MAX_MOVE_COST = 0.5;

export interface Holding { symbol: string; mint: string; wallet: number; lent: number; lentIn: string[] }
export interface CoinView { symbol: string; issuer: string; mint: string; backing: CoinHealth["backing"]; price?: number | undefined }
export interface DollarsPlan {
  total: number;
  atRisk: { symbol: string; why: string }[];
  move?: { from: string; fromMint: string; to: string; toMint: string; amount: number; why: string } | undefined;
  /** The coin a depeg guard would protect: the biggest one held in the wallet itself. */
  protect?: string | undefined;
}

export function riskOf(c: CoinView): string | undefined {
  if (c.price !== undefined && Math.abs(c.price - 1) > OFF_PEG) return `it trades at $${c.price.toFixed(4)}, not $1`;
  if (c.backing === "short") return `${c.issuer}'s published reserves are clearly below its supply`;
  return undefined;
}

/** Pure: what the owner should know and do about their stablecoins. cost(from, to) is the percent cost of moving the wallet amount. */
export function planDollars(held: Holding[], coins: CoinView[], cost: (from: string, to: string) => number | undefined): DollarsPlan {
  const total = held.reduce((t, h) => t + h.wallet + h.lent, 0);
  const atRisk = held.flatMap((h) => { const c = coins.find((x) => x.symbol === h.symbol); const why = c ? riskOf(c) : undefined; return why ? [{ symbol: h.symbol, why }] : []; });
  // Somewhere safer: holding $1, reserves confirmed, closest to $1 first.
  const safe = coins.filter((c) => !riskOf(c) && c.backing !== "unknown").sort((a, b) => Math.abs((a.price ?? 1) - 1) - Math.abs((b.price ?? 1) - 1));
  let move: DollarsPlan["move"];
  for (const r of atRisk) {
    const h = held.find((x) => x.symbol === r.symbol)!;
    if (h.wallet < 10) continue;
    const lost = Math.max(0, 1 - (coins.find((c) => c.symbol === r.symbol)?.price ?? 1)) * 100;
    for (const to of safe.filter((c) => c.symbol !== r.symbol)) {
      const pct = cost(h.symbol, to.symbol);
      if (pct === undefined || pct > Math.max(MAX_MOVE_COST, lost)) continue;
      move = { from: h.symbol, fromMint: h.mint, to: to.symbol, toMint: to.mint, amount: Math.floor(h.wallet * 100) / 100, why: r.why };
      break;
    }
    if (move) break;
  }
  const inWallet = held.filter((h) => h.wallet >= 10).sort((a, b) => b.wallet - a.wallet);
  return { total, atRisk, move, protect: inWallet[0]?.symbol };
}

const usd = (x: number) => `$${Math.round(x).toLocaleString("en-US")}`;

/** One finding for all the stablecoins a wallet holds: where they sit, whether any is at risk, and the move to make. */
export async function stablecoinFindings(r: AdapterResult, ctx: AdapterContext, opts: { telegraph: boolean }): Promise<{ findings: Finding[]; cost: number; gaps: string[] }> {
  const held: Holding[] = COINS.map((c) => {
    const ps = r.positions.filter((p) => p.mint === c.mint && (p.kind === "token" || p.kind === "lend") && p.amount > 0);
    const lent = ps.filter((p) => p.kind === "lend");
    return { symbol: c.symbol, mint: c.mint, wallet: ps.filter((p) => p.kind === "token").reduce((t, p) => t + p.amount, 0), lent: lent.reduce((t, p) => t + p.amount, 0), lentIn: [...new Set(lent.map((p) => p.protocol))] };
  }).filter((h) => h.wallet + h.lent >= 10);
  if (!held.length) return { findings: [], cost: 0, gaps: [] };
  const before = cache?.at;
  const coins = await stablecoinHealth(ctx, opts);
  const cost = opts.telegraph && cache?.at !== before ? coins.reduce((t, c) => t + c.costUsd, 0) : 0;
  // Read the cost of every possible move once, so the plan itself stays pure and testable.
  const quotes = new Map<string, number | undefined>();
  for (const h of held) {
    if (h.wallet < 10) continue;
    const from = COINS.find((c) => c.symbol === h.symbol)!;
    for (const to of COINS) if (to.symbol !== h.symbol) quotes.set(`${h.symbol}>${to.symbol}`, await exitCostPct(ctx, from, h.wallet, to.mint));
  }
  const plan = planDollars(held, coins, (from, to) => quotes.get(`${from}>${to}`));
  const line = (h: Holding) => {
    const c = coins.find((x) => x.symbol === h.symbol);
    const where = [h.wallet >= 0.01 ? `${usd(h.wallet)} in your wallet` : "", h.lent >= 0.01 ? `${usd(h.lent)} lent on ${h.lentIn.join(", ")}` : ""].filter(Boolean).join(", ");
    const why = c ? riskOf(c) : undefined;
    const state = !c ? "not read" : why ? `at risk, ${why}` : c.backing === "covered" ? "reserves cover it" : c.backing === "matches_supply" ? "reserves in line with supply" : "reserves not confirmed today";
    return `${where}. ${state[0]!.toUpperCase()}${state.slice(1)}${c?.price !== undefined && !why ? `, $${c.price.toFixed(4)}` : ""}`;
  };
  const numbers: Record<string, string> = { totalDollars: usd(plan.total) };
  for (const h of held) numbers[h.symbol] = line(h);
  const unknown = held.filter((h) => coins.find((c) => c.symbol === h.symbol)?.backing === "unknown").map((h) => h.symbol);
  const title = plan.move
    ? `${usd(plan.move.amount)} of your dollars sit in ${plan.move.from}, and ${plan.move.why}. Move it to ${plan.move.to}`
    : plan.atRisk.length ? `Your ${plan.atRisk.map((x) => x.symbol).join(" and ")} is at risk: ${plan.atRisk[0]!.why}`
    : `Your ${usd(plan.total)} in stablecoins is holding its dollar today`;
  const finding: Finding = {
    id: `${plan.atRisk.length ? "risk" : "opportunity"}:your_dollars:wallet`, kind: plan.atRisk.length ? "risk" : "opportunity",
    code: plan.move ? "dollars_move" : plan.atRisk.length ? "dollars_risk" : "dollars_ok",
    severity: plan.atRisk.length ? "high" : "info", title, numbers,
    sources: coins.flatMap((c) => c.sources).slice(0, 2),
    evidence: coins.filter((c) => held.some((h) => h.symbol === c.symbol)).flatMap(reserveEvidence),
    ...(plan.move ? { fix: { action: "swap" as const, protocol: "jupiter", mintIn: plan.move.fromMint, mintOut: plan.move.toMint, amount: plan.move.amount, reason: `Swap ${usd(plan.move.amount)} of ${plan.move.from} into ${plan.move.to}` } } : {}),
  };
  return { findings: [finding], cost, gaps: unknown.length ? [`${unknown.join(", ")}: no Telegraph miner returned the issuer's reserve report today`] : [] };
}
