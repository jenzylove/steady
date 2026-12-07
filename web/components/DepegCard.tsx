"use client";
import { useCallback, useEffect, useState } from "react";
import { Buffer } from "buffer";
import { Transaction, VersionedTransaction } from "@solana/web3.js";
import { useConnection } from "@solana/wallet-adapter-react";
import { call, post, SOLSCAN_TX } from "@/lib/api";
import { short } from "@/lib/format";
import { usePhantom } from "./Nav";
import { plain } from "./GuardCard";

type Check = { at: string; free?: number; market?: number; agreed: boolean; signals: string[]; miners?: string[]; costUsd: number; fire: boolean };
type Ev = { at: string; kind: string; note: string; signature?: string };
type Depeg = { symbol: string; amount: number; outSymbol: string; line: number; floor: number; summary: string; status: string; lastCheck?: Check; firedSignature?: string; events: Ev[] };
type State = { guards: Depeg[]; nonceAccount: string; balances: Record<string, number> };
type Step = { step: "create-nonce"; transaction: string; note: string } | { step: "sign-swap"; transaction: string; guard: Depeg };

const declined = (m: string) => /reject|cancel|declin|denied/i.test(m);
const OUT: Record<string, string> = { USDC: "USDT", USDT: "USDC", PYUSD: "USDC" };

