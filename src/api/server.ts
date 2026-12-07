// Steady API: advice, fix building, check before signing, ledger, miner status, and Guard. Never holds a key; the only
// transaction it ever sends is a rescue the owner signed in advance through Guard.
import "dotenv/config";
import { scrub } from "../engine/adapters/util.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { makeContext } from "../engine/context.js";
import { readPortfolio } from "../engine/portfolio.js";
import { advise } from "../engine/advice/advise.js";
import { buildFix } from "../fix/build.js";
import { presign, isAddress } from "../presign/check.js";
import { sign, verify, canonical, type Signed } from "../memo/memo.js";
import { privateKeyToAccount } from "viem/accounts";
import { VersionedTransaction } from "@solana/web3.js";
import { spend } from "../telegraph/client.js";
import type { Advice, FixSpec } from "../engine/advice/types.js";
import { withinRecommended } from "../fix/recommend.js";
import { startLedgerJobs } from "../ledger/jobs.js";
import { Ledger } from "../ledger/store.js";
import { makeStats } from "../stats/aggregate.js";
import { bump } from "../stats/counters.js";
import { makeLimiter, parsePartners, type Verdict } from "./limits.js";
import { guardRoute, startGuardJobs } from "../guard/routes.js";
import { booksRoute } from "../acp/books.js";
import { missedSol, readNetwork, validatorHealth } from "../engine/validators.js";
import { COINS, exitCostPct, stablecoinHealth } from "../engine/stablecoins.js";

const ctx = makeContext();
const ORIGINS = (process.env.ALLOWED_ORIGINS ?? "*").split(",");
const FREE_RUNS = Number(process.env.FREE_RUNS_PER_DAY ?? "20");
const GLOBAL_PER_MIN = Number(process.env.HEAVY_CALLS_PER_MIN ?? "30");
const limiter = makeLimiter({ freePerDay: FREE_RUNS, perMinute: GLOBAL_PER_MIN, partners: parsePartners(process.env.PARTNER_KEYS) });

/** The client IP as the last proxy saw it. Railway appends the real address, so the first entries are caller controlled. */
function clientIp(req: IncomingMessage): string {
  const hops = String(req.headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return hops.at(-1) ?? req.socket.remoteAddress ?? "?";
}

/** Free daily runs per IP, a larger allowance per partner key, and one global ceiling per minute. */
function check(req: IncomingMessage): Verdict {
  const key = req.headers["x-steady-key"];
  const v = limiter(clientIp(req), typeof key === "string" && key ? key : undefined);
  if (v.ok && v.partner) bump(`partner:${v.partner}`);
  return v;
}
const allow = (req: IncomingMessage) => check(req).ok;

async function body(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) { chunks.push(c as Buffer); if (chunks.reduce((s, x) => s + x.length, 0) > 200_000) throw new Error("body too large"); }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

function send(res: ServerResponse, status: number, data: unknown, origin?: string) {
  res.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": ORIGINS.includes("*") ? "*" : (origin && ORIGINS.includes(origin) ? origin : ORIGINS[0]!),
    "access-control-allow-headers": "content-type, x-steady-key",
    "access-control-allow-methods": "GET,POST,OPTIONS",
  });
  res.end(JSON.stringify(data));
}

function steadySigner(): string | undefined {
  return process.env.MEMO_SIGNER_KEY ? privateKeyToAccount(process.env.MEMO_SIGNER_KEY as `0x${string}`).address : undefined;
}

async function recommendedBy(m: Signed<Advice> | undefined, wallet: string, fix: FixSpec): Promise<boolean> {
  const steady = steadySigner();
  if (!m?.body || !steady || m.signer?.toLowerCase() !== steady.toLowerCase()) return false;
  if (!(await verify(m).catch(() => false))) return false;
  if (m.body.wallet !== wallet || Date.now() - Date.parse(m.body.at) > 6 * 3600_000) return false;
  return (m.body.findings ?? []).some((f) => !!f.fix && withinRecommended(f.fix, fix));
}



// GET /stats: the background work in counts, each block with the time it was read. Free, read only.
const stats = makeStats({
  fetch, now: Date.now, spend, bootedAt: new Date().toISOString(),
  ledger: () => { const l = new Ledger(); return { entries: l.load(), lines: l.lines() }; },
  node: process.env.TELEGRAPH_NODE ?? "https://devnode.telegraphprotocol.com",
  minerUrl: process.env.MINER_URL ?? "https://steady-miner-production.up.railway.app",
  botUrl: process.env.BOT_STATS_URL ?? "https://steady-bot-production.up.railway.app",
});

