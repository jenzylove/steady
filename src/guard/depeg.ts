// Depeg Guard: the owner signs, in advance, a swap out of a stablecoin they hold (durable nonce, so it does not expire).
// Steady sends that exact signed swap only when three different Telegraph price miners (CRYPTO_PRICE_USD, all three
// within 1%) agree the coin has fallen to the owner's line. Lending oracles and most wallets keep showing $1 for a
// stablecoin until well after the market has moved; the miners' agreed market price is what fires it, so Telegraph
// decides. A free market price is only a pre filter that decides when it is worth paying for the miners.
// The swap's minimum output is fixed at signing (the owner's floor), so it can never sell below it.
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  AddressLookupTableAccount, ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import type { AdapterContext } from "../engine/types.js";
import { RESCUE_DEXES } from "../fix/kamino-sdk.js";
import { askPrice, usedMiners, type PriceAsk } from "./early.js";
import { messageHash, nonceAddress, nonceCreateTx, readNonce, simulateSigned, checkSigned, type FireDeps } from "./guard.js";

export const DEPEG_FILE = process.env.DEPEG_PATH ?? resolve(process.env.GUARD_PATH ? dirname(process.env.GUARD_PATH) : resolve(process.cwd(), "data"), "depeg.json");
const JUP = "https://lite-api.jup.ag/swap/v1";
const JUP_PRICE = "https://lite-api.jup.ag/price/v3";

/** Stablecoins a depeg guard can protect, and what each is swapped into. */
export const STABLES: Record<string, { mint: string; decimals: number; out: string }> = {
  USDC: { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, out: "USDT" },
  USDT: { mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", decimals: 6, out: "USDC" },
  PYUSD: { mint: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", decimals: 6, out: "USDC" },
};
export const MIN_LINE = 0.9, MAX_LINE = 1.005; // above $1 only for a test fire the owner chooses on purpose
export const DEFAULT_FLOOR = 0.9; // the signed swap never sells for less than 90 cents per coin
export const PREFILTER = 0.006; // pay for miners only when the free price is within 0.6 cents of the line
export const ASK_EVERY_MS = 2 * 60_000;

export type DepegStatus = "prepared" | "armed" | "fired" | "failed" | "stale" | "cancelled";
export interface DepegEvent { at: string; kind: "armed" | "fired" | "failed" | "stale" | "cancelled" | "check"; note: string; signature?: string | undefined }
export interface DepegCheck { at: string; free?: number | undefined; market?: number | undefined; agreed: boolean; signals: string[]; miners?: string[] | undefined; costUsd: number; fire: boolean }
export interface DepegGuard {
  kind: "depeg";
  wallet: string;
  symbol: string;
  mint: string;
  amount: number; // UI units of the stablecoin the swap sells
  outSymbol: string;
  outMint: string;
  line: number; // fire when the agreed market price is at or below this
  floor: number; // minimum output per coin, fixed in the signed swap
  nonceAccount: string;
  nonceValue: string;
  preparedMessage: string;
  summary: string;
  signedTx?: string | undefined;
  status: DepegStatus;
  createdAt: string;
  lastCheck?: DepegCheck | undefined;
  lastAskAt?: string | undefined;
  lastSimAt?: string | undefined;
  firedSignature?: string | undefined;
  events: DepegEvent[];
}

// ---------- store ----------
export function loadDepegs(file = DEPEG_FILE): DepegGuard[] {
  try { return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as DepegGuard[]) : []; } catch { return []; }
}
export function saveDepegs(ds: DepegGuard[], file = DEPEG_FILE): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(ds, null, 1));
  renameSync(`${file}.tmp`, file);
}
export const findDepeg = (ds: DepegGuard[], wallet: string, symbol?: string) =>
  ds.filter((d) => d.wallet === wallet && (!symbol || d.symbol === symbol) && d.status !== "cancelled").at(-1);

