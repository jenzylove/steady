// EVM pools for the liquidity miner. The pool is found by address, or by name through GeckoTerminal's
// public search. The answer comes from chain: the pool's own token balances read at one block, priced
// in USD by DefiLlama. Nothing is guessed: a pool it cannot read is refused with a reason.

export interface EvmChain { key: string; gt: string; llama: string; rpc: string; native: string; label: string; coin?: string; ds?: string }

export const EVM_CHAINS: EvmChain[] = [
  { key: "ethereum", ds: "ethereum", gt: "eth", llama: "ethereum", rpc: "https://ethereum-rpc.publicnode.com", native: "coingecko:ethereum", label: "Ethereum", coin: "ETH" },
  { key: "base", ds: "base", gt: "base", llama: "base", rpc: "https://base-rpc.publicnode.com", native: "coingecko:ethereum", label: "Base", coin: "ETH" },
  { key: "arbitrum", ds: "arbitrum", gt: "arbitrum", llama: "arbitrum", rpc: "https://arbitrum-one-rpc.publicnode.com", native: "coingecko:ethereum", label: "Arbitrum", coin: "ETH" },
  { key: "optimism", ds: "optimism", gt: "optimism", llama: "optimism", rpc: "https://optimism-rpc.publicnode.com", native: "coingecko:ethereum", label: "Optimism", coin: "ETH" },
  { key: "avalanche", ds: "avalanche", gt: "avax", llama: "avax", rpc: "https://avalanche-c-chain-rpc.publicnode.com", native: "coingecko:avalanche-2", label: "Avalanche", coin: "AVAX" },
  { key: "bsc", ds: "bsc", gt: "bsc", llama: "bsc", rpc: "https://bsc-rpc.publicnode.com", native: "coingecko:binancecoin", label: "BNB Chain", coin: "BNB" },
  { key: "polygon", ds: "polygon", gt: "polygon_pos", llama: "polygon", rpc: "https://polygon-bor-rpc.publicnode.com", native: "coingecko:polygon-ecosystem-token", label: "Polygon", coin: "POL" },
];

const ALIASES: Record<string, string> = {
  ethereum: "ethereum", eth: "ethereum", mainnet: "ethereum", "ethereum mainnet": "ethereum", "1": "ethereum",
  base: "base", "8453": "base",
  arbitrum: "arbitrum", "arbitrum one": "arbitrum", arb: "arbitrum", "42161": "arbitrum",
  optimism: "optimism", op: "optimism", "10": "optimism",
  avalanche: "avalanche", avax: "avalanche", "avalanche c-chain": "avalanche", "43114": "avalanche",
  bsc: "bsc", bnb: "bsc", "bnb chain": "bsc", "binance smart chain": "bsc", "56": "bsc",
  polygon: "polygon", matic: "polygon", "137": "polygon",
};

export function evmChain(chain: string): EvmChain | undefined {
  const k = ALIASES[chain.trim().toLowerCase()];
  return EVM_CHAINS.find((c) => c.key === k);
}

const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const DEX_WORDS = ["uniswap", "sushiswap", "sushi", "curve", "aerodrome", "velodrome", "pangolin", "pancakeswap", "pancake", "balancer", "camelot", "traderjoe", "trader joe", "quickswap", "slipstream"];

export interface EvmAsk { address?: string | undefined; tokens: string[]; dex?: string | undefined; version?: string | undefined; fee?: string | undefined; slipstream?: boolean | undefined }

/** Reads what a caller asked for: an address, or tokens plus an optional DEX, version and fee tier. */
export function parseEvmAsk(pool: string): EvmAsk {
  const addr = pool.match(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/);
  if (addr && !/0x[0-9a-fA-F]{64}/.test(pool)) return { address: addr[0].toLowerCase(), tokens: [] };
  const low = pool.toLowerCase();
  const dexWord = DEX_WORDS.find((w) => low.includes(w));
  const dex = dexWord === "sushi" ? "sushiswap" : dexWord === "pancake" ? "pancakeswap" : dexWord === "trader joe" ? "traderjoe" : dexWord === "slipstream" ? "aerodrome" : dexWord;
  const version = low.match(/\bv([234])\b/)?.[1];
  const fee = pool.match(/(\d+(?:\.\d+)?)\s*%/)?.[1];
  const pair = pool.match(/([A-Za-z0-9.$]+(?:\s*\/\s*[A-Za-z0-9.$]+)+)/)?.[1] ?? "";
  const tokens = pair.split("/").map((t) => t.trim().toUpperCase()).filter(Boolean);
  return { tokens, dex, version, fee, slipstream: low.includes("slipstream") };
}

