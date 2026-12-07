// Check before signing: simulate a transaction on mainnet, describe what changes for the signer, and screen the parties.
import { VersionedTransaction, PublicKey } from "@solana/web3.js";
import type { AdapterContext } from "../engine/types.js";
import type { Evidence } from "../engine/advice/types.js";
import { ask } from "../telegraph/client.js";
import { toEvidence } from "../engine/advice/advise.js";

export interface BalanceChange { mint: string; symbol?: string | undefined; delta: number }
export interface PresignResult {
  verdict: "ok" | "caution" | "block";
  /** The Solana cluster the transaction was tried on. */
  cluster?: Cluster;
  reasons: string[];
  /** err is a plain sentence, never the raw Solana code. noFunds: a plain SOL send the wallet cannot pay for, with nothing else wrong. */
  simulation: { ok: boolean; err?: string | undefined; noFunds?: boolean | undefined; logsTail: string[] };
  signerChanges: BalanceChange[];
  ownerChanges: string[]; // token accounts whose owner or delegate would change to someone else
  programs: string[];
  recipients: string[];
  evidence: Evidence[];
}

const KNOWN_PROGRAMS: Record<string, string> = {
  "11111111111111111111111111111111": "System",
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: "Token",
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: "Token-2022",
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: "Associated Token",
  ComputeBudget111111111111111111111111111111: "Compute Budget",
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: "Jupiter",
  KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD: "Kamino Lend",
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: "Orca",
  MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA: "marginfi",
  Stake11111111111111111111111111111111111111: "Stake",
  // Writes a note on chain and cannot move funds. Every x402 payment on Solana carries one (the payment nonce).
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: "Memo",
  Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo: "Memo (v1)",
};

/** Cachet Sanctions (registration 6209) answers the sanctions question in every check. */
export const SANCTIONS_MINER = process.env.SANCTIONS_MINER ?? "6209";

/** A clean sanctions answer for an address is reused for a few hours: payments to the same address do not pay and wait again. Matches are never cached. */
const SANCTIONS_TTL_MS = 6 * 60 * 60 * 1000;
const cleared = new Map<string, { at: number; ev: Evidence }>();
export function clearedRecently(address: string, now = Date.now()): Evidence | undefined {
  const c = cleared.get(address);
  if (!c) return undefined;
  if (now - c.at > SANCTIONS_TTL_MS) { cleared.delete(address); return undefined; }
  const mins = Math.max(1, Math.round((now - c.at) / 60_000));
  return { ...c.ev, costUsd: 0, summary: `${c.ev.summary} (answered ${mins} min ago, reused)` };
}
export function rememberCleared(address: string, ev: Evidence, now = Date.now()) { cleared.set(address, { at: now, ev }); }

