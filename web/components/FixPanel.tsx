"use client";
import { useState } from "react";
import { VersionedTransaction } from "@solana/web3.js";
import { useConnection } from "@solana/wallet-adapter-react";
import { post, SOLSCAN_TX, type BuiltFix, type FixSpec, type Signed } from "@/lib/api";
import { short } from "@/lib/format";
import { usePhantom } from "./Nav";
import Memo from "./Memo";
import { plain } from "./GuardCard";

const VERB: Record<string, string> = { repay: "Repay", deposit: "Deposit", withdraw: "Withdraw", revoke: "Revoke", swap: "Swap", move: "Move", stake: "Stake", unstake: "Unstake" };

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function plainError(err: string): string {
  if (/InsufficientFunds|insufficient/i.test(err)) return "the wallet does not hold enough of the token to do this right now";
  if (/AccountNotFound/i.test(err)) return "an account this needs does not exist yet (often the wallet has no SOL for fees)";
  if (/BlockhashNotFound/i.test(err)) return "the network moved on before it could be tried; prepare it again";
  return "Solana refused it when Steady tried it without sending";
}

/** True when the API has a builder for this fix (see src/fix/build.ts). Others are shown as advice only. */
export function hasBuilder(fix: FixSpec): boolean {
  if (fix.protocol === "kamino" && (fix.action === "repay" || fix.action === "withdraw" || fix.action === "deposit")) return true;
  if (fix.protocol === "marginfi" && fix.action === "repay" && !!fix.account && !!fix.mintIn) return true;
  if ((fix.action === "stake" || fix.action === "unstake") && !!fix.account) return true;
  if (fix.action === "revoke" && !!fix.account) return true;
  if (fix.action === "swap" && !!fix.mintIn && !!fix.mintOut) return true;
  return false;
}

const SOL = "So11111111111111111111111111111111111111112";
const trim = (x: number) => String(Math.floor(x * 1e6) / 1e6);

