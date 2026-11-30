// Exponent Finance: PT and YT tokens held in the wallet. Deposited YT positions are not read.
import type { Adapter, AdapterContext, AdapterResult, Position } from "../types.js";
import { SOL_MINT, fetchRetry, readPrices, readTokenAccounts } from "./util.js";

export const EXPONENT_MARKETS_URL = "https://api.exponent.finance/api/markets";
const CACHE_MS = 10 * 60 * 1000;
const DAY_MS = 86_400_000;

export interface ExponentMarket {
  vaultAddress?: string;
  ticker?: string;
  ptMint: string;
  ytMint: string;
  underlyingAsset?: { mint?: string; ticker?: string; decimals?: number };
  ptPriceInAsset?: number;
  ytPriceInAsset?: number;
  impliedApy?: number;
  maturityDateUnixTs: number;
  marketStatus?: string;
}

let cache: { at: number; markets: ExponentMarket[] } | undefined;
export function clearExponentCache(): void {
  cache = undefined;
}

async function loadMarkets(ctx: AdapterContext): Promise<ExponentMarket[]> {
  const t = ctx.now().getTime();
  if (cache && t - cache.at < CACHE_MS) return cache.markets;
  const res = await fetchRetry(ctx, EXPONENT_MARKETS_URL);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = (await res.json()) as unknown;
  if (!Array.isArray(j)) throw new Error("unexpected shape");
  const markets = (j as ExponentMarket[]).filter((m) => m && m.ptMint && m.ytMint && Number.isFinite(Number(m.maturityDateUnixTs)));
  cache = { at: t, markets };
  return markets;
}

export const exponentAdapter: Adapter = {
  id: "exponent",
  async read(wallet: string, ctx: AdapterContext): Promise<AdapterResult> {
    const positions: Position[] = [];
    const gaps: string[] = [];

    const ta = await readTokenAccounts(wallet, ctx);
    gaps.push(...ta.gaps);
    const held = new Map<string, { amount: number; accounts: string[] }>();
    for (const a of ta.accounts) {
      if (a.amount <= 0) continue;
      const e = held.get(a.mint) ?? { amount: 0, accounts: [] };
      e.amount += a.amount;
      e.accounts.push(a.account);
      held.set(a.mint, e);
    }
    if (held.size === 0) return { positions, loans: [], gaps };

    let markets: ExponentMarket[];
    try {
      markets = await loadMarkets(ctx);
    } catch {
      gaps.push("Exponent markets could not be read, so any PT or YT tokens in this wallet were not identified.");
      return { positions, loans: [], gaps };
    }
    const hits = markets.filter((m) => held.has(m.ptMint) || held.has(m.ytMint));
    if (hits.length === 0) return { positions, loans: [], gaps };

    const underlyings = [...new Set(hits.map((m) => m.underlyingAsset?.mint).filter((x): x is string => !!x))];
    const px = await readPrices(underlyings.length ? underlyings : [SOL_MINT], ctx);
    gaps.push(...px.gaps);

    const now = ctx.now();
    const apiSrc = { kind: "protocol_api" as const, ref: EXPONENT_MARKETS_URL, fetchedAt: now.toISOString() };
    for (const m of hits) {
      const ticker = m.ticker ?? m.underlyingAsset?.ticker ?? "market";
      const maturityMs = Number(m.maturityDateUnixTs) * 1000;
      const daysToMaturity = Math.floor((maturityMs - now.getTime()) / DAY_MS);
      const underMint = m.underlyingAsset?.mint;
      const underUsd = underMint ? px.prices.get(underMint) : undefined;
      for (const side of ["PT", "YT"] as const) {
        const mint = side === "PT" ? m.ptMint : m.ytMint;
        const h = held.get(mint);
        if (!h) continue;
        const inAsset = side === "PT" ? m.ptPriceInAsset : m.ytPriceInAsset;
        const usd =
          typeof inAsset === "number" && Number.isFinite(inAsset) && underUsd !== undefined ? h.amount * inAsset * underUsd : undefined;
        positions.push({
          protocol: "exponent",
          kind: "token",
          mint,
          symbol: `${side}-${ticker}`,
          ...(h.accounts.length === 1 ? { account: h.accounts[0]! } : {}),
          amount: h.amount,
          ...(usd !== undefined ? { usd } : {}),
          extra: {
            side,
            market: ticker,
            maturity: new Date(maturityMs).toISOString(),
            daysToMaturity,
            expired: maturityMs <= now.getTime(),
            impliedApy: m.impliedApy,
            underlyingMint: underMint,
          },
          sources: [...ta.sources, apiSrc, ...(usd !== undefined ? px.sources.slice(0, 1) : [])],
        });
      }
    }
    if (positions.length) gaps.push("Exponent: deposited YT positions are not read yet");
    return { positions, loans: [], gaps };
  },
};
