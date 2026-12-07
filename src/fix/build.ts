// Build the exact transaction for a fix and simulate it on mainnet before anyone signs. Never signs or sends.
import { scrub } from "../engine/adapters/util.js";
import { Authorized, Lockup, PublicKey, StakeProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { createRevokeInstruction, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import type { AdapterContext, Position } from "../engine/types.js";
import type { FixSpec } from "../engine/advice/types.js";
import { kaminoRepay, kaminoWithdraw } from "./kamino-sdk.js";
import { jup, marginfiRepay } from "./marginfi.js";
import { P2P_VALIDATOR, readPools, STAKE_POOLS } from "../engine/staking.js";
import { depositSolTx } from "./stakepool.js";
import { SOL_MINT } from "../engine/adapters/lib.js";

const KTX = "https://api.kamino.finance/ktx/klend";
const JUP = "https://lite-api.jup.ag/swap/v1";

export interface Simulation { ok: boolean; err?: string | undefined; unitsConsumed?: number | undefined; logsTail: string[] }
export interface BuiltFix { fix: FixSpec; transaction?: string | undefined; simulation?: Simulation | undefined; unsupported?: string | undefined; builder: string; summary?: string | undefined }

async function rpc<T>(ctx: AdapterContext, method: string, params: unknown[]): Promise<T> {
  const res = await ctx.fetch(ctx.heliusRpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = (await res.json()) as { result?: T; error?: { message: string } };
  if (j.error) throw new Error(j.error.message);
  return j.result as T;
}

export async function simulate(ctx: AdapterContext, txBase64: string): Promise<Simulation> {
  const r = await rpc<{ value: { err: unknown; logs: string[] | null; unitsConsumed?: number } }>(ctx, "simulateTransaction", [txBase64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }]);
  const logs = r.value.logs ?? [];
  return { ok: r.value.err === null, err: r.value.err === null ? undefined : JSON.stringify(r.value.err), unitsConsumed: r.value.unitsConsumed, logsTail: logs.slice(-6) };
}

async function kaminoTx(ctx: AdapterContext, action: "repay" | "deposit" | "withdraw", wallet: string, market: string, reserve: string, amount: number): Promise<{ tx?: string; error?: string }> {
  const res = await ctx.fetch(`${KTX}/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet, market, reserve, amount: String(amount) }) });
  const j = (await res.json()) as { transaction?: string; message?: string; code?: string };
  return j.transaction ? { tx: j.transaction } : { error: `${j.code ?? res.status}: ${j.message ?? "no transaction"}` };
}

const KAMINO_MAIN = "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF";

/** Main market reserve for a mint, from Kamino's public reserve list. */
async function kaminoReserveFor(ctx: AdapterContext, mint: string): Promise<string | undefined> {
  const res = await ctx.fetch(`https://api.kamino.finance/kamino-market/${KAMINO_MAIN}/reserves/metrics`);
  const list = (await res.json()) as { reserve: string; liquidityTokenMint: string; totalSupplyUsd?: string }[];
  // The main market lists several reserves per token, some of them near empty: use the deepest, the one the rate finding quotes.
  return list.filter((r) => r.liquidityTokenMint === mint).sort((a, b) => Number(b.totalSupplyUsd ?? 0) - Number(a.totalSupplyUsd ?? 0))[0]?.reserve;
}

export async function buildFix(ctx: AdapterContext, wallet: string, fix: FixSpec, positions: Position[]): Promise<BuiltFix> {
  try {
    if (fix.protocol === "kamino" && (fix.action === "repay" || fix.action === "withdraw")) {
      const leg = positions.find((p) => p.protocol === "kamino" && p.account === fix.account && p.mint === fix.mintIn && p.kind === (fix.action === "repay" ? "borrow" : "lend"));
      const market = leg?.extra?.market as string | undefined, reserve = leg?.extra?.reserve as string | undefined;
      if (!leg || !market || !reserve || !fix.account || !fix.mintIn) return { fix, builder: "kamino sdk", unsupported: "position not found in this read" };
      const k = fix.action === "repay"
        ? await kaminoRepay(ctx, wallet, fix.account, reserve, fix.mintIn, leg.symbol ?? "tokens", fix.amount, positions)
        : await kaminoWithdraw(ctx, wallet, fix.account, reserve, leg.symbol ?? "tokens", fix.amount, positions);
      if (!k.transaction) return { fix, builder: `kamino sdk ${k.route}`, unsupported: k.unsupported };
      return { fix, builder: `kamino sdk ${k.route}`, summary: k.summary, transaction: k.transaction, simulation: await simulate(ctx, k.transaction) };
    }
    if (fix.protocol === "marginfi" && fix.action === "repay" && fix.account && fix.mintIn) {
      const leg = positions.find((p) => p.protocol === "marginfi" && p.account === fix.account && p.mint === fix.mintIn && p.kind === "borrow");
      if (!leg) return { fix, builder: "marginfi", unsupported: "this loan was not found in this read" };
      const m = await marginfiRepay(ctx, wallet, fix.account, fix.mintIn, leg.symbol ?? "tokens", fix.amount, positions);
      if (!m.transaction) return { fix, builder: `marginfi ${m.route}`, unsupported: m.unsupported };
      return { fix, builder: `marginfi ${m.route}`, summary: m.summary, transaction: m.transaction, simulation: await simulate(ctx, m.transaction) };
    }
    if (fix.protocol === "kamino" && fix.action === "deposit" && fix.mintIn) {
      const reserve = await kaminoReserveFor(ctx, fix.mintIn);
      if (!reserve) return { fix, builder: "kamino ktx", unsupported: "no Kamino main market reserve for this token" };
      const r = await kaminoTx(ctx, "deposit", wallet, KAMINO_MAIN, reserve, fix.amount);
      if (!r.tx) return { fix, builder: "kamino ktx", unsupported: `Kamino's builder cannot prepare this one (${r.error})` };
      return { fix, builder: "kamino ktx", transaction: r.tx, simulation: await simulate(ctx, r.tx) };
    }
    if (fix.action === "revoke" && fix.account) {
      const acct = await rpc<{ value: { owner: string } | null }>(ctx, "getAccountInfo", [fix.account, { encoding: "base64" }]);
      const programId = acct.value?.owner === TOKEN_2022_PROGRAM_ID.toBase58() ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
      const { value } = await rpc<{ value: { blockhash: string } }>(ctx, "getLatestBlockhash", [{ commitment: "confirmed" }]);
      const ix = createRevokeInstruction(new PublicKey(fix.account), new PublicKey(wallet), [], programId);
      const msg = new TransactionMessage({ payerKey: new PublicKey(wallet), recentBlockhash: value.blockhash, instructions: [ix] }).compileToV0Message();
      const tx = Buffer.from(new VersionedTransaction(msg).serialize()).toString("base64");
      return { fix, builder: "spl-token revoke", transaction: tx, simulation: await simulate(ctx, tx) };
    }
    if (fix.action === "unstake" && fix.account) {
      // Only a stake account this wallet controls; Solana itself refuses anyone else.
      const acct = await rpc<{ value: { owner: string; data: { parsed?: { info?: { meta?: { authorized?: { staker?: string } } } } } } | null }>(ctx, "getAccountInfo", [fix.account, { encoding: "jsonParsed" }]);
      if (acct.value?.owner !== StakeProgram.programId.toBase58()) return { fix, builder: "stake", unsupported: "this is not a stake account" };
      if (acct.value.data.parsed?.info?.meta?.authorized?.staker !== wallet) return { fix, builder: "stake", unsupported: "this wallet cannot unstake that account" };
      const { value } = await rpc<{ value: { blockhash: string } }>(ctx, "getLatestBlockhash", [{ commitment: "confirmed" }]);
      const ixs = StakeProgram.deactivate({ stakePubkey: new PublicKey(fix.account), authorizedPubkey: new PublicKey(wallet) }).instructions;
      const tx = Buffer.from(new VersionedTransaction(new TransactionMessage({ payerKey: new PublicKey(wallet), recentBlockhash: value.blockhash, instructions: ixs }).compileToV0Message()).serialize()).toString("base64");
      return { fix, builder: "solana stake program", transaction: tx, simulation: await simulate(ctx, tx),
        summary: `Starts unstaking ${fix.amount} SOL. It stops earning now and can be withdrawn to your wallet in about 2 days, at the next epoch change. Nothing leaves the stake account until you withdraw it.` };
    }
    if (fix.action === "stake") {
      // Only the validator Steady itself recommends; the stake account belongs to the owner, who alone can unstake or withdraw.
      if (fix.account !== P2P_VALIDATOR.vote || !(fix.amount > 0)) return { fix, builder: "stake", unsupported: "Steady only prepares direct staking with P2P.org's validator" };
      const owner = new PublicKey(wallet), seed = `steady-${ctx.now().getTime().toString(36)}`;
      const stakePubkey = await PublicKey.createWithSeed(owner, seed, StakeProgram.programId);
      const rent = await rpc<number>(ctx, "getMinimumBalanceForRentExemption", [StakeProgram.space]);
      const { value } = await rpc<{ value: { blockhash: string } }>(ctx, "getLatestBlockhash", [{ commitment: "confirmed" }]);
      const lamports = Math.floor(fix.amount * 1e9);
      const ixs = [
        ...StakeProgram.createAccountWithSeed({ fromPubkey: owner, stakePubkey, basePubkey: owner, seed, authorized: new Authorized(owner, owner), lockup: new Lockup(0, 0, owner), lamports }).instructions,
        ...StakeProgram.delegate({ stakePubkey, authorizedPubkey: owner, votePubkey: new PublicKey(fix.account) }).instructions,
      ];
      const tx = Buffer.from(new VersionedTransaction(new TransactionMessage({ payerKey: owner, recentBlockhash: value.blockhash, instructions: ixs }).compileToV0Message()).serialize()).toString("base64");
      return { fix, builder: "solana stake program", transaction: tx, simulation: await simulate(ctx, tx),
        summary: `${((lamports - rent) / 1e9).toFixed(4)} SOL starts earning with P2P.org's validator from the next epoch (an epoch is about a day). ${(rent / 1e9).toFixed(4)} SOL is Solana's deposit for the stake account and comes back when you close it. Unstake it in Phantom at any time; that takes about 2 days.` };
    }
    if (fix.action === "swap" && fix.mintIn && fix.mintOut) {
      // Staking SOL: deposit straight into the pool when it allows it. One instruction, the pool's own rate, no route.
      if (fix.mintIn === SOL_MINT && STAKE_POOLS.some((p) => p.mint === fix.mintOut)) {
        const d = await depositSolTx(ctx, wallet, fix.mintOut, fix.amount).catch(() => ({ unsupported: "the pool could not be read" }));
        if ("tx" in d) {
          const simulation = await simulate(ctx, d.tx);
          if (simulation.ok) return { fix, builder: `${d.symbol} stake pool`, transaction: d.tx, simulation,
            summary: `${fix.amount} SOL goes straight into the ${d.symbol} staking pool and about ${d.tokens.toFixed(4)} ${d.symbol} comes back to your own wallet${d.feePct > 0 ? `, after the pool's ${d.feePct.toFixed(2)}% deposit fee` : ""}.` };
        }
      }
      const dec = await rpc<{ value: { decimals: number } }>(ctx, "getTokenSupply", [fix.mintIn]);
      const raw = Math.floor(fix.amount * 10 ** dec.value.decimals);
      const quote = await jup<{ outAmount?: string; otherAmountThreshold?: string }>(ctx, `/quote?inputMint=${fix.mintIn}&outputMint=${fix.mintOut}&amount=${raw}&slippageBps=50`);
      // Staking SOL: compare the swap with the pool's own on chain value before anyone signs.
      let summary: string | undefined;
      if (fix.mintIn === SOL_MINT) {
        const pool = (await readPools(ctx)).pools.find((p) => p.meta.mint === fix.mintOut);
        if (pool) {
          const tokens = Number(quote.outAmount) / 1e9, worth = tokens * pool.state.solPerToken;
          if (!(worth > 0)) return { fix, builder: "jupiter", unsupported: "there is no swap price right now. Try again in a minute." };
          if (worth < fix.amount * 0.995) return { fix, builder: "jupiter", unsupported: `the swap would give back only ${worth.toFixed(4)} SOL of value for ${fix.amount} SOL, so Steady will not prepare it` };
          summary = `${fix.amount} SOL becomes about ${tokens.toFixed(4)} ${pool.meta.symbol}, worth ${worth.toFixed(4)} SOL at the pool's own rate. If the price moves, you get at least ${(Number(quote.otherAmountThreshold) / 1e9).toFixed(4)} ${pool.meta.symbol} or nothing happens.`;
        }
      }
      // Getting out of a staking token: say what comes back in SOL.
      const out = STAKE_POOLS.find((p) => p.mint === fix.mintIn);
      if (out && fix.mintOut === SOL_MINT && Number(quote.outAmount) > 0)
        summary = `${fix.amount} ${out.symbol} becomes about ${(Number(quote.outAmount) / 1e9).toFixed(4)} SOL in your wallet right away, at the market price. If the price moves, you get at least ${(Number(quote.otherAmountThreshold) / 1e9).toFixed(4)} SOL or nothing happens.`;
      const sw = (await (await ctx.fetch(`${JUP}/swap`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ quoteResponse: quote, userPublicKey: wallet, dynamicComputeUnitLimit: true }) })).json()) as { swapTransaction?: string; error?: string };
      if (!sw.swapTransaction) return { fix, builder: "jupiter", unsupported: sw.error ?? "no swap transaction" };
      return { fix, builder: "jupiter", ...(summary ? { summary } : {}), transaction: sw.swapTransaction, simulation: await simulate(ctx, sw.swapTransaction) };
    }
    return { fix, builder: "none", unsupported: `no builder yet for ${fix.action} on ${fix.protocol}` };
  } catch (e) {
    const msg = scrub(String(e));
    if (/swap service is busy/.test(msg)) return { fix, builder: "error", unsupported: "the swap service is busy right now. Wait a minute and prepare it again." };
    if (/429|Too Many Requests|8100002/i.test(msg)) return { fix, builder: "error", unsupported: "Solana's data provider is busy right now. Wait a minute and prepare it again." };
    return { fix, builder: "error", unsupported: msg.slice(0, 200) };
  }
}