const norm = (s: string) => (s === "ETH" ? "WETH" : s === "AVAX" ? "WAVAX" : s === "BNB" ? "WBNB" : s);

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface EvmDeps { fetch?: Fetch; now?: () => number }

interface GtPool { address: string; name: string; dex: string; reserveUsd: number; prices: Record<string, number> }

async function getJson(f: Fetch, url: string, init?: RequestInit): Promise<any> {
  const r = await f(url, { ...init, headers: { accept: "application/json", ...(init?.headers ?? {}) }, signal: AbortSignal.timeout(12_000) });
  if (!r.ok) throw new Error(`upstream ${new URL(url).host} answered ${r.status}`);
  return r.json();
}

function gtPools(d: any): GtPool[] {
  const inc = new Map<string, any>((d.included ?? []).map((i: any) => [i.id, i.attributes]));
  const list = Array.isArray(d.data) ? d.data : d.data ? [d.data] : [];
  return list.map((p: any) => {
    const a = p.attributes ?? {};
    const prices: Record<string, number> = {};
    const base = inc.get(p.relationships?.base_token?.data?.id)?.address;
    const quote = inc.get(p.relationships?.quote_token?.data?.id)?.address;
    if (base && a.base_token_price_usd) prices[String(base).toLowerCase()] = Number(a.base_token_price_usd);
    if (quote && a.quote_token_price_usd) prices[String(quote).toLowerCase()] = Number(a.quote_token_price_usd);
    return { address: String(a.address ?? "").toLowerCase(), name: String(a.name ?? ""), dex: String(p.relationships?.dex?.data?.id ?? ""), reserveUsd: Number(a.reserve_in_usd ?? 0), prices };
  });
}

function dsPools(d: any, chain: EvmChain): GtPool[] {
  const list = Array.isArray(d.pairs) ? d.pairs : d.pair ? [d.pair] : [];
  return list.filter((p: any) => p.chainId === chain.ds).map((p: any) => {
    const prices: Record<string, number> = {};
    if (p.priceUsd && p.baseToken?.address) prices[String(p.baseToken.address).toLowerCase()] = Number(p.priceUsd);
    return { address: String(p.pairAddress ?? "").toLowerCase(), name: `${p.baseToken?.symbol} / ${p.quoteToken?.symbol}`, dex: `${p.dexId}${p.labels?.[0] ? "_" + p.labels[0] : ""}`, reserveUsd: Number(p.liquidity?.usd ?? 0), prices };
  });
}

/** The pool's own name split into symbols, without a fee tier. */
const symbolsOf = (name: string) => name.split("/").map((s) => s.replace(/\d+(\.\d+)?%/, "").trim().toUpperCase()).filter(Boolean);

export function pickPool(ask: EvmAsk, pools: GtPool[]): GtPool | undefined {
  const want = ask.tokens.map(norm).sort().join("|");
  const fits = pools.filter((p) => {
    const have = symbolsOf(p.name).map(norm).sort().join("|");
    if (want && have !== want) return false;
    const dex = p.dex.toLowerCase().replace(/[\s_-]/g, "");
    const hint = ask.dex === "aerodrome" ? "aero" : ask.dex === "velodrome" ? "velo" : ask.dex;
    if (hint && !dex.includes(hint.replace(/\s/g, ""))) return false;
    if (ask.slipstream && !dex.includes("slipstream")) return false;
    if (ask.version && !dex.includes(`v${ask.version}`)) return false;
    if (ask.fee && p.name.includes("%") && !p.name.includes(`${Number(ask.fee)}%`)) return false;
    return /^0x[0-9a-f]{40}$/.test(p.address);
  });
  return fits.sort((a, b) => b.reserveUsd - a.reserveUsd)[0];
}

