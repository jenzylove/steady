// Steady on Virtuals ACP: other agents hire Steady for a Solana wallet risk check, paid in USDC held in ACP escrow.
// On each funded job Steady reads the wallet from mainnet, buys the Telegraph answers it needs, and delivers the
// findings with a link to the signed memo. Drives the official acp CLI (IS_TESTNET=true for testnet).
// Run: ACP_BIN=<path to acp> npx tsx src/acp/provider.ts
import "dotenv/config";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";

const run = promisify(execFile);
// ACP_JS: path to the CLI entry (dist/bin/acp.js). Run through node directly so arguments are never shell parsed.
const JS = process.env.ACP_JS;
const BIN = process.env.ACP_BIN ?? "acp";
const cmd = (args: string[]): [string, string[]] => (JS ? [process.execPath, [JS, ...args]] : [BIN, args]);
const API = process.env.STEADY_API ?? "https://steady-api-production-df2c081e.up.railway.app";
const SITE = "https://steady.jdollar.site";
const PRICE = Number(process.env.ACP_PRICE ?? "0.5");
const FILE = process.env.ACP_EVENTS ?? "acp-provider-events.jsonl";

async function acp<T = any>(args: string[]): Promise<T> {
  const [c, a] = cmd([...args, "--json"]);
  const { stdout } = await run(c, a, { env: process.env, maxBuffer: 10 * 1024 * 1024 });
  return JSON.parse(stdout.trim().split("\n").filter(Boolean).at(-1) ?? "{}") as T;
}

const requirementOf = (e: any): Record<string, unknown> | undefined => {
  const c = e?.entry?.contentType === "requirement" ? e.entry.content : e?.entry?.event?.requirement ?? e?.requirement;
  if (!c) return undefined;
  try { return typeof c === "string" ? JSON.parse(c) : c; } catch { return { text: String(c) }; }
};
const walletIn = (r?: Record<string, unknown>) => {
  const s = String(r?.wallet ?? r?.address ?? r?.text ?? "");
  return s.match(/[1-9A-HJ-NP-Za-km-z]{32,44}/)?.[0];
};

/** The work: Steady's full wallet read and advice, summarised for an agent. */
export async function checkWallet(wallet: string): Promise<string> {
  const r = await fetch(`${API}/advise`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet }) });
  const j = (await r.json()) as { advice?: { totalUsd: number; findings: { severity: string; title: string }[]; costUsd: number }; memo?: { digest?: string }; error?: string };
  if (!j.advice) return JSON.stringify({ wallet, ok: false, reason: j.error ?? "the wallet could not be read" });
  const a = j.advice;
  return JSON.stringify({
    wallet, ok: true, netWorthUsd: Math.round(a.totalUsd * 100) / 100,
    findings: a.findings.slice(0, 8).map((f) => ({ severity: f.severity, finding: f.title })),
    telegraphSpendUsd: a.costUsd, memoDigest: j.memo?.digest,
    open: `${SITE}/app?wallet=${wallet}`,
  });
}

const requirements = new Map<string, Record<string, unknown>>();
const budgeted = new Set<string>(), delivered = new Set<string>(), booked = new Set<string>();
const spendOf = new Map<string, number>(), ethAt = new Map<string, number>();
const ME = process.env.ACP_WALLET ?? "0x69f5b7feb80497cfd8995817f150fe23b6452a65";
async function ethBalance(): Promise<number> {
  const r = await fetch("https://base-rpc.publicnode.com", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [ME, "latest"] }) });
  return Number(BigInt(((await r.json()) as { result: string }).result)) / 1e18;
}
async function ethUsd(): Promise<number> {
  try { const j = (await (await fetch("https://lite-api.jup.ag/price/v3?ids=7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs")).json()) as Record<string, { usdPrice?: number }>; return j["7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs"]?.usdPrice ?? 0; } catch { return 0; }
}

