// HTTP routes and the background watcher for Steady Guard. Mounted by the API server.
import type { IncomingMessage } from "node:http";
import { askQuery } from "../telegraph/client.js";
import { STABLES, stableBalance, armDepeg, findDepeg, loadDepegs, prepareDepeg, saveDepegs, tickDepeg, type DepegGuard } from "./depeg.js";
import type { AdapterContext } from "../engine/types.js";
import { isAddress } from "../presign/check.js";
import { healthFactor } from "../engine/risk/health.js";
import { bump } from "../stats/counters.js";
import { sign } from "../memo/memo.js";
import {
  arm, findGuard, loadGuards, nonceAddress, nonceCloseTx, prepare, readKaminoLoan, readNonce, rpcFireDeps, saveGuards, tick, type Guard,
} from "./guard.js";
import { ASK_EVERY_MS, decideEarly } from "./early.js";

type Reply = { status: number; body: unknown };
const pubD = (d: DepegGuard) => { const { signedTx: _s, ...rest } = d; return { ...rest, signed: !!d.signedTx }; };
const pub = (g: Guard) => { const { signedTx: _s, ...rest } = g; return { ...rest, signed: !!g.signedTx }; };

/** Handles /guard routes; returns null when the path is not a guard route. */
export async function guardRoute(ctx: AdapterContext, req: IncomingMessage, url: URL, body: () => Promise<any>, allow: () => boolean): Promise<Reply | null> {
  if (!url.pathname.startsWith("/guard")) return null;
  const gs = loadGuards();

  if (req.method === "GET" && url.pathname === "/guard") {
    const wallet = url.searchParams.get("wallet") ?? "";
    if (!isAddress(wallet)) return { status: 400, body: { error: "wallet is required" } };
    return { status: 200, body: { guards: gs.filter((g) => g.wallet === wallet).map(pub), nonceAccount: await nonceAddress(wallet) } };
  }

  if (req.method === "GET" && url.pathname === "/guard/events") {
    // For the Telegram bot only: a shared key keeps the list of guarded wallets private.
    const k = process.env.GUARD_EVENTS_KEY;
    if (!k || req.headers["x-steady-key"] !== k) return { status: 401, body: { error: "not allowed" } };
    const after = url.searchParams.get("after") ?? "1970";
    const events = [
      ...gs.flatMap((g) => g.events.filter((e) => e.at > after).map((e) => ({ wallet: g.wallet, obligation: g.obligation, line: g.line, ...e }))),
      ...loadDepegs().flatMap((d) => d.events.filter((e) => e.at > after && e.kind !== "check").map((e) => ({ wallet: d.wallet, obligation: `depeg:${d.symbol}`, line: d.line, depeg: d.symbol, ...e }))),
    ];
    return { status: 200, body: { events: events.sort((a, b) => a.at.localeCompare(b.at)) } };
  }

  if (req.method === "POST" && url.pathname === "/guard/prepare") {
    const { wallet, obligation, line } = await body();
    if (!isAddress(wallet) || typeof obligation !== "string" || typeof line !== "number") return { status: 400, body: { error: "wallet, obligation and line are required" } };
    if (!allow()) return { status: 429, body: { error: "free daily limit reached" } };
    try {
      const r = await prepare(ctx, wallet, obligation, line, gs);
      if (r.step === "sign-rescue") { saveGuards(gs); return { status: 200, body: { step: r.step, transaction: r.transaction, guard: pub(r.guard) } }; }
      return { status: 200, body: r };
    } catch (e) { return { status: 400, body: { error: String((e as Error).message ?? e).slice(0, 300) } }; }
  }

  if (req.method === "POST" && url.pathname === "/guard/arm") {
    const { wallet, obligation, signed } = await body();
    if (!isAddress(wallet) || typeof obligation !== "string" || typeof signed !== "string") return { status: 400, body: { error: "wallet, obligation and signed are required" } };
    const g = findGuard(gs, wallet, obligation);
    if (!g || g.status !== "prepared") return { status: 404, body: { error: "no prepared rescue for this loan; prepare it first" } };
    const r = await arm(ctx, g, signed);
    if (!r.ok) {
      let shape = "";
      try { const { VersionedTransaction } = await import("@solana/web3.js"); const m = VersionedTransaction.deserialize(Buffer.from(signed, "base64")).message; shape = m.compiledInstructions.map((ix) => m.staticAccountKeys[ix.programIdIndex]?.toBase58().slice(0, 6) ?? "lut").join(",") + " keys=" + m.staticAccountKeys.length + " luts=" + m.addressTableLookups.length; } catch { shape = "undecodable"; }
      console.log(`guard arm failed ${wallet.slice(0, 6)}: ${r.reason} | signed ixs ${shape}`);
      return { status: 400, body: { error: r.reason } };
    }
    // The owner signed a new rescue: retire the older ones for this loan.
    for (const o of gs) if (o !== g && o.wallet === g.wallet && o.obligation === g.obligation && (o.status === "armed" || o.status === "stale" || o.status === "failed")) { o.status = "cancelled"; o.events.push({ at: new Date().toISOString(), kind: "cancelled", note: "replaced by a newer rescue the owner signed" }); }
    saveGuards(gs); bump("guardsArmed");
    return { status: 200, body: { guard: pub(g), memo: await sign({ guard: pub(g) }) } };
  }

  // ---------- depeg guard ----------
  if (req.method === "GET" && url.pathname === "/guard/depeg") {
    const wallet = url.searchParams.get("wallet") ?? "";
    if (!isAddress(wallet)) return { status: 400, body: { error: "wallet is required" } };
    const balances: Record<string, number> = {};
    await Promise.all(Object.entries(STABLES).map(async ([s, v]) => { try { balances[s] = await stableBalance(ctx, wallet, v.mint); } catch { balances[s] = 0; } }));
    return { status: 200, body: { guards: loadDepegs().filter((d) => d.wallet === wallet).map(pubD), nonceAccount: await nonceAddress(wallet), balances } };
  }
  if (req.method === "POST" && url.pathname === "/guard/depeg/prepare") {
    const { wallet, symbol, amount, line } = await body();
    if (!isAddress(wallet) || typeof symbol !== "string" || typeof amount !== "number" || typeof line !== "number") return { status: 400, body: { error: "wallet, symbol, amount and line are required" } };
    if (!allow()) return { status: 429, body: { error: "free daily limit reached" } };
    const ds = loadDepegs();
    try {
      const r = await prepareDepeg(ctx, wallet, symbol, amount, line, ds);
      if (r.step === "sign-swap") { saveDepegs(ds); return { status: 200, body: { step: r.step, transaction: r.transaction, guard: pubD(r.guard) } }; }
      return { status: 200, body: r };
    } catch (e) { console.log("depeg prepare", String((e as Error).message ?? e).slice(0, 200)); return { status: 400, body: { error: String((e as Error).message ?? e).slice(0, 200) } }; }
  }
  if (req.method === "POST" && url.pathname === "/guard/depeg/arm") {
    const { wallet, symbol, signed } = await body();
    if (!isAddress(wallet) || typeof symbol !== "string" || typeof signed !== "string") return { status: 400, body: { error: "wallet, symbol and signed are required" } };
    const ds = loadDepegs();
    const g = findDepeg(ds, wallet, symbol.toUpperCase());
    if (!g || g.status !== "prepared") return { status: 404, body: { error: "no prepared swap for this coin; prepare it first" } };
    const r = await armDepeg(ctx, ds, g, signed);
    if (!r.ok) {
      let shape = "";
      try { const { VersionedTransaction } = await import("@solana/web3.js"); const m = VersionedTransaction.deserialize(Buffer.from(signed, "base64")).message; shape = m.compiledInstructions.map((ix) => m.staticAccountKeys[ix.programIdIndex]?.toBase58().slice(0, 6) ?? "lut").join(","); } catch { shape = "undecodable"; }
      console.log(`depeg arm failed ${wallet.slice(0, 6)}: ${r.reason} | signed ixs ${shape}`);
      return { status: 400, body: { error: r.reason } };
    }
    saveDepegs(ds); bump("depegArmed");
    return { status: 200, body: { guard: pubD(g) } };
  }

  if (req.method === "POST" && url.pathname === "/guard/cancel") {
    const { wallet } = await body();
    if (!isAddress(wallet)) return { status: 400, body: { error: "wallet is required" } };
    const n = await readNonce(ctx, await nonceAddress(wallet));
    if (!n) {
      for (const g of gs.filter((x) => x.wallet === wallet && (x.status === "armed" || x.status === "prepared" || x.status === "stale"))) { g.status = "cancelled"; g.events.push({ at: new Date().toISOString(), kind: "cancelled", note: "nonce account closed by the owner" }); }
      saveGuards(gs);
      const ds = loadDepegs(); for (const d of ds.filter((x) => x.wallet === wallet && (x.status === "armed" || x.status === "prepared" || x.status === "stale"))) { d.status = "cancelled"; d.events.push({ at: new Date().toISOString(), kind: "cancelled", note: "guard account closed by the owner" }); } saveDepegs(ds);
      return { status: 200, body: { cancelled: true } };
    }
    return { status: 200, body: { transaction: await nonceCloseTx(ctx, wallet), note: "Sign and send to close the nonce account. That cancels the signed rescue for good and returns the rent." } };
  }

  return { status: 404, body: { error: "guard routes: GET /guard?wallet=, POST /guard/prepare, POST /guard/arm, POST /guard/cancel, GET /guard/events" } };
}