async function rpc(f: Fetch, url: string, method: string, params: unknown[]): Promise<any> {
  const d = await getJson(f, url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  if (d.error) throw new Error(d.error.message ?? "rpc error");
  return d.result;
}

const word = (hex: string, i: number) => "0x" + hex.slice(2 + i * 64, 2 + (i + 1) * 64);
const addrOf = (hex: string) => "0x" + hex.slice(-40).toLowerCase();

async function call(f: Fetch, url: string, to: string, data: string, block: string): Promise<string | null> {
  try {
    const r = await rpc(f, url, "eth_call", [{ to, data }, block]);
    return typeof r === "string" && r.length >= 66 ? r : null;
  } catch { return null; }
}

/** The tokens a pool holds: token0/token1 (Uniswap style) or coins(i) (Curve). */
async function poolTokens(f: Fetch, url: string, pool: string, block: string): Promise<string[]> {
  const t0 = await call(f, url, pool, "0x0dfe1681", block);
  const t1 = await call(f, url, pool, "0xd21220a7", block);
  if (t0 && t1) return [addrOf(t0), addrOf(t1)];
  const out: string[] = [];
  for (let i = 0; i < 8; i++) {
    const c = await call(f, url, pool, "0xc6610657" + i.toString(16).padStart(64, "0"), block);
    if (!c) break;
    out.push(addrOf(c));
  }
  if (out.length) return out;
  for (let i = 0; i < 8; i++) {
    const c = await call(f, url, pool, "0x23746eb8" + i.toString(16).padStart(64, "0"), block);
    if (!c) break;
    out.push(addrOf(c));
  }
  return out;
}

async function tokenMeta(f: Fetch, url: string, token: string, block: string): Promise<{ decimals: number; symbol: string }> {
  if (token === NATIVE) return { decimals: 18, symbol: "native" };
  const d = await call(f, url, token, "0x313ce567", block);
  const s = await call(f, url, token, "0x95d89b41", block);
  let symbol = token.slice(0, 8);
  if (s) {
    try {
      const len = parseInt(word(s, 1), 16);
      const text = Buffer.from(s.slice(2 + 128, 2 + 128 + len * 2), "hex").toString("utf8").replace(/\0/g, "");
      symbol = text || Buffer.from(s.slice(2, 66), "hex").toString("utf8").replace(/\0/g, "") || symbol;
    } catch { /* keep the address */ }
  }
  return { decimals: d ? parseInt(d, 16) : 18, symbol };
}

async function balance(f: Fetch, url: string, token: string, holder: string, block: string): Promise<bigint> {
  if (token === NATIVE) return BigInt(await rpc(f, url, "eth_getBalance", [holder, block]));
  const r = await call(f, url, token, "0x70a08231" + holder.slice(2).padStart(64, "0"), block);
  return r ? BigInt(word(r, 0)) : 0n;
}

export interface EvmReply { status: number; body: Record<string, unknown> }

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const amount = (raw: bigint, dec: number) => Number(raw) / 10 ** dec;

export async function evmLiquidity(pool: string, chainName: string, deps: EvmDeps = {}): Promise<EvmReply> {
  const f: Fetch = deps.fetch ?? ((u, i) => fetch(u, i));
  const chain = evmChain(chainName)!;
  const ask = parseEvmAsk(pool);
  const gtBase = `https://api.geckoterminal.com/api/v2/networks/${chain.gt}`;
  let found: GtPool | undefined;
  const gtSearch = async () => pickPool(ask, gtPools(await getJson(f, `https://api.geckoterminal.com/api/v2/search/pools?query=${encodeURIComponent(ask.tokens.join(" "))}&network=${chain.gt}&include=base_token,quote_token,dex`)));
  const dsSearch = async () => pickPool(ask, dsPools(await getJson(f, `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(ask.tokens.join(" "))}`), chain));
  if (ask.address) {
    const byDs = await getJson(f, `https://api.dexscreener.com/latest/dex/pairs/${chain.ds}/${ask.address}`).then((d) => dsPools(d, chain)[0]).catch(() => undefined);
    found = byDs ?? { address: ask.address, name: "", dex: "", reserveUsd: 0, prices: {} };
  } else {
    if (ask.tokens.length < 2) return { status: 404, body: { error: "unknown_pool", reason: `name a pair such as 'Uniswap v3 USDC/WETH 0.05%', or pass the pool address` } };
    // A fee tier is only in GeckoTerminal's names, so ask it first then; otherwise DexScreener, which allows more searches.
    const order = ask.fee ? [gtSearch, dsSearch] : [dsSearch, gtSearch];
    let failed = 0;
    for (const search of order) {
      try { found = await search(); } catch { failed++; continue; }
      if (found) break;
    }
    if (!found) {
      if (failed === order.length) return { status: 502, body: { error: "upstream_error", reason: "both pool searches failed just now; pass the pool address" } };
      return { status: 404, body: { error: "unknown_pool", reason: `no ${chain.label} pool matches '${pool}'; pass the pool address` } };
    }
  }

  const blockHex: string = await rpc(f, chain.rpc, "eth_blockNumber", []);
  const tokens = await poolTokens(f, chain.rpc, found.address, blockHex);
  if (tokens.length < 2) return { status: 400, body: { error: "unsupported_pool", reason: `${found.address} on ${chain.label} does not expose its tokens (token0/token1 or coins), so it is not read` } };

  const metas = await Promise.all(tokens.map((t) => tokenMeta(f, chain.rpc, t, blockHex)));
  const raws = await Promise.all(tokens.map((t) => balance(f, chain.rpc, t, found!.address, blockHex)));
  const keys = tokens.map((t) => (t === NATIVE ? chain.native : `${chain.llama}:${t}`));
  let llama: Record<string, { price: number }> = {};
  try { llama = (await getJson(f, `https://coins.llama.fi/prices/current/${keys.join(",")}`)).coins ?? {}; } catch { /* fall back below */ }

  const legs = tokens.map((t, i) => {
    const meta = metas[i]!;
    const amt = amount(raws[i] ?? 0n, meta.decimals);
    const key = keys[i]!;
    const lp = llama[key]?.price;
    const gp = found!.prices[t];
    const price = lp ?? gp ?? null;
    return { token: t, symbol: meta.symbol === "native" ? (chain.coin ?? "ETH") : meta.symbol, amount: amt, price, priceSource: lp != null ? "defillama" : gp != null ? "geckoterminal" : null };
  });
  const unpriced = legs.filter((l) => l.price == null && l.amount > 0);
  if (unpriced.length) return { status: 422, body: { error: "unpriced_token", reason: `no USD price for ${unpriced.map((l) => l.symbol).join(", ")}`, pool: found.address } };

  const usd = legs.reduce((s, l) => s + l.amount * (l.price ?? 0), 0);
  const block = parseInt(blockHex, 16);
  const name = found.name || legs.map((l) => l.symbol).join("/");
  const a = legs[0]!, b = legs[1]!;
  return {
    status: 200,
    body: {
      pool: found.address,
      pool_address: found.address,
      pool_name: name,
      chain: chain.key,
      dex: found.dex || "unknown",
      liquidity_usd: round6(usd),
      token_a: { mint: a.token, symbol: a.symbol },
      token_b: { mint: b.token, symbol: b.symbol },
      amount_a: a.amount,
      amount_b: b.amount,
      price_a: a.price,
      price_b: b.price,
      ...(legs.length > 2 ? { tokens: legs.map((l) => ({ address: l.token, symbol: l.symbol, amount: l.amount, price: l.price })) } : {}),
      slot: block,
      block,
      sources: [
        { kind: "chain", what: `token balances held by the pool, ${chain.label} block ${block}`, rpc: new URL(chain.rpc).host },
        { kind: "price", what: "USD prices", from: [...new Set(legs.map((l) => l.priceSource))].join(", ") },
        ...(found.reserveUsd ? [{ kind: "index", what: "GeckoTerminal's own reserve figure, for comparison only", usd: round6(found.reserveUsd) }] : []),
      ],
      answer: `${name} on ${chain.label} holds ${legs.map((l) => `${l.amount} ${l.symbol}`).join(" and ")} at block ${block}, worth ${round6(usd)} USD in total.`,
      fetched_at: new Date((deps.now ?? Date.now)()).toISOString(),
    },
  };
}
