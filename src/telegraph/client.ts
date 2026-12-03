// Telegraph buyer: paid asks over x402 (Base Sepolia test USDC), pinned or routed, with receipts and a spend cap.
import "dotenv/config";
import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";
import { privateKeyToAccount } from "viem/accounts";
import { bump } from "../stats/counters.js";

export const NODE = process.env.TELEGRAPH_NODE ?? "https://devnode.telegraphprotocol.com";
const NET = "eip155:84532";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";

export interface Answer {
  intent: string;
  params: Record<string, unknown>;
  ok: boolean;
  status: number;
  minerId?: string;
  minerName?: string;
  servedRank?: number;
  result?: Record<string, unknown>;
  fieldStatus?: Record<string, string>;
  signalHash?: string;
  receipt?: Record<string, unknown>;
  costUsd?: number;
  ms: number;
  error?: string;
}

// Spend resets at the start of each UTC day, so the cap is a real daily cap and a busy day never stops purchases for good.
let spentUsd = 0;
let spentDay = new Date().toISOString().slice(0, 10);
let capHitAt: string | null = null;
const CAP_USD = Number(process.env.TELEGRAPH_DAILY_CAP_USD ?? "3");
function rollDay() {
  const day = new Date().toISOString().slice(0, 10);
  if (day !== spentDay) { spentDay = day; spentUsd = 0; capHitAt = null; }
}
export function spend() { rollDay(); return { day: spentDay, spentUsd: Math.round(spentUsd * 1000) / 1000, capUsd: CAP_USD, capHitAt }; }

let payFetch: typeof fetch | null = null;
function payer(): typeof fetch {
  if (payFetch) return payFetch;
  const key = process.env.TELEGRAPH_PAYER_KEY as `0x${string}` | undefined;
  if (!key) throw new Error("TELEGRAPH_PAYER_KEY is not set");
  payFetch = wrapFetchWithPaymentFromConfig(fetch, {
    schemes: [{ network: NET, client: new ExactEvmScheme(privateKeyToAccount(key)) }],
    spendControls: { allowedAssets: [{ network: NET, asset: USDC, maxAmountPerPayment: "50000" }] }, // $0.05 per answer max
  }) as typeof fetch;
  return payFetch;
}

