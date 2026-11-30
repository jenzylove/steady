import type { AdapterContext, Position } from "../types.js";

export const JUP_QUOTE_URL = "https://lite-api.jup.ag/swap/v1/quote";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/** Well known liquid assets: priced at face value without a sell quote. */
export const LIQUID_MINTS = new Set([
  "So11111111111111111111111111111111111111112", // SOL / wSOL
  USDC_MINT,
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
  "DEkqHyPN7GMRJ5cArtQFAWefqbZb33Hyf6s5iCwjEonT", // USDe
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA", // USDS
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", // mSOL
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", // jitoSOL
  "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", // bSOL
  "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v", // JupSOL
  "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm", // INF
  "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", // JUP
  "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4", // JLP
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", // wBTC
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", // wETH
  "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij", // cbBTC
]);

export const CHECK_ABOVE_USD = 1000;
const MAX_CHECKS = 5;
const QUOTE_TIMEOUT_MS = 5000;

type Quote = { kind: "ok"; usd: number } | { kind: "none" } | { kind: "unknown" };

async function quoteSell(mint: string, amount: number, decimals: number, ctx: AdapterContext): Promise<Quote> {
  try {
    const raw = BigInt(Math.floor(amount * 10 ** decimals));
    if (raw <= 0n) return { kind: "none" };
    const url = `${JUP_QUOTE_URL}?inputMint=${mint}&outputMint=${USDC_MINT}&amount=${raw.toString()}&slippageBps=100&restrictIntermediateTokens=true`;
    const res = await ctx.fetch(url, { signal: AbortSignal.timeout(QUOTE_TIMEOUT_MS) });
    if (res.status === 400 || res.status === 404) return { kind: "none" }; // no route to USDC
    if (!res.ok) return { kind: "unknown" };
    const j = (await res.json()) as { outAmount?: string; errorCode?: string };
    if (j.errorCode) return { kind: "none" };
    if (typeof j.outAmount !== "string") return { kind: "unknown" };
    return { kind: "ok", usd: Number(j.outAmount) / 1e6 };
  } catch {
    return { kind: "unknown" };
  }
}

/** Value big, not well known token positions at what they can really be sold for (Jupiter quote into USDC), not at the quoted price. Mutates the positions. */
export async function applySellableValues(positions: Position[], ctx: AdapterContext, gaps: string[]): Promise<void> {
  const big = positions
    .filter((p) => p.kind === "token" && p.mint && !LIQUID_MINTS.has(p.mint) && (p.usd ?? 0) > CHECK_ABOVE_USD)
    .sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0))
    .slice(0, MAX_CHECKS);
  await Promise.all(
    big.map(async (p) => {
      const face = p.usd!;
      const name = p.symbol ?? `${p.mint!.slice(0, 4)}…${p.mint!.slice(-4)}`;
      const decimals = Number(p.extra?.decimals ?? 6);
      const q = await quoteSell(p.mint!, p.amount, decimals, ctx);
      if (q.kind === "unknown") {
        p.extra = { ...p.extra, faceUsd: face, sellableChecked: false };
        gaps.push(`Could not check whether ${name} (priced at $${Math.round(face).toLocaleString("en-US")}) can be sold, so it is counted at the quoted price.`);
        return;
      }
      const sellable = q.kind === "ok" ? Math.min(q.usd, face) : 0;
      p.usd = sellable;
      p.extra = { ...p.extra, faceUsd: face, sellableUsd: sellable, sellableChecked: true };
    }),
  );
}