/** Telegraph miner that independently verifies Solana transactions (CRYPTO_TRANSFER_VERIFY_GENERAL, free-form query). */
const VERIFY_MINER = process.env.GUARD_VERIFY_MINER ?? "8453";

/** Background watcher: every 45 seconds, check armed guards, fire at the line or early on agreed market prices. */
export function startGuardJobs(ctx: AdapterContext, everyMs = 45_000): void {
  const deps = rpcFireDeps(ctx);
  const lastAsk = new Map<string, number>();
  let running = false;
  const early = async (g: Guard, h: number): Promise<string | null> => {
    const k = `${g.wallet}:${g.obligation}`;
    if (Date.now() - (lastAsk.get(k) ?? 0) < ASK_EVERY_MS) return null;
    const { loan } = await readKaminoLoan(ctx, g.wallet, g.obligation);
    if (!loan) return null;
    const d = await decideEarly(loan, healthFactor(loan), g.line);
    if (d.checks.length) {
      lastAsk.set(k, Date.now()); bump("guardPriceChecks");
      g.lastEarly = { at: new Date().toISOString(), chainHealth: h, projected: d.projected, fire: d.fire, costUsd: d.costUsd, checks: d.checks };
    }
    if (d.fire) bump("guardEarlyFires");
    return d.fire ? d.reason ?? null : null;
  };
  setInterval(async () => {
    if (running) return; running = true;
    try {
      const gs = loadGuards();
      const ds = loadDepegs();
      if (ds.some((d) => d.status === "armed")) { const ch = await tickDepeg(ctx, ds, deps); for (const d of ch) if (d.status === "fired") bump("depegFires"); if (ch.length) saveDepegs(ds); }
      const confirmLater = gs.filter((g) => g.status === "fired" && g.firedSignature && !g.independent && (g.independentTries ?? 0) < 3);
      if (!gs.some((g) => g.status === "armed" || g.status === "cancelled") && !confirmLater.length) return;
      const changed = await tick(ctx, gs, deps, early);
      for (const g of changed) if (g.status === "fired") bump("guardRescues");
      // Ask an independent Telegraph miner whether the rescue settled, so the proof does not rest on Steady alone.
      for (const g of gs.filter((x) => x.status === "fired" && x.firedSignature && !x.independent && (x.independentTries ?? 0) < 3)) {
        g.independentTries = (g.independentTries ?? 0) + 1;
        const sig = g.firedSignature!;
        const a = await askQuery("CRYPTO_TRANSFER_VERIFY_GENERAL", `Did Solana transaction ${sig} settle? chain=solana tx_hash=${sig}`, VERIFY_MINER);
        const answer = typeof a.result === "object" && a.result ? String((a.result as { answer?: unknown }).answer ?? "") : String(a.result ?? "");
        if (a.ok && /succeeded|finalized|confirmed/i.test(answer)) g.independent = { minerId: VERIFY_MINER, answer: answer.slice(0, 220), signalHash: a.signalHash, costUsd: a.costUsd, at: new Date().toISOString() };
      }
      saveGuards(gs);
    } catch (e) { console.error("guard tick", String(e).slice(0, 200)); }
    finally { running = false; }
  }, everyMs);
}
