import { describe, expect, it } from "vitest";
import { evmChain, evmLiquidity, parseEvmAsk, pickPool } from "./evm.js";

const POOL = "0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640";
const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
const hex = (n: bigint) => "0x" + n.toString(16).padStart(64, "0");
const str = (t: string) => "0x" + (32n).toString(16).padStart(64, "0") + BigInt(t.length).toString(16).padStart(64, "0") + Buffer.from(t).toString("hex").padEnd(64, "0");

/** A fake network: DexScreener, one RPC and DefiLlama, answering for one Uniswap v3 USDC/WETH pool. */
function fakeFetch(calls: string[] = []) {
  return async (url: string, init?: RequestInit) => {
    calls.push(url);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (url.includes("dexscreener")) return json({ pairs: [
      { chainId: "ethereum", dexId: "uniswap", labels: ["v3"], pairAddress: POOL, baseToken: { symbol: "USDC", address: USDC }, quoteToken: { symbol: "WETH", address: WETH }, liquidity: { usd: 3_100_000 } },
      { chainId: "base", dexId: "uniswap", labels: ["v3"], pairAddress: "0x" + "1".repeat(40), baseToken: { symbol: "USDC" }, quoteToken: { symbol: "WETH" }, liquidity: { usd: 9e9 } },
    ] });
    if (url.includes("llama")) return json({ coins: { [`ethereum:${USDC}`]: { price: 1 }, [`ethereum:${WETH}`]: { price: 2000 } } });
    const body = JSON.parse(String(init?.body));
    if (body.method === "eth_blockNumber") return json({ result: "0x10" });
    const { to, data } = body.params[0];
    const r = (v: string) => json({ result: v });
    if (to === POOL && data === "0x0dfe1681") return r(hex(BigInt(USDC)));
    if (to === POOL && data === "0xd21220a7") return r(hex(BigInt(WETH)));
    if (data === "0x313ce567") return r(hex(to === USDC ? 6n : 18n));
    if (data === "0x95d89b41") return r(str(to === USDC ? "USDC" : "WETH"));
    if (data.startsWith("0x70a08231")) return r(hex(to === USDC ? 1_000_000n * 10n ** 6n : 1000n * 10n ** 18n));
    return json({ error: { message: "execution reverted" } });
  };
}

describe("EVM pools", () => {
  it("knows the chains by name and number", () => {
    expect(evmChain("Ethereum")?.key).toBe("ethereum");
    expect(evmChain("8453")?.key).toBe("base");
    expect(evmChain("tron")).toBeUndefined();
  });

  it("reads an ask: address, or tokens with DEX, version and fee", () => {
    expect(parseEvmAsk("USDC / WETH 0.05% (0xC6962004f452be9203591991d15f6b388e09e8d0)").address).toBe("0xc6962004f452be9203591991d15f6b388e09e8d0");
    expect(parseEvmAsk("Uniswap v3 USDC/WETH 0.05%")).toMatchObject({ tokens: ["USDC", "WETH"], dex: "uniswap", version: "3", fee: "0.05" });
    expect(parseEvmAsk("Curve Tricrypto2 (USDT/WBTC/WETH)")).toMatchObject({ tokens: ["USDT", "WBTC", "WETH"], dex: "curve" });
  });

  it("picks the deepest pool that matches tokens, DEX, version and fee", () => {
    const pools = [
      { address: "0x" + "a".repeat(40), name: "WETH / USDC 0.3%", dex: "uniswap_v3", reserveUsd: 70e6, prices: {} },
      { address: "0x" + "b".repeat(40), name: "WETH / USDC 0.05%", dex: "uniswap_v3", reserveUsd: 50e6, prices: {} },
      { address: "0x" + "c".repeat(40), name: "WETH / USDC", dex: "uniswap_v2", reserveUsd: 90e6, prices: {} },
      { address: "0x" + "d".repeat(40), name: "WETH / USDC 0.04%", dex: "aero-slipstream-base", reserveUsd: 6e6, prices: {} },
    ];
    expect(pickPool(parseEvmAsk("Uniswap v3 USDC/WETH 0.05%"), pools)?.address).toBe("0x" + "b".repeat(40));
    expect(pickPool(parseEvmAsk("Uniswap v3 ETH/USDC"), pools)?.address).toBe("0x" + "a".repeat(40));
    expect(pickPool(parseEvmAsk("Aerodrome WETH/USDC Slipstream"), pools)?.address).toBe("0x" + "d".repeat(40));
    expect(pickPool(parseEvmAsk("Uniswap v3 PEPE/WETH"), pools)).toBeUndefined();
  });

  it("answers from the pool's own balances at one block, priced in USD", async () => {
    const r = await evmLiquidity("Uniswap v3 USDC/WETH", "ethereum", { fetch: fakeFetch(), now: () => 0 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ pool_address: POOL, chain: "ethereum", dex: "uniswap_v3", amount_a: 1_000_000, amount_b: 1000, liquidity_usd: 3_000_000, block: 16 });
    expect(String(r.body.answer)).toMatch(/holds 1000000 USDC and 1000 WETH at block 16, worth 3000000 USD/);
  });

  it("refuses with a reason when nothing matches, never a number", async () => {
    const r = await evmLiquidity("Uniswap v3 FOO/BAR", "ethereum", { fetch: fakeFetch() });
    expect(r.status).toBe(404);
    expect(r.body.liquidity_usd).toBeUndefined();
  });
});
