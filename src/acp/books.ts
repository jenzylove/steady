// Steady's books as an ACP business: every completed job with what the buyer paid, what Steady kept after the
// platform fee, what the Telegraph answers cost, the gas it spent, and the margin. Served at GET /acp/books.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { IncomingMessage } from "node:http";

export const BOOKS_FILE = process.env.ACP_BOOKS_PATH ?? resolve(process.env.GUARD_PATH ? dirname(process.env.GUARD_PATH) : resolve(process.cwd(), "data"), "acp-books.jsonl");

export interface BookEntry {
  jobId: string; chainId: number; at: string; buyer: string; wallet?: string | undefined;
  priceUsd: number; revenueUsd: number; telegraphUsd: number; gasUsd: number; marginUsd: number;
  payoutTx?: string | undefined; memoDigest?: string | undefined; note?: string | undefined;
}

export function loadBooks(file = BOOKS_FILE): BookEntry[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as BookEntry);
}

export function summarize(jobs: BookEntry[]) {
  const sum = (k: keyof BookEntry) => Math.round(jobs.reduce((s, j) => s + (Number(j[k]) || 0), 0) * 10000) / 10000;
  const revenue = sum("revenueUsd"), telegraph = sum("telegraphUsd"), gas = sum("gasUsd"), margin = sum("marginUsd");
  return { jobs: jobs.length, grossUsd: sum("priceUsd"), revenueUsd: revenue, telegraphUsd: telegraph, gasUsd: gas, marginUsd: margin, marginPct: revenue > 0 ? Math.round((margin / revenue) * 1000) / 10 : 0 };
}

/** GET /acp/books (public), POST /acp/books (the seller loop only, shared key). */
export async function booksRoute(req: IncomingMessage, url: URL, body: () => Promise<any>): Promise<{ status: number; body: unknown } | null> {
  if (url.pathname !== "/acp/books") return null;
  if (req.method === "GET") { const jobs = loadBooks(); return { status: 200, body: { summary: summarize(jobs), jobs } }; }
  if (req.method === "POST") {
    const k = process.env.ACP_BOOKS_KEY;
    if (!k || req.headers["x-steady-key"] !== k) return { status: 401, body: { error: "not allowed" } };
    const e = (await body()) as BookEntry;
    if (!e?.jobId || typeof e.revenueUsd !== "number") return { status: 400, body: { error: "jobId and revenueUsd are required" } };
    if (loadBooks().some((j) => j.jobId === e.jobId)) return { status: 200, body: { ok: true, duplicate: true } };
    mkdirSync(dirname(BOOKS_FILE), { recursive: true });
    appendFileSync(BOOKS_FILE, JSON.stringify(e) + "\n");
    return { status: 200, body: { ok: true } };
  }
  return { status: 405, body: { error: "GET or POST" } };
}