const SYSTEM = "11111111111111111111111111111111";
const TOKEN_PROGRAMS = new Set(["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]);
const STAKE = "Stake11111111111111111111111111111111111111";

/** Instructions that change who controls an account, read straight from the instruction bytes (no RPC). */
export function controlChanges(tx: VersionedTransaction, signer: string): string[] {
  const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
  const out: string[] = [];
  for (const ix of tx.message.compiledInstructions) {
    const program = keys[ix.programIdIndex];
    const d = ix.data;
    const u32 = d.length >= 4 ? (d[0]! | (d[1]! << 8) | (d[2]! << 16) | (d[3]! << 24)) >>> 0 : -1;
    const first = keys[ix.accountKeyIndexes[0] ?? -1];
    if (program === SYSTEM && (u32 === 1 || u32 === 10) && first === signer) out.push("It reassigns your wallet account to another program, which would take over the whole wallet");
    else if (program && TOKEN_PROGRAMS.has(program) && d[0] === 6) out.push("It changes the authority of a token account (SetAuthority)");
    else if (program === STAKE && [1, 8, 10, 11].includes(u32)) out.push("It moves the authority of a stake account");
  }
  return [...new Set(out)];
}

/** Why a simulation failed, in plain words. */
export function plainFailure(err: unknown, logs: string[]): { short: boolean; text: string } {
  const e = JSON.stringify(err) ?? "";
  if (/AccountNotFound/.test(e)) return { short: true, text: "this wallet has no SOL, so it cannot pay for the transaction" };
  if (/InsufficientFundsForFee/.test(e) || logs.some((l) => /insufficient lamports/i.test(l))) return { short: true, text: "this wallet does not have enough SOL" };
  if (/InsufficientFundsForRent/.test(e)) return { short: false, text: "it would leave an account with less SOL than Solana requires" };
  if (logs.some((l) => /insufficient funds/i.test(l))) return { short: false, text: "this wallet does not have enough of the token" };
  return { short: false, text: "Solana refused it when Steady tried it without sending" };
}

/** Only SOL transfers out of the signer, plus fee settings. Nothing that could hide a drain behind a failed simulation. */
export function isPlainSolSend(tx: VersionedTransaction, signer: string): boolean {
  if (tx.message.addressTableLookups.length) return false;
  const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
  let sends = 0;
  for (const ix of tx.message.compiledInstructions) {
    const program = keys[ix.programIdIndex], d = ix.data;
    if (program === "ComputeBudget111111111111111111111111111111") continue;
    const transfer = program === SYSTEM && d.length === 12 && d[0] === 2 && !d[1] && !d[2] && !d[3];
    if (!transfer || keys[ix.accountKeyIndexes[0] ?? -1] !== signer) return false;
    sends++;
  }
  return sends > 0;
}

async function rpc<T>(ctx: AdapterContext, method: string, params: unknown[]): Promise<T> {
  const res = await ctx.fetch(ctx.heliusRpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = (await res.json()) as { result?: T; error?: { message: string } };
  if (j.error) throw new Error(j.error.message);
  return j.result as T;
}

const sh = (k: string) => `${k.slice(0, 4)}…${k.slice(-4)}`;

export type Cluster = "mainnet" | "devnet";
const DEVNET_USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

/** The RPC for a cluster: the same Helius key on its devnet host, or the public devnet RPC. */
export function clusterContext(ctx: AdapterContext, cluster: Cluster): AdapterContext {
  if (cluster === "mainnet") return ctx;
  const url = process.env.SOLANA_DEVNET_RPC ?? (ctx.heliusRpcUrl.includes("mainnet.helius-rpc.com") ? ctx.heliusRpcUrl.replace("mainnet.helius-rpc.com", "devnet.helius-rpc.com") : "https://api.devnet.solana.com");
  return { ...ctx, heliusRpcUrl: url };
}

/** Simulate with the signer's token accounts returned, so balance changes can be computed. */
export async function presign(base: AdapterContext, txBase64: string, signer: string, opts: { telegraph?: boolean; history?: string[]; cluster?: Cluster } = {}): Promise<PresignResult> {
  const cluster = opts.cluster ?? "mainnet";
  const ctx = clusterContext(base, cluster);
  const tx = VersionedTransaction.deserialize(Buffer.from(txBase64, "base64"));
  const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
  const programs = [...new Set(tx.message.compiledInstructions.map((ix) => keys[ix.programIdIndex]).filter((x): x is string => !!x))];
  const reasons: string[] = [];
  const control = controlChanges(tx, signer);

  // Signer's token accounts before.
  const before = await rpc<{ value: { pubkey: string; account: { data: { parsed: { info: any } } } }[] }>(ctx, "getTokenAccountsByOwner", [signer, { programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" }, { encoding: "jsonParsed" }]);
  const before22 = await rpc<{ value: { pubkey: string; account: { data: { parsed: { info: any } } } }[] }>(ctx, "getTokenAccountsByOwner", [signer, { programId: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" }, { encoding: "jsonParsed" }]);
  // Only token accounts the transaction can touch can change; lookup table accounts are included when resolved.
  const lookupKeys: string[] = [];
  for (const l of tx.message.addressTableLookups) {
    const t = await rpc<{ value: { data: { parsed: { info: { addresses: string[] } } } } | null }>(ctx, "getAccountInfo", [l.accountKey.toBase58(), { encoding: "jsonParsed" }]);
    const addrs = t.value?.data?.parsed?.info?.addresses ?? [];
    for (const i of [...l.writableIndexes]) if (addrs[i]) lookupKeys.push(addrs[i]!);
  }
  const touched = new Set([...keys, ...lookupKeys]);
  const accts = [...before.value, ...before22.value].filter((a) => touched.has(a.pubkey)).slice(0, 24);
  const solBefore = (await rpc<{ value: number }>(ctx, "getBalance", [signer])).value;

  const sim = await rpc<{ value: { err: unknown; logs: string[] | null; accounts: ({ data: [string, string] | any; lamports: number } | null)[] | null } }>(ctx, "simulateTransaction", [
    txBase64,
    { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "jsonParsed", addresses: [signer, ...accts.map((a) => a.pubkey)] } },
  ]);
  const ok = sim.value.err === null;
  const failure = ok ? null : plainFailure(sim.value.err, sim.value.logs ?? []);
  const signerChanges: BalanceChange[] = [];
  const ownerChanges: string[] = [];
  const bigOut: string[] = [];
  // A failed simulation changes nothing, and Solana returns no accounts for it, so there are no balance changes to report.
  const after = ok ? sim.value.accounts ?? [] : [];
  const signerOwnerAfter = (after[0] as any)?.owner as string | undefined;
  if (signerOwnerAfter && signerOwnerAfter !== SYSTEM) control.push(`After this transaction your wallet account would be owned by ${signerOwnerAfter.slice(0, 4)}…${signerOwnerAfter.slice(-4)}, not the System program: a full takeover`);
  if (ok && after[0]) {
    const d = (after[0].lamports - solBefore) / 1e9;
    if (Math.abs(d) > 1e-9) signerChanges.push({ mint: "SOL", symbol: "SOL", delta: d });
  }
  if (ok) accts.forEach((a, i) => {
    const post = after[i + 1] as any;
    const pre = a.account.data.parsed.info;
    const preAmt = Number(pre.tokenAmount.uiAmount ?? 0);
    if (!post) { if (preAmt > 0) signerChanges.push({ mint: pre.mint, delta: -preAmt }); return; }
    const info = post.data?.parsed?.info;
    if (!info) return;
    const d = Number(info.tokenAmount?.uiAmount ?? 0) - preAmt;
    if (Math.abs(d) > 1e-12) signerChanges.push({ mint: pre.mint, delta: Number(d.toFixed(pre.tokenAmount.decimals ?? 9)) });
    if (d < 0 && preAmt > 0 && -d >= preAmt * 0.5) bigOut.push(`${Math.round((-d / preAmt) * 100)}% of one token balance (${pre.mint.slice(0, 4)}…)`);
    if (info.owner && info.owner !== signer) ownerChanges.push(`your token account ${sh(a.pubkey)} would belong to ${sh(info.owner)}`);
    if (info.delegate && info.delegate !== pre.delegate) ownerChanges.push(`${sh(info.delegate)} could move up to ${Number(info.delegatedAmount?.uiAmountString ?? 0).toLocaleString("en-US")} of the tokens (${sh(pre.mint)}) in your account ${sh(a.pubkey)}`);
  });

  // Recipients: non program, non signer keys that are writable.
  const header = tx.message.header;
  const writableSigned = header.numRequiredSignatures - header.numReadonlySignedAccounts;
  const writableUnsigned = keys.length - header.numRequiredSignatures - header.numReadonlyUnsignedAccounts;
  const writable = [...keys.slice(0, writableSigned), ...keys.slice(header.numRequiredSignatures, header.numRequiredSignatures + writableUnsigned)];
  const recipients = writable.filter((k) => k !== signer && !programs.includes(k) && !accts.some((a) => a.pubkey === k)).slice(0, 8);

  const solOut = signerChanges.find((c) => c.mint === "SOL" && c.delta < 0);
  if (solOut && solBefore > 0 && -solOut.delta * 1e9 >= solBefore * 0.5) bigOut.push(`${Math.round((-solOut.delta * 1e9 / solBefore) * 100)}% of your SOL`);
  if (control.length) reasons.push(...control);
  if (!ok) reasons.push(`It would not go through: ${failure!.text}`);
  if (!ok && cluster === "mainnet" && keys.includes(DEVNET_USDC)) reasons.push("This looks like a Solana devnet transaction (it moves devnet USDC). Send cluster: \"devnet\" to check it on devnet.");
  if (ownerChanges.length) reasons.push(`It hands control of your tokens to someone else: ${ownerChanges.join("; ")}`);
  const unknown = programs.filter((p) => !KNOWN_PROGRAMS[p]);
  if (unknown.length) reasons.push(`It calls ${unknown.length} program(s) Steady does not recognise: ${unknown.map((p) => p.slice(0, 4) + "…" + p.slice(-4)).join(", ")}`);

  // Address poisoning: a recipient that looks like one from the user's history but is not it.
  for (const r of recipients) {
    const twin = (opts.history ?? []).find((h) => h !== r && h.slice(0, 4) === r.slice(0, 4) && h.slice(-4) === r.slice(-4));
    if (twin) reasons.push(`Recipient ${r.slice(0, 6)}…${r.slice(-6)} imitates ${twin.slice(0, 6)}…${twin.slice(-6)} from your history (address poisoning)`);
  }

  const known = new Set(opts.history ?? []);
  const fresh = recipients.filter((r) => !known.has(r));
  if (bigOut.length && fresh.length) reasons.push(`It sends ${bigOut.join(" and ")} toward an address that is not in your history: ${fresh.slice(0, 2).map((r) => r.slice(0, 6) + "…" + r.slice(-4)).join(", ")}`);

  const evidence: Evidence[] = [];
  if (opts.telegraph !== false) {
    await Promise.all(recipients.slice(0, 3).map(async (r) => {
      const reused = clearedRecently(r);
      if (reused) { evidence.push(reused); return; }
      // Asked of Cachet by its registration, so every receipt names it; routed to the top ranked miner if Cachet cannot answer.
      const pinned = await ask("SANCTIONS_SCREENING_MATCH_GENERAL", { name: r }, SANCTIONS_MINER);
      const a = pinned.ok ? pinned : await ask("SANCTIONS_SCREENING_MATCH_GENERAL", { name: r });
      const matched = a.result?.matched === true;
      const ev = toEvidence(a, a.ok ? `sanctions: ${matched ? "MATCHED" : "no match"} for ${r.slice(0, 6)}…` : a.error ?? "no answer");
      evidence.push(ev);
      if (a.ok && a.result?.matched === false) rememberCleared(r, ev);
      if (matched) reasons.push(`Recipient ${r.slice(0, 6)}… matches a sanctions list`);
    }));
  }

  // A drainer can fail a simulation on purpose, so a failure blocks unless it is a bare SOL send the wallet cannot afford.
  const noFunds = !!failure?.short && reasons.length === 1 && isPlainSolSend(tx, signer);
  const block = (!ok && !noFunds) || ownerChanges.length > 0 || control.length > 0 || reasons.some((x) => /sanctions|poisoning/.test(x));
  const verdict = block ? "block" : reasons.length ? "caution" : "ok";
  return { verdict, cluster, reasons, simulation: { ok, err: failure?.text, ...(noFunds ? { noFunds } : {}), logsTail: ok ? (sim.value.logs ?? []).slice(-6) : [] }, signerChanges, ownerChanges, programs: programs.map((p) => KNOWN_PROGRAMS[p] ?? p), recipients, evidence };
}

export function isAddress(s: string): boolean { try { new PublicKey(s); return true; } catch { return false; } }