// ---------- chain helpers ----------
async function rpc<T>(ctx: AdapterContext, method: string, params: unknown[]): Promise<T> {
  const r = await ctx.fetch(ctx.heliusRpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = (await r.json()) as { result?: T; error?: { message: string } };
  if (j.error) throw new Error(j.error.message);
  return j.result as T;
}

/** The owner's balance of one mint, in UI units (classic token program). */
export async function stableBalance(ctx: AdapterContext, wallet: string, mint: string): Promise<number> {
  const r = await rpc<{ value: { account: { data: { parsed: { info: { tokenAmount: { uiAmount: number | null } } } } } }[] }>(ctx, "getTokenAccountsByOwner", [wallet, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }]);
  return r.value.reduce((s, a) => s + (a.account.data.parsed.info.tokenAmount.uiAmount ?? 0), 0);
}

/** Free market price from Jupiter, used only to decide when the miners are worth asking. */
export async function freePrice(ctx: AdapterContext, mint: string): Promise<number | undefined> {
  try {
    const j = (await (await ctx.fetch(`${JUP_PRICE}?ids=${mint}`)).json()) as Record<string, { usdPrice?: number }>;
    const p = j[mint]?.usdPrice;
    return typeof p === "number" && p > 0 ? p : undefined;
  } catch { return undefined; }
}

type JupIx = { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string };
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const MEMO_TEXT = "Steady depeg guard. This swap was signed by the owner and is sent only when three different Telegraph price miners agree the coin hit the owner line. steady.jdollar.site ";
const memoIx = (n: number) => new TransactionInstruction({ programId: MEMO, keys: [], data: Buffer.from(MEMO_TEXT.repeat(Math.ceil(n / MEMO_TEXT.length) + 1).slice(0, n), "utf8") });
const toIx = (i: JupIx) => new TransactionInstruction({ programId: new PublicKey(i.programId), keys: i.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })), data: Buffer.from(i.data, "base64") });

