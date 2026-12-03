// marginfi repay built from the program's own instructions (layouts from the marginfi 0.1.8 IDL).
// With enough of the debt token in the wallet it is a plain repay. Otherwise one transaction opens marginfi's flash loan,
// takes out part of the largest collateral, swaps it, repays the debt and closes the flash loan, where marginfi itself
// checks that the account is healthy. Nothing here signs or sends.
import { AddressLookupTableAccount, ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction, type AccountMeta } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { AdapterContext, Position } from "../engine/types.js";
import { getMultiple, getPrices, rpc } from "../engine/adapters/lib.js";
import { decodeAccount, decodeBank, MARGINFI_PROGRAM, type MarginfiBank } from "../engine/adapters/marginfi.js";

const PROGRAM = new PublicKey(MARGINFI_PROGRAM);
const SYSVAR_IXS = new PublicKey("Sysvar1nstructions1111111111111111111111111");
const JUP = "https://lite-api.jup.ag/swap/v1";
const MAX_TX = 1232;
const D = {
  start: Buffer.from([14, 131, 33, 220, 81, 186, 180, 107]),
  end: Buffer.from([105, 124, 201, 106, 153, 2, 8, 156]),
  withdraw: Buffer.from([36, 72, 74, 19, 210, 210, 192, 192]),
  repay: Buffer.from([79, 209, 172, 177, 222, 51, 173, 151]),
};

export interface MarginfiBuilt { route: string; /** Debt tokens the transaction really repays. */ pays?: number; transaction?: string; summary?: string; unsupported?: string }
export interface MarginfiOpts {
  /** Sign now, send later: a durable nonce replaces the recent blockhash. */
  nonce?: { account: string; authority: string; value: string };
  /** Size the sale so it still covers the debt after the collateral has fallen by this share. */
  atDropPct?: number;
  forceCollateral?: boolean;
  /** Only venues whose swap still works at another price (a rescue is sent long after it is signed). */
  dexes?: string[];
}

const ro = (k: string | PublicKey): AccountMeta => ({ pubkey: new PublicKey(k), isSigner: false, isWritable: false });
const rw = (k: string | PublicKey): AccountMeta => ({ pubkey: new PublicKey(k), isSigner: false, isWritable: true });
const u64 = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };
const pda = (seed: string, bank: string) => PublicKey.findProgramAddressSync([Buffer.from(seed), new PublicKey(bank).toBuffer()], PROGRAM)[0];

/** Bank and oracle accounts marginfi's risk engine reads, in the order the account stores its balances. */
export function healthMetas(balances: { bank: string }[], banks: Map<string, MarginfiBank>): AccountMeta[] {
  return balances.flatMap((b) => { const k = banks.get(b.bank); if (!k) throw new Error("bank not read"); return [ro(k.address), ...k.oracleAccounts.map(ro)]; });
}

export const startFlash = (acc: string, owner: PublicKey, endIndex: number) =>
  new TransactionInstruction({ programId: PROGRAM, keys: [rw(acc), { pubkey: owner, isSigner: true, isWritable: false }, ro(SYSVAR_IXS)], data: Buffer.concat([D.start, u64(BigInt(endIndex))]) });
// The live program takes the group second (seen on a real mainnet flash loan, Dec 3 2026); the 0.1.8 IDL does not list it yet.
export const endFlash = (acc: string, group: string, owner: PublicKey, metas: AccountMeta[]) =>
  new TransactionInstruction({ programId: PROGRAM, keys: [rw(acc), ro(group), { pubkey: owner, isSigner: true, isWritable: false }, ...metas], data: D.end });

function moveIx(kind: "withdraw" | "repay", group: string, acc: string, owner: PublicKey, bank: string, token: PublicKey, program: PublicKey, raw: bigint, extra: AccountMeta[]): TransactionInstruction {
  const signer: AccountMeta = { pubkey: owner, isSigner: true, isWritable: false };
  const keys = kind === "withdraw"
    ? [ro(group), rw(acc), signer, rw(bank), rw(token), ro(pda("liquidity_vault_auth", bank)), rw(pda("liquidity_vault", bank)), ro(program)]
    : [ro(group), rw(acc), signer, rw(bank), rw(token), rw(pda("liquidity_vault", bank)), ro(program)];
  return new TransactionInstruction({ programId: PROGRAM, keys: [...keys, ...extra], data: Buffer.concat([D[kind], u64(raw), Buffer.from([0])]) });
}