const server = createServer(async (req, res) => {
  const origin = req.headers.origin;
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "OPTIONS") return send(res, 204, {}, origin);
    if (url.pathname === "/health") return send(res, 200, { ok: true, spend: spend() }, origin);

    const booked = await booksRoute(req, url, () => body(req));
    if (booked) return send(res, booked.status, booked.body, origin);
    const guarded = await guardRoute(ctx, req, url, () => body(req), () => allow(req));
    if (guarded) return send(res, guarded.status, guarded.body, origin);

    if (req.method === "POST" && url.pathname === "/advise") {
      const { wallet } = await body(req);
      if (!isAddress(wallet)) return send(res, 400, { error: "not a Solana address" }, origin);
      { const v = check(req); if (!v.ok) return send(res, 429, { error: v.reason }, origin); }
      const a = await advise(wallet, ctx);
      bump("walletChecks");
      return send(res, 200, { advice: a, memo: await sign(a) }, origin);
    }

    if (req.method === "POST" && url.pathname === "/fix") {
      const { wallet, fix, adviceMemo } = (await body(req)) as { wallet: string; fix: FixSpec; adviceMemo?: Signed<Advice> };
      if (!isAddress(wallet) || !fix?.action) return send(res, 400, { error: "wallet and fix are required" }, origin);
      { const v = check(req); if (!v.ok) return send(res, 429, { error: v.reason }, origin); }
      const p = await readPortfolio(wallet, ctx);
      const built = await buildFix(ctx, wallet, fix, p.positions);
      if (built.transaction) bump("fixesBuilt");
      // Sign only a fix Steady itself recommended: it must sit in a signed advice memo for this wallet from the last 6 hours.
      const recommended = await recommendedBy(adviceMemo, wallet, fix);
      const memo = recommended && !built.unsupported
        ? await sign({ wallet, fix, recommendedIn: adviceMemo!.digest, builder: built.builder, summary: built.summary ?? null, simulation: built.simulation ?? null })
        : null;
      return send(res, 200, { built, memo, memoNote: memo ? undefined : recommended ? "not built, so nothing to sign" : "Steady signs only fixes from its own signed advice for this wallet" }, origin);
    }

    if (req.method === "POST" && url.pathname === "/presign") {
      const { wallet, transaction, history, cluster = "mainnet" } = await body(req);
      if (!isAddress(wallet) || typeof transaction !== "string") return send(res, 400, { error: "wallet and base64 transaction are required" }, origin);
      if (cluster !== "mainnet" && cluster !== "devnet") return send(res, 400, { error: "cluster must be mainnet or devnet" }, origin);
      { const v = check(req); if (!v.ok) return send(res, 429, { error: v.reason }, origin); }
      try { VersionedTransaction.deserialize(Buffer.from(transaction, "base64")); } catch { return send(res, 400, { error: "that is not a Solana transaction" }, origin); }
      const r = await presign(ctx, transaction, wallet, { history: Array.isArray(history) ? history : [], cluster });
      bump("txChecks");
      return send(res, 200, { result: r, memo: await sign({ wallet, result: r }) }, origin);
    }

    if (req.method === "POST" && url.pathname === "/verify") {
      // Recomputes the digest from the body and recovers the signer; valid only if both hold and the signer is Steady's key.
      const { memo } = (await body(req)) as { memo?: Signed<unknown> };
      if (!memo?.body || !memo.digest || !memo.signature || !memo.signer) return send(res, 400, { error: "memo with body, digest, signer and signature is required" }, origin);
      const steady = process.env.MEMO_SIGNER_KEY ? privateKeyToAccount(process.env.MEMO_SIGNER_KEY as `0x${string}`).address : undefined;
      const intact = await verify(memo).catch(() => false);
      const fromSteady = !!steady && memo.signer.toLowerCase() === steady.toLowerCase();
      return send(res, 200, { valid: intact && fromSteady, intact, fromSteady, steadySigner: steady }, origin);
    }

    if (req.method === "GET" && url.pathname === "/validator") {
      // One validator's health against the network, from chain reads only. No wallet needed.
      const vote = url.searchParams.get("vote") ?? "";
      if (!isAddress(vote)) return send(res, 400, { error: "that is not a Solana address" }, origin);
      { const v = check(req); if (!v.ok) return send(res, 429, { error: v.reason }, origin); }
      const net = await readNetwork(ctx);
      try {
        const h = await validatorHealth(ctx, vote, net);
        const median = [...net.median.entries()].map(([epoch, perSol]) => ({ epoch, perSol }));
        bump("validatorChecks");
        return send(res, 200, { health: h, median, epochDays: net.epochDays, missedPer1000Sol: missedSol(h, 1000, net), offlineCount: [...net.rows.values()].filter((r) => r.offline).length, offlineSol: Math.round([...net.rows.values()].filter((r) => r.offline).reduce((t, r) => t + r.activatedStake, 0) / 1e9) }, origin);
      } catch { return send(res, 404, { error: "that address is not a Solana validator's vote account" }, origin); }
    }

    if (req.method === "GET" && url.pathname === "/stablecoins") {
      // Backing, peg and exit cost for USDC, USDT and PYUSD. Reserve answers are bought once and reused for 6 hours.
      const coins = await stablecoinHealth(ctx);
      const exits = await Promise.all(COINS.map(async (c) => ({ symbol: c.symbol, at10k: await exitCostPct(ctx, c, 10_000), at1m: await exitCostPct(ctx, c, 1_000_000) })));
      return send(res, 200, { coins: coins.map((h) => ({ ...h, exit: exits.find((e) => e.symbol === h.symbol) })) }, origin);
    }

    if (req.method === "GET" && url.pathname === "/stats") return send(res, 200, await stats(), origin);

    if (req.method === "GET" && url.pathname === "/ledger") {
      const { Ledger } = await import("../ledger/store.js");
      const l = new Ledger();
      const { loadEdge, edgeSummary } = await import("../ledger/edge.js");
      const edge = loadEdge();
      return send(res, 200, { entries: l.load(), anchors: l.anchors(), edge: { ...edgeSummary(edge), loans: edge } }, origin);
    }

    return send(res, 404, { error: "routes: POST /advise, POST /fix, POST /presign, POST /verify, GET /ledger, GET /stats, GET /health" }, origin);
  } catch (e) {
    console.error("request failed", req.url?.split("?")[0], scrub(String(e)).slice(0, 300));
    if (e instanceof SyntaxError) return send(res, 400, { error: "the request body is not valid JSON" }, origin);
    return send(res, 500, { error: "Steady could not finish this one. Check what you sent, or try again in a minute." }, origin);
  }
});

const port = Number(process.env.PORT ?? 8788);
server.listen(port, () => console.log(`steady api on :${port}`));
if (process.env.LEDGER_JOBS !== "off") startLedgerJobs(ctx);
if (process.env.GUARD_JOBS !== "off") startGuardJobs(ctx);