/** One paid answer. minerId pins a miner; omit it to let Telegraph route to its top ranked miner. Never throws. */
export async function ask(intent: string, params: Record<string, unknown>, minerId?: string): Promise<Answer> {
  // Routed asks (no pinned miner) settle in USDC on Monad when TELEGRAPH_SETTLE=monad.
  if (!minerId && process.env.TELEGRAPH_SETTLE === "monad") return askMonad(intent, params);
  const t0 = Date.now();
  rollDay();
  if (spentUsd >= CAP_USD) {
    if (!capHitAt) { capHitAt = new Date().toISOString(); console.warn(`[telegraph] daily cap $${CAP_USD} reached at ${capHitAt}`); }
    return { intent, params, ok: false, status: 0, ms: 0, error: `daily cap $${CAP_USD} reached; resets at 00:00 UTC` };
  }
  try {
    const res = await payer()(`${NODE}/engine/v1/ask${minerId ? `/${minerId}` : ""}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ intent, params }),
    });
    const text = await res.text();
    let body: any = {};
    try { body = JSON.parse(text); } catch { body = { error: text.slice(0, 300) }; }
    const r = res.headers.get("x-telegraph-receipt");
    const receipt = r ? JSON.parse(Buffer.from(r, "base64").toString()) : undefined;
    const costUsd = typeof body.cost_usd === "number" ? body.cost_usd : undefined;
    if (res.status === 200 && costUsd) { spentUsd += costUsd; bump("telegraphPurchases"); bump("telegraphSpendUsd", costUsd); }
    return {
      intent, params, ok: res.status === 200 && !!body.result, status: res.status,
      minerId: body.miner_id, minerName: body.miner_name, servedRank: body.served_rank,
      result: body.result, fieldStatus: body.field_status, signalHash: body.signal_hash,
      receipt, costUsd, ms: Date.now() - t0,
      error: res.status === 200 ? undefined : (body.reason || body.error || `HTTP ${res.status}`),
    };
  } catch (e) {
    return { intent, params, ok: false, status: 0, ms: Date.now() - t0, error: String(e).slice(0, 300) };
  }
}

export interface MinerInfo { id: string; slug: string; name: string; score?: number; rank?: number; host?: string }

const hostOf = (u: unknown): string | undefined => { try { return new URL(String(u)).hostname.toLowerCase(); } catch { return undefined; } };

/** Keep the best ranked miner per server, so two listings that sit on one machine or one API count once. A miner with no readable server is skipped. */
export function onePerHost(miners: MinerInfo[]): MinerInfo[] {
  const seen = new Set<string>();
  return miners.filter((m) => !!m.host && !seen.has(m.host) && !!seen.add(m.host));
}

/** Live miners for an intent, best scored first (free endpoint). */
export async function minersFor(intent: string, limit = 5): Promise<MinerInfo[]> {
  const res = await fetch(`${NODE}/api/miners?limit=5000`);
  const all = (await res.json()) as any[];
  const out: MinerInfo[] = [];
  for (const m of all) {
    if (!(m.supported_intents || []).includes(intent)) continue;
    const s = (m.scores || []).find((x: any) => x.intent_id === intent);
    out.push({ id: String(m.id), slug: m.slug, name: m.name, score: s?.score, rank: s?.rank, ...(hostOf(m.base_url) ? { host: hostOf(m.base_url)! } : {}) });
  }
  out.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  return out.slice(0, limit);
}

export type Role = "answer" | "verify" | "compare";
export type QuorumAnswer<T> = Answer & { role: Role; value?: T | undefined; used: boolean; rejectReason?: string | undefined };
export interface QuorumResult<T> {
  intent: string;
  answers: QuorumAnswer<T>[];
  value?: T | undefined; // agreed value, if any
  agreed: boolean;
  costUsd: number;
}

/**
 * Ask the routed top miner (answer) plus pinned miners (verify, compare) in parallel, extract a comparable value
 * from each, drop answers that fail `valid`, and accept a value only when at least `need` answers agree under `same`.
 */
export async function quorum<T>(opts: {
  intent: string;
  params: Record<string, unknown>;
  extract: (result: Record<string, unknown>) => T | undefined;
  valid?: (v: T) => string | undefined; // return a reason to reject
  same: (a: T, b: T) => boolean;
  pinned?: string[]; // miner ids for verify and compare
  need?: number;
  /** Ask only pinned miners that sit on different servers, with spares for the ones that fail. Used where an answer can move money. */
  separate?: MinerInfo[];
}): Promise<QuorumResult<T>> {
  const need = opts.need ?? 2;
  const grade = (a: Answer, role: Role): QuorumAnswer<T> => {
    if (!a.ok || !a.result) return { ...a, role, used: false, rejectReason: a.error || "no result" };
    const v = opts.extract(a.result);
    if (v === undefined || v === null) return { ...a, role, used: false, rejectReason: "field missing" };
    const bad = opts.valid?.(v);
    if (bad) return { ...a, role, value: v, used: false, rejectReason: bad };
    return { ...a, role, value: v, used: true };
  };
  const roles: Role[] = ["answer", "verify", "compare"];
  if (opts.separate) {
    const queue = opts.separate.slice(0, need + 3);
    const answers: QuorumAnswer<T>[] = [];
    while (queue.length && answers.filter((a) => a.used).length < need) {
      const batch = queue.splice(0, need - answers.filter((a) => a.used).length);
      const got = await Promise.all(batch.map((m) => ask(opts.intent, opts.params, m.id).then((a) => ({ ...a, minerId: m.id, minerName: a.minerName ?? m.name }))));
      for (const a of got) answers.push(grade(a, roles[Math.min(answers.length, 2)]!));
    }
    return settle(opts.intent, dropRepeats(answers), need, opts.same);
  }
  const pinned = opts.pinned ?? (await minersFor(opts.intent, 3)).map((m) => m.id);
  const plan: { role: Role; miner?: string }[] = [{ role: "answer" }, ...pinned.slice(0, 2).map((m, i) => ({ role: (i === 0 ? "verify" : "compare") as Role, miner: m }))];
  // The routed answer can settle on Monad (TELEGRAPH_SETTLE=monad); pinned verify and compare asks stay on the node.
  const raw = await Promise.all(plan.map((p) => (!p.miner && process.env.TELEGRAPH_SETTLE === "monad" ? askMonad(opts.intent, opts.params) : ask(opts.intent, opts.params, p.miner))));
  const answers = raw.map((a, i) => grade(a, plan[i]?.role ?? "answer"));
  return settle(opts.intent, dropRepeats(answers), need, opts.same);
}

/** The same miner answering twice is one opinion: only its first usable answer counts. */
function dropRepeats<T>(answers: QuorumAnswer<T>[]): QuorumAnswer<T>[] {
  const seen = new Set<string>();
  for (const a of answers) {
    if (!a.used || !a.minerId) continue;
    const id = String(a.minerId);
    if (seen.has(id)) { a.used = false; a.rejectReason = "the same miner already answered"; } else seen.add(id);
  }
  return answers;
}

function settle<T>(intent: string, answers: QuorumAnswer<T>[], need: number, same: (a: T, b: T) => boolean): QuorumResult<T> {
  const good = answers.filter((a) => a.used);
  let value: T | undefined;
  for (const a of good) if (good.filter((b) => same(a.value as T, b.value as T)).length >= need) { value = a.value as T; break; }
  for (const a of answers) if (a.used && value !== undefined && !same(a.value as T, value)) { a.used = false; a.rejectReason = "disagrees with quorum"; }
  return { intent, answers, value, agreed: value !== undefined, costUsd: answers.reduce((s, a) => s + (a.costUsd ?? 0), 0) };
}

/** A free-form ask for intents the node has no typed schema for yet (sent as {intent, query}), pinned to one miner. Never throws. */
export async function askQuery(intent: string, query: string, minerId: string): Promise<Answer> {
  const t0 = Date.now();
  rollDay();
  if (spentUsd >= CAP_USD) return { intent, params: { query }, ok: false, status: 0, ms: 0, error: `daily cap $${CAP_USD} reached` };
  const base = process.env.TELEGRAPH_QUERY_NODE ?? NODE;
  try {
    const res = await payer()(`${base}/engine/v1/ask/${minerId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ intent, query }) });
    const text = await res.text();
    let body: any = {};
    try { body = JSON.parse(text); } catch { body = { error: text.slice(0, 300) }; }
    const r = res.headers.get("x-telegraph-receipt");
    const receipt = r ? JSON.parse(Buffer.from(r, "base64").toString()) : undefined;
    const costUsd = typeof body.cost_usd === "number" ? body.cost_usd : undefined;
    if (res.status === 200 && costUsd) { spentUsd += costUsd; bump("telegraphPurchases"); bump("telegraphSpendUsd", costUsd); }
    return {
      intent, params: { query }, ok: res.status === 200 && !!(body.result ?? body.answer), status: res.status,
      minerId: body.miner_id, minerName: body.miner_name, result: body.result ?? body.answer, signalHash: body.signal_hash,
      receipt, costUsd, ms: Date.now() - t0, error: res.status === 200 ? undefined : (body.reason || body.error || `HTTP ${res.status}`),
    };
  } catch (e) {
    return { intent, params: { query }, ok: false, status: 0, ms: Date.now() - t0, error: String(e).slice(0, 300) };
  }
}