export default function DepegCard({ wallet }: { wallet: string }) {
  const w = usePhantom();
  const { connection } = useConnection();
  const isOwner = w.connected && w.publicKey?.toBase58() === wallet;
  const [st, setSt] = useState<State | null>(null);
  const [symbol, setSymbol] = useState("");
  const [line, setLine] = useState(0.98);
  const [test, setTest] = useState(false);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [prepared, setPrepared] = useState<Extract<Step, { step: "sign-swap" }> | null>(null);
  const [edit, setEdit] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await call<State>(`/guard/depeg?wallet=${wallet}`, { timeoutMs: 30_000 });
      setSt(r);
      setSymbol((s) => s || Object.entries(r.balances).sort((a, b) => b[1] - a[1]).find(([, v]) => v >= 1)?.[0] || "");
    } catch { setSt({ guards: [], nonceAccount: "", balances: {} }); }
  }, [wallet]);
  useEffect(() => { load(); }, [load]);
  const live = st?.guards.filter((g) => g.status !== "cancelled" && g.status !== "prepared").at(-1);
  useEffect(() => { if (live?.status !== "armed") return; const t = setInterval(load, 30_000); return () => clearInterval(t); }, [live?.status, load]);

  if (!st) return null;
  const held = Object.entries(st.balances).filter(([, v]) => v >= 1);
  if (!held.length && !live) return null;
  const bal = st.balances[symbol] ?? 0;
  const amount = test ? Math.min(2, bal) : Math.floor(bal * 100) / 100;
  const ln = test ? 1.003 : line;

  const confirm = async (sig: string) => {
    for (let i = 0; i < 40; i++) {
      const s = (await connection.getSignatureStatuses([sig])).value[0];
      if (s?.err) throw new Error("failed on chain");
      if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return;
      await new Promise((r) => setTimeout(r, 1500));
    }
    throw new Error("the network is slow");
  };
  const prepare = async () => {
    setErr(""); setBusy("Building the swap and testing it on mainnet");
    try {
      let r = await post<Step>("/guard/depeg/prepare", { wallet, symbol, amount, line: ln }, 120_000);
      if (r.step === "create-nonce") {
        setBusy("Waiting for Phantom");
        const sig = await w.sendTransaction(Transaction.from(Buffer.from(r.transaction, "base64")), connection, { maxRetries: 3 });
        setBusy("Confirming on Solana"); await confirm(sig);
        r = await post<Step>("/guard/depeg/prepare", { wallet, symbol, amount, line: ln }, 120_000);
      }
      if (r.step === "sign-swap") setPrepared(r);
      else setErr("The guard account is not visible yet. Press the button again.");
    } catch (e) { const m = (e as Error).message || String(e); console.error("[steady depeg]", m); setErr(declined(m) ? "You declined in Phantom. Nothing was sent." : m); }
    finally { setBusy(""); }
  };
  const sign = async () => {
    if (!prepared || !w.signTransaction) return;
    setErr(""); setBusy("Waiting for Phantom");
    try {
      const signed = await w.signTransaction(VersionedTransaction.deserialize(new Uint8Array(Buffer.from(prepared.transaction, "base64"))));
      setBusy("Arming");
      await post("/guard/depeg/arm", { wallet, symbol, signed: Buffer.from(signed.serialize()).toString("base64") }, 60_000);
      setPrepared(null); setEdit(false); await load();
    } catch (e) { const m = (e as Error).message || String(e); console.error("[steady depeg]", m); setErr(declined(m) ? "You declined in Phantom. Nothing was sent." : m); }
    finally { setBusy(""); }
  };

  const c = live?.lastCheck;
  if (live && !edit) {
    const fired = live.status === "fired";
    return (
      <div className="guard" data-testid="depeg-armed" style={{ marginTop: 28 }}>
        <div className="g-head">
          <span className="kicker" style={{ display: "inline-flex", gap: 10, alignItems: "center" }}>{live.status === "armed" && <span className="live-dot" />} Depeg guard</span>
          <span className={`tag ${live.status === "armed" ? "solid" : fired ? "vial" : "warn"}`}>{live.status === "armed" ? "Armed" : fired ? "Swapped" : live.status === "stale" ? "Needs a new signature" : "Did not go through"}</span>
        </div>
        <h3 className="g-title">{fired ? `Your ${live.symbol} was swapped into ${live.outSymbol}` : `${live.amount} ${live.symbol} guarded at $${live.line}`}</h3>
        <p className="ink2" style={{ fontSize: 16, marginTop: 8 }}>{live.summary}</p>
        {live.firedSignature && <p style={{ marginTop: 8 }}><a className="hash" href={SOLSCAN_TX(live.firedSignature)} target="_blank" rel="noreferrer">See the swap on Solscan {short(live.firedSignature, 6, 6)}</a></p>}
        {c && (
          <div className="g-sub">
            <span className="kicker">Telegraph price miners</span>
            <p style={{ fontSize: 15, marginTop: 6 }}>
              {c.agreed && c.market !== undefined ? `${c.miners ? c.miners.join(", ") : "The miners"} ${c.miners ? "agree" : "agreed"} ${live.symbol} is $${c.market.toFixed(4)}${c.fire ? ", at or below your line, so the swap went out." : ", above your line, so nothing was sent."}` : "The miners did not agree on a price, so nothing was sent."}
              {!c.miners && c.signals.length > 0 && <span className="mute"> On this check, made before Dec 3 2026, one miner could answer twice. Steady now needs three different miners on three different servers.</span>}
              {c.signals.length > 0 && <span className="mono mute" style={{ fontSize: 12 }}> {c.signals.slice(0, 3).map((s) => short(s, 6, 4)).join(" ")}</span>}
            </p>
          </div>
        )}
        {!c && live.status === "armed" && <p className="mute" style={{ fontSize: 14, marginTop: 10 }}>Steady checks the free market price every 45 seconds and asks three Telegraph price miners when it nears your line.</p>}
        {isOwner && <div className="sign-row"><button className="btn btn-ghost btn-sm" onClick={() => { setEdit(true); setErr(""); }}>{fired ? "Guard again" : "Change the line"}</button></div>}
      </div>
    );
  }

  return (
    <div className="guard" data-testid="depeg-arm" style={{ marginTop: 28 }}>
      <div className="g-head"><span className="kicker">Depeg guard</span><span className="tag vial">Sign once</span></div>
      <h3 className="g-title">Guard your stablecoins</h3>
      <p className="ink2" style={{ fontSize: 16 }}>Wallets and lending oracles keep showing $1 while the market falls. Steady asks three different Telegraph price miners, and when all three agree your coin has dropped to your line, it sends the swap you signed. It never sells below 90 cents.</p>
      <div className="g-line" style={{ marginTop: 14 }}>
        <span>
          {held.map(([s, v]) => <button key={s} className={`chip ${s === symbol ? "on" : ""}`} onClick={() => setSymbol(s)} disabled={!!prepared}>{s} {v.toLocaleString("en-US", { maximumFractionDigits: 2 })}</button>)}
        </span>
        {!test && <>
          <span>Swap {amount.toLocaleString("en-US", { maximumFractionDigits: 2 })} {symbol} into {OUT[symbol]} if it falls to <strong className="mono">${line.toFixed(3)}</strong></span>
          <input type="range" min={0.9} max={0.995} step={0.005} value={line} disabled={!!prepared || !!busy} onChange={(e) => setLine(Number(e.target.value))} aria-label="Depeg line"
            style={{ ["--p" as string]: `${Math.round(((line - 0.9) / 0.095) * 100)}%` }} />
        </>}
        <label className="mute" style={{ fontSize: 14, display: "flex", gap: 8, alignItems: "center" }}>
          <input type="checkbox" checked={test} disabled={!!prepared} onChange={(e) => setTest(e.target.checked)} /> Test it now with up to 2 {symbol}: the line sits just above $1, so it fires as soon as the miners agree on the price.
        </label>
      </div>
      {!isOwner ? (
        <div className="sign-row">{!w.connected && <button className="btn" onClick={() => w.connectPhantom()}><span className="bub" /> {w.installed ? "Connect Phantom to arm" : "Get Phantom"}</button>}</div>
      ) : (
        <div className="sign-row">
          {!prepared
            ? <button className="btn" onClick={prepare} disabled={!!busy || amount <= 0}><span className="bub" /> {busy || "Set up my depeg guard"}</button>
            : <button className="btn" onClick={sign} disabled={!!busy}><span className="bub" /> {busy || "Sign the swap in Phantom"}</button>}
          {prepared && !busy && <span className="mute" style={{ fontSize: 14 }}>Phantom will not send it, so Phantom warns that it could be sent later. That is the point: Steady sends this swap only when three price miners agree the coin fell to your line.</span>}
        </div>
      )}
      {err && <p style={{ color: "var(--risk)", fontSize: 14, marginTop: 12 }}>{plain(err)}</p>}
    </div>
  );
}