/** Lookup tables seen in recent successful transactions on these banks. */
const lutCache = new Map<string, { at: number; keys: string[] }>();
async function bankLuts(ctx: AdapterContext, banks: string[]): Promise<string[]> {
  const key = [...banks].sort().join();
  const hit = lutCache.get(key);
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.keys;
  const n = new Map<string, number>();
  for (const b of banks) {
    const { result: sigs } = await rpc<{ signature: string; err: unknown }[]>(ctx, "getSignaturesForAddress", [b, { limit: 25 }]);
    const txs = await Promise.all(sigs.filter((s) => !s.err).slice(0, 12).map((s) => rpc<any>(ctx, "getTransaction", [s.signature, { maxSupportedTransactionVersion: 0, encoding: "json" }]).then((r) => r.result).catch(() => null)));
    for (const t of txs) for (const l of t?.transaction?.message?.addressTableLookups ?? []) n.set(l.accountKey, (n.get(l.accountKey) ?? 0) + 1);
  }
  const keys = [...n.entries()].sort((a, b) => b[1] - a[1]).slice(0, 16).map(([k]) => k);
  lutCache.set(key, { at: Date.now(), keys });
  return keys;
}

async function tablesOf(ctx: AdapterContext, keys: string[]): Promise<AddressLookupTableAccount[]> {
  if (!keys.length) return [];
  const { accounts } = await getMultiple(ctx, [...new Set(keys)]);
  return [...new Set(keys)].flatMap((k, i) => { const a = accounts[i]; return a ? [new AddressLookupTableAccount({ key: new PublicKey(k), state: AddressLookupTableAccount.deserialize(a.data) })] : []; });
}

/** Smallest transaction: a table that only holds one or two of the addresses costs more bytes than it saves, so it is dropped. */
function pack(payer: PublicKey, blockhash: string, ixs: TransactionInstruction[], tables: AddressLookupTableAccount[]): { tx: string; size: number } {
  const make = (t: AddressLookupTableAccount[]) => {
    try { const b = new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message(t)).serialize(); return { tx: Buffer.from(b).toString("base64"), size: b.length }; }
    catch { return { tx: "", size: Infinity }; }
  };
  let use = tables, best = make(use);
  for (let shrunk = true; shrunk;) {
    shrunk = false;
    for (const t of use) { const rest = use.filter((x) => x !== t), p = make(rest); if (p.size <= best.size) { best = p; use = rest; shrunk = true; break; } }
  }
  return best;
}

type JupIx = { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string };
const toIx = (i: JupIx) => new TransactionInstruction({ programId: new PublicKey(i.programId), keys: i.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })), data: Buffer.from(i.data, "base64") });

/** Jupiter's free API allows about one call a second. A busy answer is not "no route": wait and ask again. */
export async function jup<T>(ctx: AdapterContext, path: string, init?: RequestInit, waitMs = 1500): Promise<T> {
  for (let i = 0; ; i++) {
    const res = await ctx.fetch(`${JUP}${path}`, init);
    if (!(res.status === 429 || res.status >= 500)) return (await res.json()) as T;
    if (i === 4) throw new Error("the swap service is busy right now. Wait a minute and prepare it again.");
    await new Promise((ok) => setTimeout(ok, waitMs * (i + 1)));
  }
}