export default function FixPanel({ wallet, fix: rec, adviceMemo }: { wallet: string; fix: FixSpec; adviceMemo?: Signed<unknown> }) {
  // The person picks how much and where, inside what Steady recommended; Steady signs only choices inside that range.
  const adjustable = rec.max !== undefined;
  const [amountText, setAmountText] = useState(trim(rec.amount));
  const [target, setTarget] = useState(rec.mintOut);
  const amount = Number(amountText);
  const amountErr = !adjustable ? "" : !(amount > 0) ? "Enter an amount." : amount > rec.max! ? `You have ${trim(rec.max!)} ${rec.unit ?? ""} to use.` : amount < (rec.min ?? 0) ? `The smallest amount is ${trim(rec.min!)} ${rec.unit ?? ""}.` : "";
  const fix: FixSpec = adjustable ? { ...rec, amount: amountErr ? rec.amount : amount, mintOut: target } : { ...rec, mintOut: target };
  const choice = rec.choices?.find((c) => c.mint === target);
  const [state, setState] = useState<"idle" | "building" | "built" | "error">("idle");
  const [built, setBuilt] = useState<BuiltFix | null>(null);
  const [memo, setMemo] = useState<Signed<unknown> | null>(null);
  const [memoNote, setMemoNote] = useState("");
  const [err, setErr] = useState("");
  const [sig, setSig] = useState("");
  const [signing, setSigning] = useState(false);
  const [signErr, setSignErr] = useState("");
  const w = usePhantom();
  const { connection } = useConnection();

  // Any change after a build means the built transaction no longer matches: build again.
  const changed = () => { if (state === "built" || state === "error") { setState("idle"); setBuilt(null); setMemo(null); setSig(""); } };

  const prepare = async () => {
    if (amountErr) return;
    setState("building"); setErr(""); setSig(""); setSignErr("");
    try {
      const r = await post<{ built: BuiltFix; memo: Signed<unknown> | null; memoNote?: string }>("/fix", { wallet, fix, adviceMemo }, 150_000);
      setBuilt(r.built); setMemo(r.memo); setMemoNote(r.memo ? "" : r.memoNote ?? ""); setState("built");
    } catch (e) { setErr((e as Error).message); setState("error"); }
  };

  const signer = w.publicKey?.toBase58();
  const sign = async () => {
    if (!built?.transaction) return;
    setSignErr("");
    if (!w.connected) { w.connectPhantom(); return; }
    if (signer !== wallet) { setSignErr(`This fix is built for ${short(wallet)}. Phantom is connected to ${short(signer ?? "")}. Switch accounts in Phantom and connect again.`); return; }
    setSigning(true);
    try {
      const tx = VersionedTransaction.deserialize(b64ToBytes(built.transaction));
      const s = await w.sendTransaction(tx, connection, { skipPreflight: false, maxRetries: 3 });
      setSig(s);
    } catch (e) {
      const m = (e as Error).message || String(e);
      setSignErr(/reject|cancel|declin/i.test(m) ? "You declined in Phantom. Nothing was sent." : `Phantom could not send it: ${m}`);
    } finally { setSigning(false); }
  };

  const sim = built?.simulation;
  const buildable = hasBuilder(fix);
  return (
    <div className="fix">
      <div className="fix-head">
        <div>
          <span className="kicker">The fix</span>
          <p style={{ fontSize: 18, marginTop: 4 }}>{fix.reason}</p>
          {fix.expected && (
            <p className="mono ink2" style={{ fontSize: 14, marginTop: 4 }}>
              {fix.expected.metric} {fix.expected.before} <span className="vial-text">→ {fix.expected.after}</span>
            </p>
          )}
        </div>
        {!buildable && <span className="tag">Advice only</span>}
        {buildable && !adjustable && !rec.choices && state !== "built" && (
          <button className="btn" onClick={prepare} disabled={state === "building"}>
            <span className="bub" /> {state === "building" ? "Building and testing" : state === "error" ? "Try again" : `Prepare fix`}
          </button>
        )}
      </div>

      {rec.choices && (
        <div className="pick" role="radiogroup" aria-label="Where it goes">
          {rec.choices.map((c) => (
            <label key={c.mint} className={`pick-row${c.mint === target ? " on" : ""}`}>
              <input type="radio" name={`to-${rec.mintIn}`} checked={c.mint === target} onChange={() => { setTarget(c.mint); changed(); }} />
              <span className="pick-name">{c.mint === SOL ? "Back to SOL" : c.symbol}</span>
              {c.pct !== undefined && <span className="mono">{c.pct}% a year</span>}
              {c.validators !== undefined && <span className="mute">{c.validators} validators</span>}
              {c.mint === rec.mintOut && <span className="tag">Suggested</span>}
              {c.confirmed && <span className="mute" style={{ fontSize: 13 }}>rate confirmed by Telegraph miners</span>}
              {c.site && <a className="pick-site" href={c.site} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>Its own site</a>}
            </label>
          ))}
        </div>
      )}

      {adjustable && (
        <div className="amount-row">
          <label className="amount-box">
            <span className="kicker">How much</span>
            <span className="amount-in">
              <input inputMode="decimal" value={amountText} onChange={(e) => { setAmountText(e.target.value.replace(",", ".")); changed(); }} aria-label={`Amount in ${rec.unit ?? "tokens"}`} />
              <span className="mono">{rec.unit}</span>
            </span>
          </label>
          {[0.25, 0.5, 1].map((f) => (
            <button key={f} type="button" className="btn btn-ghost btn-sm" onClick={() => { setAmountText(trim(Math.max(rec.min ?? 0, rec.max! * f))); changed(); }}>{f === 1 ? "Max" : f === 0.5 ? "Half" : "25%"}</button>
          ))}
          {amountErr && <p style={{ color: "var(--risk)", fontSize: 14, width: "100%" }}>{amountErr}</p>}
        </div>
      )}

      {rec.mintIn === SOL && choice && choice.mint !== SOL && (
        <p className="ink2" style={{ fontSize: 15, marginTop: 14 }}>
          Your SOL goes into the {choice.symbol} staking pool, and {choice.symbol} comes to your own wallet. Steady never holds it. Swap it back to SOL at any time, here or on {choice.site ? <a href={choice.site} target="_blank" rel="noreferrer">{choice.symbol}&apos;s own site</a> : `${choice.symbol}'s own site`}.
        </p>
      )}

      {buildable && (adjustable || rec.choices) && state !== "built" && (
        <button className="btn" style={{ marginTop: 18 }} onClick={prepare} disabled={state === "building" || !!amountErr}>
          <span className="bub" /> {state === "building" ? "Building and testing" : state === "error" ? "Try again" : `Prepare ${adjustable && !amountErr ? `${trim(amount)} ${rec.unit ?? ""}`.trim() : "fix"}`}
        </button>
      )}

      {!buildable && <p className="mute" style={{ fontSize: 14 }}>Steady cannot build this one for you yet. You can do it in {fix.protocol}&apos;s own app.</p>}
      {state === "building" && <p className="mute" style={{ fontSize: 14 }}><span className="live-dot" /> Steady rereads the wallet, builds the {VERB[fix.action]?.toLowerCase() ?? fix.action} for it, and runs it on mainnet without sending. This takes about half a minute.</p>}
      {state === "error" && <p style={{ color: "var(--risk)" }}>{plain(err)}</p>}

      {state === "built" && built && (
        <div className="fix-result">
          {built.unsupported ? (
            <p><span className="tag warn">Not built</span> Steady could not prepare this one: {built.unsupported}</p>
          ) : sim?.ok ? (
            <p style={{ fontSize: 18 }}><span className="tag solid">Ready to sign</span> Steady just tested this exact transaction on live Solana: <strong>it would succeed.</strong>{sim.unitsConsumed ? <span className="mute mono" style={{ fontSize: 13 }}> {sim.unitsConsumed.toLocaleString("en-US")} compute units</span> : null}</p>
          ) : sim ? (
            <p style={{ fontSize: 18 }}><span className="tag risk">Would fail</span> Run on mainnet just now: it would not go through, because {plainError(sim.err ?? "of an unknown error")}.</p>
          ) : (
            <p className="mute">Built, but the test result did not come back.</p>
          )}

          {built.summary && !built.unsupported && <p style={{ fontSize: 16, marginTop: 8 }}>{built.summary}</p>}

          {sim && sim.logsTail.length > 0 && (
            <details className="drawer" style={{ marginTop: 12 }}>
              <summary>What the program said</summary>
              <pre className="logs">{sim.logsTail.join("\n")}</pre>
            </details>
          )}

          {built.transaction && (
            <div className="sign-row">
              {sig ? (
                <p style={{ fontSize: 18 }}><span className="tag solid">Sent</span> Signed in Phantom and sent. <a href={SOLSCAN_TX(sig)} target="_blank" rel="noreferrer" className="hash">See it on Solscan {short(sig, 6, 6)}</a></p>
              ) : (
                <>
                  <button className="btn" onClick={sign} disabled={signing || !sim?.ok}>
                    <span className="bub" /> {signing ? "Waiting for Phantom" : !w.connected ? (w.installed ? "Connect Phantom to sign" : "Get Phantom to sign") : "Sign in Phantom"}
                  </button>
                  <span className="mute" style={{ fontSize: 14 }}>
                    {!sim?.ok ? "Signing is off because the test says it would fail." : "Phantom shows you the transaction to approve. Nothing moves until you do."}
                  </span>
                </>
              )}
              {signErr && <p style={{ color: "var(--risk)", width: "100%", fontSize: 14 }}>{plain(signErr)}</p>}
            </div>
          )}
          <button className="linkbtn" style={{ fontSize: 14, marginTop: 14 }} onClick={prepare}>Prepare it again with fresh numbers</button>
          {!memo && memoNote && <p className="mute" style={{ fontSize: 13, marginTop: 12 }}>No signed memo for this one: {memoNote}.</p>}
          {memo && <details className="drawer" style={{ marginTop: 16 }}><summary>The signed memo for this fix</summary><div style={{ marginTop: 14 }}><Memo memo={memo} title="Fix memo" /></div></details>}
        </div>
      )}
    </div>
  );
}
