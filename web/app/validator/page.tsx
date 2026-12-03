"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { call, isLikelyAddress } from "@/lib/api";
import { short } from "@/lib/format";

interface Health {
  vote: string; offline: boolean; silentHours: number; stakeSol: number; feeShownPct: number; feeChargedPct?: number;
  earned: { epoch: number; perSol: number }[]; vsMedian: number; status: "offline" | "fee_above_shown" | "lagging" | "ok";
}
interface Res { health: Health; median: { epoch: number; perSol: number }[]; epochDays: number; missedPer1000Sol: number; offlineCount: number; offlineSol: number }

const P2P = "FKsC411dik9ktS6xPADxs4Fk2SCENvAiuccQHLAPndvk";
const VERDICT = {
  offline: { word: "Offline", line: "It has stopped voting, so the SOL staked with it earns nothing.", color: "var(--risk)" },
  fee_above_shown: { word: "Fee above what it shows", line: "It took a bigger share of rewards last epoch than the fee it shows.", color: "var(--warn)" },
  lagging: { word: "Earning less", line: "Its stakers earned clearly less than the network median.", color: "var(--warn)" },
  ok: { word: "Doing fine", line: "Its stakers earned about what the network pays.", color: "var(--vial-ink)" },
} as const;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const n = (x: number, d = 2) => x.toLocaleString("en-US", { maximumFractionDigits: d });
const hours = (h: number) => (h >= 48 ? `${Math.round(h / 24)} days` : `${Math.max(1, Math.round(h))} hours`);

export default function ValidatorPage() {
  const [vote, setVote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [res, setRes] = useState<Res | null>(null);

  const check = async (v = vote) => {
    const a = v.trim();
    setErr(""); setRes(null);
    if (!isLikelyAddress(a)) return setErr("Paste a validator's vote account. It is a Solana address.");
    setBusy(true);
    try { setRes(await call<Res>(`/validator?vote=${a}`, { timeoutMs: 60_000 })); }
    catch (e) { const m = (e as Error).message; setErr(/not a Solana validator/.test(m) ? "That address is not a Solana validator's vote account." : /limit/.test(m) ? m : "The check did not finish. Try again in a minute."); }
    finally { setBusy(false); }
  };
  useEffect(() => { const q = new URLSearchParams(window.location.search).get("vote"); if (q) { setVote(q); check(q); } }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const h = res?.health;
  const v = h ? VERDICT[h.status] : null;
  const days = res ? Math.round(res.median.length * res.epochDays) : 0;
  return (
    <div className="wrap page">
      <div className="page-head">
        <span className="kicker">Check a validator</span>
        <h1 className="display page-title">Is your validator paying you?</h1>
        <p className="ink2 big">Paste any Solana validator. Steady reads its votes and rewards from the chain and tells you if it is offline, earning less than the network, or taking more than the fee it shows. No wallet needed.</p>
      </div>

      <div className="form-grid" style={{ marginTop: 30 }}>
        <div>
          <label className="kicker" htmlFor="vote">Validator vote account</label>
          <input id="vote" className="field" value={vote} onChange={(e) => setVote(e.target.value)} onKeyDown={(e) => e.key === "Enter" && check()} placeholder="Vote account address" spellCheck={false} autoComplete="off" />
        </div>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
          <button className="btn" onClick={() => check()} disabled={busy}><span className="bub" /> {busy ? "Reading Solana" : "Check it"}</button>
          <button className="linkbtn" onClick={() => { setVote(P2P); check(P2P); }} disabled={busy}>Try P2P.org&apos;s validator</button>
        </div>
        {err && <p style={{ color: "var(--risk)", fontSize: 15 }}>{err}</p>}
      </div>

      {h && v && res && (
        <div style={{ marginTop: 70, paddingTop: 44, borderTop: "1px solid var(--line)" }}>
          <span className="kicker" style={{ display: "block" }}>Validator {short(h.vote, 6, 6)} · {n(h.stakeSol, 0)} SOL staked with it</span>
          <div className="display verdict-big" style={{ color: v.color, marginTop: 10 }}>{v.word}</div>
          <p className="big" style={{ marginTop: 16, maxWidth: 720 }}>{v.line}</p>

          <dl className="kv" style={{ marginTop: 28 }}>
            <div><dt>Earned vs network median</dt><dd>{pct(h.vsMedian)} over {days} days</dd></div>
            <div><dt>Fee it shows</dt><dd>{n(h.feeShownPct)}%</dd></div>
            {h.feeChargedPct !== undefined && <div><dt>Fee it took last epoch</dt><dd>{n(h.feeChargedPct)}%</dd></div>}
            <div><dt>Last vote</dt><dd>{h.silentHours < 0.1 ? "just now" : `${hours(h.silentHours)} ago`}</dd></div>
            <div><dt>Missed per 1,000 SOL staked</dt><dd>{n(res.missedPer1000Sol, 4)} SOL</dd></div>
          </dl>

          <p className="mute" style={{ fontSize: 14, marginTop: 22, maxWidth: 720 }}>
            Right now {n(res.offlineCount, 0)} validators are offline, with {n(res.offlineSol, 0)} SOL staked on them. Rewards are measured before tips. Since Solana stopped writing the fee into its reward records, Steady works out the fee a validator took from what its own account was paid.
          </p>

          {h.status !== "ok" && (
            <p style={{ fontSize: 17, marginTop: 26 }}>
              Staking with it? Open <Link href="/app" className="hash">your wallet in Steady</Link>: it prepares the unstake for you to sign, and shows healthy places to stake instead.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