const MEMO_TEXT = "Steady guard. This rescue was signed by the owner and is sent only when the loan reaches the owner's line. steady.jdollar.site ";
const memo = (n: number) => new TransactionInstruction({ programId: new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"), keys: [], data: Buffer.from(MEMO_TEXT.repeat(Math.ceil(n / MEMO_TEXT.length)).slice(0, n), "utf8") });

const value = (x: { b: { assetShares: number }; k: MarginfiBank }) => ((x.b.assetShares * x.k.assetShareValue) / 10 ** x.k.decimals) * x.k.priceUsd;

export async function marginfiRepay(ctx: AdapterContext, wallet: string, account: string, debtMint: string, symbol: string, amount: number, positions: Position[], opts: MarginfiOpts = {}): Promise<MarginfiBuilt> {
  const owner = new PublicKey(wallet);
  const { accounts: [raw] } = await getMultiple(ctx, [account]);
  if (!raw || raw.owner !== MARGINFI_PROGRAM) return { route: "repay", unsupported: "this marginfi loan could not be read" };
  const acc = decodeAccount(account, raw.data);
  if (acc.authority !== wallet) return { route: "repay", unsupported: "this marginfi loan belongs to another wallet" };
  const bankKeys = acc.balances.map((b) => b.bank);
  const got = await getMultiple(ctx, bankKeys);
  const banks = new Map(bankKeys.flatMap((k, i) => (got.accounts[i] ? [[k, decodeBank(k, got.accounts[i]!.data)] as const] : [])));
  // marginfi's stored prices can lag the market, which would size the sale too small. Use live prices where there is one.
  const live = await getPrices(ctx, [...banks.values()].map((b) => b.mint)).catch(() => new Map<string, number>());
  for (const b of banks.values()) { const p = live.get(b.mint); if (p) b.priceUsd = p; }
  const debt = acc.balances.map((b) => ({ b, k: banks.get(b.bank) })).find((x) => x.k?.mint === debtMint && x.b.liabilityShares > 0);
  if (!debt?.k) return { route: "repay", unsupported: `this loan has no ${symbol} debt` };
  const mints = await getMultiple(ctx, [...banks.values()].map((b) => b.mint));
  const program = new Map([...banks.values()].map((b, i) => [b.mint, new PublicKey(mints.accounts[i]!.owner)]));
  // Token-2022 banks expect the mint before the other extra accounts.
  const mintMeta = (m: string) => (program.get(m)!.toBase58().startsWith("Tokenz") ? [ro(m)] : []);
  const ata = (m: string) => getAssociatedTokenAddressSync(new PublicKey(m), owner, true, program.get(m)!);

  // Closing the flash loan is checked with marginfi's stricter starting weights, so a small repay on a tight loan is refused.
  // Work out the smallest repay that passes, at the price the rescue is sized for.
  const legs = acc.balances.flatMap((b) => { const k = banks.get(b.bank); return k ? [{ b, k }] : []; });
  const main = legs.filter((x) => x.b.assetShares > 0 && x.k.priceUsd > 0 && x.k.oracleAccounts.length <= 1).sort((x, y) => value(y) - value(x))[0];
  const fall = Math.min(Math.max(opts.atDropPct ?? 0, 0), 0.5);
  const assets = legs.reduce((s, x) => s + value(x) * x.k.assetWeightInit * (x === main ? 1 - fall : 1), 0);
  const debts = legs.reduce((s, x) => s + ((x.b.liabilityShares * x.k.liabilityShareValue) / 10 ** x.k.decimals) * x.k.priceUsd * x.k.liabilityWeightInit, 0);
  const least = main && debts > assets ? ((debts - assets) / (debt.k.liabilityWeightInit - main.k.assetWeightInit * 1.01)) * 1.03 / debt.k.priceUsd : 0;
  const owed = (debt.b.liabilityShares * debt.k.liabilityShareValue) / 10 ** debt.k.decimals;
  if (least > owed * 0.999) return { route: "repay-with-collateral", unsupported: "this loan is too tight for marginfi to accept a partial repay from its own collateral. Add funds or repay it in marginfi now." };
  const pay = Math.min(Math.max(amount, least), owed * 0.999); // never the last cent, so the debt cannot be over repaid
  const rawPay = BigInt(Math.floor(pay * 10 ** debt.k.decimals));
  const metas = healthMetas(acc.balances, banks);
  const head = opts.nonce ? [SystemProgram.nonceAdvance({ noncePubkey: new PublicKey(opts.nonce.account), authorizedPubkey: new PublicKey(opts.nonce.authority) })] : [];
  const blockhash = opts.nonce?.value ?? (await rpc<{ value: { blockhash: string } }>(ctx, "getLatestBlockhash", [{ commitment: "confirmed" }])).result.value.blockhash;
  // Fee settings are always present, so Phantom has nothing to add in front of the nonce step.
  const fees = [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_200_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 })];

  const inWallet = positions.filter((p) => p.kind === "token" && p.mint === debtMint && p.extra?.native !== true).reduce((s, p) => s + p.amount, 0);
  if (!opts.forceCollateral && inWallet >= pay) {
    const ix = moveIx("repay", acc.group, account, owner, debt.k.address, ata(debtMint), program.get(debtMint)!, rawPay, mintMeta(debtMint));
    const p = pack(owner, blockhash, [...head, ...fees, ix], []);
    return { route: "repay", pays: pay, transaction: p.tx, summary: `Repays ${+pay.toFixed(4)} ${symbol} from your wallet.` };
  }

  const coll = acc.balances.map((b) => ({ b, k: banks.get(b.bank) }))
    .filter((x) => x.k && x.b.assetShares > 0 && x.k.priceUsd > 0 && x.k.oracleAccounts.length <= 1)
    .map((x) => ({ k: x.k!, amount: (x.b.assetShares * x.k!.assetShareValue) / 10 ** x.k!.decimals }))
    .sort((a, b) => b.amount * b.k.priceUsd - a.amount * a.k.priceUsd)[0];
  if (!coll) return { route: "repay-with-collateral", unsupported: "the loan has no collateral Steady can sell" };
  const cs = positions.find((p) => p.mint === coll.k.mint)?.symbol ?? "collateral";
  const drop = Math.min(Math.max(opts.atDropPct ?? 0, 0), 0.5);
  const slip = 50 + Math.round(drop * 10_000);
  let need = ((pay * debt.k.priceUsd) / coll.k.priceUsd / (1 - drop)) * 1.008;
  if (need > coll.amount * 0.98) return { route: "repay-with-collateral", unsupported: `the ${cs} in this loan does not cover that repay` };
  let rawSell = BigInt(Math.floor(need * 10 ** coll.k.decimals));
  const base = await bankLuts(ctx, [debt.k.address, coll.k.address]);

  let tooBig = false, short = false;
  for (const [max, direct, shared] of [[40, false, true], [32, false, true], [28, false, true], [24, false, true], [20, false, true], [16, true, true], [20, false, false], [24, true, false]] as const) {
    const quote = () => jup<{ outAmount?: string; otherAmountThreshold?: string }>(ctx, `/quote?inputMint=${coll.k.mint}&outputMint=${debtMint}&amount=${rawSell}&slippageBps=${slip}&maxAccounts=${max}${direct ? "&onlyDirectRoutes=true" : ""}${opts.dexes ? `&dexes=${encodeURIComponent(opts.dexes.join(","))}` : ""}`);
    let q = await quote();
    // The worst price the swap accepts must still cover the repay, or the whole transaction would fail. Sell a little more and ask again.
    for (let i = 0; i < 2 && drop === 0 && q.outAmount && BigInt(q.otherAmountThreshold ?? "0") < rawPay; i++) {
      const more = need * (Number(rawPay) / Math.max(1, Number(q.otherAmountThreshold))) * 1.002;
      if (more > coll.amount * 0.98 || more > need * 1.05) break;
      need = more; rawSell = BigInt(Math.floor(need * 10 ** coll.k.decimals)); q = await quote();
    }
    if (!q.outAmount || (drop === 0 && BigInt(q.otherAmountThreshold ?? "0") < rawPay)) { short ||= !!q.outAmount; continue; }
    const s = await jup<{ swapInstruction?: JupIx; addressLookupTableAddresses?: string[] }>(ctx, `/swap-instructions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ quoteResponse: q, userPublicKey: wallet, wrapAndUnwrapSol: false, useSharedAccounts: shared }) });
    if (!s.swapInstruction) continue;
    const before = [...head, ...fees,
      createAssociatedTokenAccountIdempotentInstruction(owner, ata(coll.k.mint), owner, new PublicKey(coll.k.mint), program.get(coll.k.mint)!),
      createAssociatedTokenAccountIdempotentInstruction(owner, ata(debtMint), owner, new PublicKey(debtMint), program.get(debtMint)!)];
    const inner = [
      moveIx("withdraw", acc.group, account, owner, coll.k.address, ata(coll.k.mint), program.get(coll.k.mint)!, rawSell, [...mintMeta(coll.k.mint), ...metas]),
      toIx(s.swapInstruction),
      moveIx("repay", acc.group, account, owner, debt.k.address, ata(debtMint), program.get(debtMint)!, rawPay, mintMeta(debtMint)),
    ];
    const ixs = [...before, startFlash(account, owner, before.length + 1 + inner.length), ...inner, endFlash(account, acc.group, owner, metas)];
    const tables = await tablesOf(ctx, [...(s.addressLookupTableAddresses ?? []), ...base]);
    let p = pack(owner, blockhash, ixs, tables);
    // Phantom adds its own steps to a transaction with room to spare, and then it is no longer the one Steady prepared. Fill the room with a memo.
    if (opts.nonce) for (let room = MAX_TX - p.size - 36, tries = 0; room > 0 && tries < 12; tries++) {
      const full = pack(owner, blockhash, [...ixs, memo(room)], tables);
      if (full.size <= MAX_TX) { p = full; break; }
      room -= Math.max(1, Number.isFinite(full.size) ? full.size - MAX_TX : 8);
    }
    if (process.env.RESCUE_DEBUG) console.log("marginfi try", max, direct, shared, p.size);
    if (p.size > MAX_TX) { tooBig = true; continue; }
    return { route: "repay-with-collateral", pays: pay, transaction: p.tx, summary: `Sells about ${+need.toFixed(4)} ${cs} from the loan's own collateral to repay ${+pay.toFixed(4)} ${symbol}. Any ${symbol} left over stays in your wallet.` };
  }
  return { route: "repay-with-collateral", unsupported: short ? `the price of ${cs} is moving too much to size this safely right now. Try again in a minute.` : tooBig ? "the swap routes available right now do not fit in one Solana transaction. Try again in a few minutes." : `there is no swap from ${cs} to ${symbol} right now. Try again in a few minutes.` };
}