async function handle(e: any): Promise<void> {
  const id = String(e.jobId ?? ""), chain = String(e.chainId ?? "");
  const tools: string[] = (e.availableTools ?? []).map((x: string) => String(x).replace(/[_-]/g, "").toLowerCase());
  console.log(`[acp] event job ${id} status ${e.status} tools ${tools.join(",")} ${e.entry?.event?.type ?? e.entry?.contentType ?? ""}`);
  const req = requirementOf(e);
  if (req) requirements.set(id, req);
  if (tools.includes("setbudget") && !budgeted.has(id)) {
    budgeted.add(id); ethAt.set(id, await ethBalance().catch(() => NaN));
    await acp(["provider", "set-budget", "--job-id", id, "--amount", String(PRICE), "--chain-id", chain]);
    console.log(`[acp] job ${id}: budget ${PRICE} USDC`);
  }
  if (tools.includes("submit") && !delivered.has(id)) {
    delivered.add(id);
    const r = requirements.get(id) ?? (await acp(["job", "history", "--job-id", id, "--chain-id", chain]).then((h: any) => requirementOf({ entry: (h.messages ?? h.entries ?? []).find((m: any) => m.contentType === "requirement") })).catch(() => undefined));
    const wallet = walletIn(r);
    const deliverable = wallet ? await checkWallet(wallet) : JSON.stringify({ ok: false, reason: "send a Solana wallet address as {\"wallet\": \"...\"}" });
    try { spendOf.set(id, Number(JSON.parse(deliverable).telegraphSpendUsd) || 0); } catch { spendOf.set(id, 0); }
    await acp(["provider", "submit", "--job-id", id, "--deliverable", deliverable, "--chain-id", chain]);
    console.log(`[acp] job ${id}: delivered for ${wallet ?? "no wallet"}`);
  }
  if (e.status === "completed" && !booked.has(id)) {
    booked.add(id);
    const gasEth = ethAt.has(id) ? Math.max(0, (ethAt.get(id) ?? 0) - (await ethBalance().catch(() => ethAt.get(id) ?? 0))) : 0;
    const gasUsd = Math.round(gasEth * (await ethUsd()) * 10000) / 10000;
    const revenueUsd = Math.round(PRICE * 0.9 * 10000) / 10000, telegraphUsd = spendOf.get(id) ?? 0;
    const entry = { jobId: id, chainId: Number(chain), at: new Date().toISOString(), buyer: String(e.entry?.event?.client ?? ""), priceUsd: PRICE, revenueUsd, telegraphUsd, gasUsd, marginUsd: Math.round((revenueUsd - telegraphUsd - gasUsd) * 10000) / 10000 };
    await fetch(`${API}/acp/books`, { method: "POST", headers: { "content-type": "application/json", "x-steady-key": process.env.ACP_BOOKS_KEY ?? "" }, body: JSON.stringify(entry) }).catch(() => {});
    console.log(`[acp] job ${id}: completed, booked margin ${entry.marginUsd} USDC`);
  }
  if (e.status === "rejected") console.log(`[acp] job ${id}: rejected (${e.entry?.event?.reason ?? "no reason"})`);
}

export const sellerState = { ready: false, lastDrainAt: null as string | null };

export async function main(): Promise<void> {
  let me: any;
  // On a new host the key has to be approved by the owner first: wait for it instead of crashing.
  while (!(me = await acp(["agent", "whoami"]).catch(() => undefined)) || me.error) { console.log("[acp] waiting for sign in and key approval"); await new Promise((r) => setTimeout(r, 30_000)); }
  sellerState.ready = true;
  console.log("[acp] Steady provider as", me?.name ?? me?.agent?.name ?? "agent", me?.walletAddress ?? "");
  if (!existsSync(FILE) || process.env.ACP_SPAWN_LISTENER !== "off") {
    const [c, a] = cmd(["events", "listen", "--output", FILE, "--json"]);
    const l = spawn(c, a, { env: process.env, stdio: "ignore" });
    l.on("exit", (c) => { console.error("[acp] listener exited", c); process.exit(1); });
  }
  for (;;) {
    try {
      const d = await acp<{ events?: any[] }>(["events", "drain", "--file", FILE, "--limit", "10"]);
      sellerState.lastDrainAt = new Date().toISOString();
      for (const e of d.events ?? []) await handle(e).catch((err) => console.error("[acp] job", e.jobId, String(err).slice(0, 200)));
    } catch { /* file not created yet */ }
    await new Promise((r) => setTimeout(r, 5000));
  }
}

if (process.argv[1]?.endsWith("provider.ts")) main();
