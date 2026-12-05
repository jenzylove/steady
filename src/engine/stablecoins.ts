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

/** Cost in percent of swapping this much of the coin into the other main stablecoin, at your size. */
export async function exitCostPct(ctx: AdapterContext, c: Coin, amount: number): Promise<number | undefined> {
  const raw = Math.floor(amount * 10 ** c.decimals);
  if (raw <= 0) return undefined;
  try {
    const r = await ctx.fetch(`${JUP_QUOTE}?inputMint=${c.mint}&outputMint=${c.exitTo}&amount=${raw}&slippageBps=50`);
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

/** One finding per stablecoin the wallet holds, wherever it sits. */
export async function stablecoinFindings(r: AdapterResult, ctx: AdapterContext, opts: { telegraph: boolean }): Promise<{ findings: Finding[]; cost: number; gaps: string[] }> {
  const held = COINS.map((c) => ({ c, ps: r.positions.filter((p) => p.mint === c.mint && (p.kind === "token" || p.kind === "lend") && (p.usd ?? p.amount) > 0) }))
    .map((x) => ({ ...x, amount: x.ps.reduce((t, p) => t + p.amount, 0) })).filter((x) => x.amount >= 10);
  if (!held.length) return { findings: [], cost: 0, gaps: [] };
  const before = cache?.at;
  const coins = await stablecoinHealth(ctx, opts);
  const cost = opts.telegraph && cache?.at !== before ? coins.reduce((t, c) => t + c.costUsd, 0) : 0;
  const findings: Finding[] = [];
  const gaps: string[] = [];
  for (const { c, ps, amount } of held) {
    const h = coins.find((x) => x.symbol === c.symbol);
    if (!h) { gaps.push(`${c.symbol}: its supply could not be read, so it was left out`); continue; }
    const exit = await exitCostPct(ctx, c, amount);
    const where = [...new Set(ps.map((p) => (p.protocol === "wallet" ? "your wallet" : p.protocol)))].join(", ");
    const off = h.price !== undefined ? Math.abs(h.price - 1) : 0;
    const worry = h.backing === "short" || off > 0.005 || (exit ?? 0) > 1;
    const backingWords = h.backing === "covered" ? `${h.issuer}'s published reserves cover its supply`
      : h.backing === "matches_supply" ? `${h.issuer}'s published reserves are in line with its supply`
      : h.backing === "short" ? `${h.issuer}'s published reserves are below its supply`
      : "no miner returned the issuer's own reserve report";
    findings.push({
      id: `${worry ? "risk" : "opportunity"}:stablecoin_${c.symbol.toLowerCase()}:${c.mint}`, kind: worry ? "risk" : "opportunity", code: worry ? "stablecoin_risk" : "stablecoin_ok",
      severity: h.backing === "short" || off > 0.02 ? "high" : worry ? "medium" : "info",
      title: `Your ${r2(amount).toLocaleString("en-US")} ${c.symbol}: ${backingWords}${h.price !== undefined ? `, it trades at $${h.price.toFixed(4)}` : ""}${exit !== undefined ? `, and getting out costs ${exit < 0.01 ? "under 0.01" : r2(exit)}%` : ""}`,
      numbers: {
        heldIn: where, ...(h.reservesUsd ? { reserves: bn(h.reservesUsd) } : {}), supply: bn(h.supplyUsd), onSolana: bn(h.solanaSupplyUsd),
        ...(h.price !== undefined ? { price: Number(h.price.toFixed(4)) } : {}), ...(exit !== undefined ? { exitCostPct: Math.max(0, r2(exit)) } : {}),
      },
      sources: [...ps.flatMap((p) => p.sources).slice(0, 3), ...h.sources], evidence: reserveEvidence(h),
    });
  }
  return { findings, cost, gaps };
}
