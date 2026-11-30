import { beforeEach, describe, expect, it } from "vitest";
import { clearExponentCache, exponentAdapter, EXPONENT_MARKETS_URL } from "./exponent.js";
import { exponentFindings } from "../advice/rules.js";
import type { AdapterContext } from "../types.js";

const PT = "PTmint1111111111111111111111111111111111111";
const YT = "YTmint1111111111111111111111111111111111111";
const UND = "UNDmint111111111111111111111111111111111111";
const NOW = new Date("2026-11-30T00:00:00Z");
const ts = (iso: string) => Math.floor(Date.parse(iso) / 1000);

const market = (maturity: string) => ({
  vaultAddress: "v", ticker: "fragSOL", ptMint: PT, ytMint: YT,
  underlyingAsset: { mint: UND, ticker: "SOL", decimals: 9 },
  ptPriceInAsset: 0.9, ytPriceInAsset: 0.1, impliedApy: 0.08, maturityDateUnixTs: ts(maturity), marketStatus: "active",
});

function tokenAcc(mint: string, ui: number) {
  return { pubkey: "acc" + mint.slice(0, 2), account: { data: { parsed: { info: { mint, owner: "w", state: "initialized", tokenAmount: { amount: String(ui * 1e9), decimals: 9, uiAmountString: String(ui) } } } } } };
}

function makeCtx(opts: { mints: [string, number][]; markets?: unknown; apiFail?: boolean }): { ctx: AdapterContext; calls: string[] } {
  const calls: string[] = [];
  const f = async (url: any, init?: any) => {
    const u = String(url);
    calls.push(u);
    if (u === EXPONENT_MARKETS_URL) return opts.apiFail ? new Response("x", { status: 500 }) : new Response(JSON.stringify(opts.markets ?? []));
    if (u.includes("price/v3")) return new Response(JSON.stringify({ [UND]: { usdPrice: 100 } }));
    const body = JSON.parse(init.body);
    if (body.method === "getTokenAccountsByOwner") {
      const value = body.params[1].programId.startsWith("Tokenkeg") ? opts.mints.map(([m, a]) => tokenAcc(m, a)) : [];
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: 5 }, value } }));
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { message: "nope" } }));
  };
  return { ctx: { heliusRpcUrl: "https://rpc/?api-key=SECRET", fetch: f as typeof fetch, now: () => NOW }, calls };
}

describe("exponent adapter", () => {
  beforeEach(() => clearExponentCache());

  it("matches PT and YT, prices them and computes days to maturity", async () => {
    const { ctx } = makeCtx({ mints: [[PT, 2], [YT, 3], ["OTHER", 9]], markets: [market("2027-01-12T00:00:00Z")] });
    const r = await exponentAdapter.read("w", ctx);
    expect(r.positions.map((p) => p.symbol).sort()).toEqual(["PT-fragSOL", "YT-fragSOL"]);
    const pt = r.positions.find((p) => p.extra?.side === "PT")!;
    expect(pt.usd).toBeCloseTo(2 * 0.9 * 100, 6);
    expect(pt.extra).toMatchObject({ market: "fragSOL", daysToMaturity: 43, expired: false, impliedApy: 0.08, underlyingMint: UND });
    expect(pt.sources.map((s) => s.kind)).toEqual(expect.arrayContaining(["chain", "protocol_api", "price_api"]));
    expect(r.gaps.join(" ")).toContain("deposited YT positions are not read yet");
    expect(JSON.stringify(r)).not.toContain("SECRET");
  });

  it("returns nothing for a wallet with no Exponent tokens", async () => {
    const { ctx } = makeCtx({ mints: [["OTHER", 1]], markets: [market("2027-01-12T00:00:00Z")] });
    const r = await exponentAdapter.read("w", ctx);
    expect(r.positions).toEqual([]);
    expect(r.gaps).toEqual([]);
  });

  it("states a plain gap when the markets API fails", async () => {
    const { ctx } = makeCtx({ mints: [[PT, 1]], apiFail: true });
    const r = await exponentAdapter.read("w", ctx);
    expect(r.positions).toEqual([]);
    expect(r.gaps[0]).toMatch(/Exponent markets could not be read/);
    expect(r.gaps[0]).not.toMatch(/HTTP|500/);
  });

  it("caches the market list for 10 minutes", async () => {
    const { ctx, calls } = makeCtx({ mints: [[PT, 1]], markets: [market("2027-01-12T00:00:00Z")] });
    await exponentAdapter.read("w", ctx);
    await exponentAdapter.read("w", ctx);
    expect(calls.filter((u) => u === EXPONENT_MARKETS_URL).length).toBe(1);
  });
});

describe("exponent findings", () => {
  async function findings(maturity: string) {
    clearExponentCache();
    const { ctx } = makeCtx({ mints: [[PT, 1], [YT, 1]], markets: [market(maturity)] });
    const r = await exponentAdapter.read("w", ctx);
    return exponentFindings(r.positions);
  }
  const by = (fs: Awaited<ReturnType<typeof findings>>, code: string) => fs.find((f) => f.code === code);

  it("YT far from maturity is medium, PT is info", async () => {
    const fs = await findings("2027-01-12T00:00:00Z");
    expect(by(fs, "exponent_yt_idle")).toMatchObject({ severity: "medium", title: "YT-fragSOL is worth nothing after 12 Jan 2027 (43 days) and earns nothing while it sits in your wallet" });
    expect(by(fs, "exponent_pt_maturity")).toMatchObject({ severity: "info", title: "PT-fragSOL redeems on 12 Jan 2027 (43 days)" });
    expect(by(fs, "exponent_yt_idle")!.numbers).toMatchObject({ amount: 1, daysToMaturity: 43, impliedApy: 0.08 });
    expect(by(fs, "exponent_yt_idle")!.fix).toBeUndefined();
  });

  it("YT within 14 days is high", async () => {
    const fs = await findings("2026-12-10T00:00:00Z");
    expect(by(fs, "exponent_yt_idle")!.severity).toBe("high");
  });

  it("expired YT is high and expired PT is medium", async () => {
    const fs = await findings("2026-11-01T00:00:00Z");
    expect(by(fs, "exponent_yt_expired")).toMatchObject({ severity: "high", title: "YT-fragSOL has expired and is worth nothing now" });
    expect(by(fs, "exponent_pt_matured")).toMatchObject({ severity: "medium", title: "PT-fragSOL has matured; redeem it on Exponent" });
  });
});