// ---------- Monad settlement (Truvian's public x402 gateway) ----------
/** Telegraph answers paid in USDC on Monad testnet through https://truvian.xyz/monad/v1 (x402 v2, charged only when an answer comes back). */
const MONAD_NET = "eip155:10143";
const MONAD_USDC = "0x534b2f3A21130d7a60830c2Df862319e593943A3";
const MONAD_GATEWAY = process.env.MONAD_GATEWAY ?? "https://truvian.xyz";
let monadFetch: typeof fetch | undefined;
function monadPayer(): typeof fetch {
  if (monadFetch) return monadFetch;
  const key = process.env.TELEGRAPH_PAYER_KEY as `0x${string}` | undefined;
  if (!key) throw new Error("TELEGRAPH_PAYER_KEY is not set");
  monadFetch = wrapFetchWithPaymentFromConfig(fetch, {
    schemes: [{ network: MONAD_NET, client: new ExactEvmScheme(privateKeyToAccount(key)) }],
    spendControls: { allowedAssets: [{ network: MONAD_NET, asset: MONAD_USDC, maxAmountPerPayment: "50000" }] },
  } as never) as typeof fetch;
  return monadFetch;
}
export interface MonadAnswer extends Answer { monadTx?: string | undefined; monadExplorer?: string | undefined }
/** One routed answer to a Telegraph intent, paid in USDC on Monad. Never throws. */
export async function askMonad(intent: string, params: Record<string, unknown>): Promise<MonadAnswer> {
  const t0 = Date.now(); rollDay();
  if (spentUsd >= CAP_USD) return { intent, params, ok: false, status: 0, ms: 0, error: `daily cap ${CAP_USD} reached` };
  try {
    const res = await monadPayer()(`${MONAD_GATEWAY}/monad/v1/ask`, { method: "POST", headers: { "content-type": "application/json", "x-client": "steady" }, body: JSON.stringify({ intent, params }) });
    const body = (await res.json().catch(() => ({}))) as any;
    const costUsd = typeof body.payment?.priceUsd === "number" ? body.payment.priceUsd : undefined;
    if (res.status === 200 && costUsd) { spentUsd += costUsd; bump("telegraphPurchases"); bump("telegraphSpendUsd", costUsd); }
    return {
      intent, params, ok: res.status === 200 && !!body.answer, status: res.status,
      minerId: body.telegraph?.minerId ?? undefined, minerName: body.telegraph?.minerName ?? undefined, servedRank: body.telegraph?.servedRank ?? undefined,
      result: body.answer ?? undefined, fieldStatus: body.fieldStatus, signalHash: body.telegraph?.signalHash ?? undefined,
      receipt: body.telegraph?.receipt ?? undefined, costUsd, ms: Date.now() - t0,
      monadTx: body.payment?.transaction ?? undefined, monadExplorer: body.payment?.explorer ?? undefined,
      error: res.status === 200 ? undefined : (body.message || body.error || `HTTP ${res.status}`),
    };
  } catch (e) { return { intent, params, ok: false, status: 0, ms: Date.now() - t0, error: String(e).slice(0, 300) }; }
}