/** Build the swap out of the stablecoin with a durable nonce first and a fixed minimum output. Returns base64. */
export async function buildDepegSwap(ctx: AdapterContext, wallet: string, from: { mint: string; decimals: number }, outMint: string, amount: number, floor: number, nonce: { account: string; value: string }): Promise<{ tx: string; outAmount: number }> {
  const raw = BigInt(Math.floor(amount * 10 ** from.decimals));
  // Slippage wide enough that the minimum output equals the owner's floor, so the swap still lands in a real depeg.
  const slip = Math.max(50, Math.min(2500, Math.round((1 - floor) * 10_000)));
  let lastErr = "no route";
  for (const maxAccounts of [32, 24, 20, 16]) {
    const qr = await ctx.fetch(`${JUP}/quote?inputMint=${from.mint}&outputMint=${outMint}&amount=${raw}&slippageBps=${slip}&maxAccounts=${maxAccounts}&dexes=${encodeURIComponent(RESCUE_DEXES.join(","))}`);
    const q = (await qr.json()) as { outAmount?: string; error?: string };
    if (!q.outAmount) { lastErr = q.error ?? "no route"; continue; }
    const r = (await (await ctx.fetch(`${JUP}/swap-instructions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ quoteResponse: q, userPublicKey: wallet, wrapAndUnwrapSol: false }) })).json()) as
      { swapInstruction?: JupIx; setupInstructions?: JupIx[]; cleanupInstruction?: JupIx | null; computeBudgetInstructions?: JupIx[]; addressLookupTableAddresses?: string[]; error?: string };
    if (!r.swapInstruction) { lastErr = r.error ?? "no swap instruction"; continue; }
    const owner = new PublicKey(wallet);
    const ixs: TransactionInstruction[] = [
      // AdvanceNonce must be first for a durable nonce transaction.
      SystemProgram.nonceAdvance({ noncePubkey: new PublicKey(nonce.account), authorizedPubkey: owner }),
      ...(r.setupInstructions ?? []).map(toIx), toIx(r.swapInstruction), ...(r.cleanupInstruction ? [toIx(r.cleanupInstruction)] : []),
      // Our own compute budget and priority fee, so Phantom does not insert its own ahead of AdvanceNonce.
      ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 2_000 }),
    ];
    const luts: AddressLookupTableAccount[] = [];
    for (const a of r.addressLookupTableAddresses ?? []) {
      const info = await rpc<{ value: { data: [string, string] } | null }>(ctx, "getAccountInfo", [a, { encoding: "base64" }]);
      if (info.value) luts.push(new AddressLookupTableAccount({ key: new PublicKey(a), state: AddressLookupTableAccount.deserialize(Buffer.from(info.value.data[0], "base64")) }));
    }
    const build = (memo: number) => {
      const all = memo > 0 ? [...ixs, memoIx(memo)] : ixs;
      return new VersionedTransaction(new TransactionMessage({ payerKey: owner, recentBlockhash: nonce.value, instructions: all }).compileToV0Message(luts)).serialize();
    };
    let bytes = build(0);
    if (bytes.length > 1232) { lastErr = "too large"; continue; }
    // Fill the transaction to just under the size limit with a plain memo. A wallet that rewrites transactions it can
    // simulate (adding its own checks, moving compute budget first) then has no room, so it signs exactly what was
    // prepared and AdvanceNonce stays first.
    const room = 1232 - bytes.length - 36; // memo program key and instruction header
    if (room > 0) { let n = room; for (let k = 0; k < 4; k++) { const b = build(n); const gap = 1232 - b.length; if (gap >= 0 && gap <= 12) { bytes = b; break; } n += gap - 6; if (n <= 0) break; } }
    return { tx: Buffer.from(bytes).toString("base64"), outAmount: Number(q.outAmount) / 1e6 };
  }
  throw new Error(`the swap could not be built (${lastErr})`);
}

export type DepegPrepare =
  | { step: "create-nonce"; transaction: string; nonceAccount: string; note: string }
  | { step: "sign-swap"; transaction: string; guard: DepegGuard };

export async function prepareDepeg(ctx: AdapterContext, wallet: string, symbol: string, amount: number, line: number, ds: DepegGuard[], floor = DEFAULT_FLOOR): Promise<DepegPrepare> {
  const s = STABLES[symbol.toUpperCase()];
  if (!s) throw new Error(`Steady can guard ${Object.keys(STABLES).join(", ")} for now`);
  if (!(line >= MIN_LINE && line <= MAX_LINE)) throw new Error(`the line must be between ${MIN_LINE} and ${MAX_LINE}`);
  if (!(amount > 0)) throw new Error("amount must be above zero");
  const bal = await stableBalance(ctx, wallet, s.mint);
  if (bal + 1e-9 < amount) throw new Error(`this wallet holds ${bal} ${symbol.toUpperCase()}, less than ${amount}`);
  const nonceAccount = await nonceAddress(wallet);
  const nonce = await readNonce(ctx, nonceAccount);
  if (!nonce) return { step: "create-nonce", transaction: await nonceCreateTx(ctx, wallet), nonceAccount, note: "Creates the guard account (about 0.0015 SOL rent, returned when you cancel). Sign and send this first." };
  if (nonce.authority !== wallet) throw new Error("the guard account is controlled by another key");
  const out = STABLES[s.out]!;
  const built = await buildDepegSwap(ctx, wallet, s, out.mint, amount, floor, { account: nonceAccount, value: nonce.value });
  const sym = symbol.toUpperCase();
  const g: DepegGuard = {
    kind: "depeg", wallet, symbol: sym, mint: s.mint, amount, outSymbol: s.out, outMint: out.mint, line, floor,
    nonceAccount, nonceValue: nonce.value, preparedMessage: messageHash(built.tx),
    summary: line > 1
      ? `Test fire: the line is above $1, so this swaps ${amount} ${sym} into ${s.out} as soon as three Telegraph price miners agree on the price, never for less than ${floor} each.`
      : `When three different Telegraph price miners agree ${sym} has fallen to $${line} or below, Steady sends this swap of ${amount} ${sym} into ${s.out}. It can never sell for less than $${floor} each.`,
    status: "prepared", createdAt: new Date().toISOString(), events: [],
  };
  // Only an unsigned draft is replaced here; an armed guard is retired in armDepeg, after the owner signs.
  for (let i = ds.length - 1; i >= 0; i--) { const d = ds[i]!; if (d.wallet === wallet && d.symbol === sym && d.status === "prepared") ds.splice(i, 1); }
  ds.push(g);
  return { step: "sign-swap", transaction: built.tx, guard: g };
}

export async function armDepeg(ctx: AdapterContext, ds: DepegGuard[], g: DepegGuard, signedB64: string): Promise<{ ok: boolean; reason?: string }> {
  const c = checkSigned(signedB64, g.wallet, g.preparedMessage);
  if (!c.ok) return c;
  const sim = await simulateSigned(ctx, signedB64);
  if (!sim.ok) { console.log(`depeg arm sim failed ${g.wallet.slice(0, 6)}: ${sim.err}`); return { ok: false, reason: "the signed swap does not land right now" }; }
  g.signedTx = signedB64; g.status = "armed"; g.lastSimAt = new Date().toISOString();
  g.events.push({ at: new Date().toISOString(), kind: "armed", note: `armed at line $${g.line} for ${g.amount} ${g.symbol}` });
  for (const o of ds) if (o !== g && o.wallet === g.wallet && o.symbol === g.symbol && (o.status === "armed" || o.status === "stale" || o.status === "failed")) {
    o.status = "cancelled"; o.events.push({ at: new Date().toISOString(), kind: "cancelled", note: "replaced by a newer swap the owner signed" });
  }
  return { ok: true };
}

export interface DepegDeps extends FireDeps { free?: (mint: string) => Promise<number | undefined>; ask?: PriceAsk }

/** Decide from the miners alone: fire only when all three agree and the agreed price is at or below the line. */
export async function decideDepeg(symbol: string, line: number, ask: PriceAsk = askPrice): Promise<DepegCheck> {
  const q = await ask(symbol);
  const signals = q.answers.filter((a) => a.used && a.signalHash).map((a) => a.signalHash!);
  const market = q.agreed ? q.value : undefined;
  return { at: new Date().toISOString(), market, agreed: q.agreed && market !== undefined, signals, miners: usedMiners(q), costUsd: q.costUsd, fire: q.agreed && market !== undefined && market <= line };
}

/** One pass over armed depeg guards. */
export async function tickDepeg(ctx: AdapterContext, ds: DepegGuard[], deps: DepegDeps, now = new Date(), simEveryMs = 30 * 60_000): Promise<DepegGuard[]> {
  const changed: DepegGuard[] = [];
  const free = deps.free ?? ((m: string) => freePrice(ctx, m));
  const sim1 = deps.simulate ?? ((tx: string) => simulateSigned(ctx, tx));
  for (const g of ds.filter((x) => x.status === "armed" && x.signedTx)) {
    try {
      const p = await free(g.mint);
      const near = p === undefined || p <= g.line + PREFILTER;
      const due = !g.lastAskAt || now.getTime() - Date.parse(g.lastAskAt) >= ASK_EVERY_MS;
      if (near && due) {
        const c = await decideDepeg(g.symbol, g.line, deps.ask);
        c.free = p; g.lastCheck = c; g.lastAskAt = now.toISOString(); changed.push(g);
        if (c.fire) {
          const sim = await sim1(g.signedTx!);
          if (!sim.ok) { g.status = "stale"; g.events.push({ at: now.toISOString(), kind: "stale", note: "the miners agreed the price hit the line, but the signed swap no longer lands; sign a new one" }); continue; }
          const sig = await deps.send(g.signedTx!);
          const ok = await deps.confirm(sig);
          g.status = ok ? "fired" : "failed"; g.firedSignature = sig;
          g.events.push({ at: new Date().toISOString(), kind: ok ? "fired" : "failed", signature: sig,
            note: `three different Telegraph price miners (${(c.miners ?? []).join(", ")}) agreed ${g.symbol} is $${c.market!.toFixed(4)}, at or below the line $${g.line}; swapped ${g.amount} ${g.symbol} into ${g.outSymbol}${ok ? "" : " (did not confirm)"}. Signals ${c.signals.map((s) => s.slice(0, 10)).join(", ")}` });
          continue;
        }
      }
      if (!g.lastSimAt || now.getTime() - Date.parse(g.lastSimAt) > simEveryMs) {
        const sim = await sim1(g.signedTx!);
        g.lastSimAt = now.toISOString();
        if (!sim.ok) { g.status = "stale"; g.events.push({ at: now.toISOString(), kind: "stale", note: "the signed swap stopped landing; sign a new one" }); }
        changed.push(g);
      }
    } catch (e) { console.error("depeg tick", String(e).slice(0, 160)); }
  }
  return changed;
}
