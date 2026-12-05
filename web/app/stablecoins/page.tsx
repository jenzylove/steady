"use client";
import { useEffect, useState } from "react";
import Door from "@/components/Door";
import { call } from "@/lib/api";
import { short } from "@/lib/format";

interface Answer { minerId?: string; minerName?: string; valueUsd?: number; source?: string; kind: "issuer_report" | "supply_restated" | "rejected"; why: string; signalHash?: string }
interface Coin {
  symbol: string; issuer: string; supplyUsd: number; price?: number; reservesUsd?: number;
  backing: "covered" | "matches_supply" | "short" | "unknown"; answers: Answer[]; exit?: { at10k?: number; at1m?: number };
}

const OFF_PEG = 0.005;
const KIND = { issuer_report: "Counted", supply_restated: "Set aside", rejected: "Rejected" } as const;
const bn = (x: number) => `$${(x / 1e9).toFixed(2)}B`;
const cost = (x?: number) => (x === undefined ? "no route now" : x < 0.01 ? "under 0.01%" : `${x.toFixed(2)}%`);

function verdict(c: Coin): { word: string; color: string } {
  if (c.price !== undefined && Math.abs(c.price - 1) > OFF_PEG) return { word: `Off its dollar, $${c.price.toFixed(4)}`, color: "var(--risk)" };
  if (c.backing === "short") return { word: "Reserves below supply", color: "var(--risk)" };
  if (c.backing === "unknown") return { word: "Holding $1, reserves not confirmed today", color: "var(--warn)" };
  return { word: "Holding $1, reserves confirmed", color: "var(--vial-ink)" };
}

export default function StablecoinsPage() {
  const [coins, setCoins] = useState<Coin[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { call<{ coins: Coin[] }>("/stablecoins", { timeoutMs: 90_000 }).then((r) => setCoins(r.coins)).catch(() => setErr("Today's stablecoin readings did not load. Try again in a minute.")); }, []);

  return (
    <div className="wrap page">
      <div className="page-head">
        <span className="kicker">Your dollars on Solana</span>
        <h1 className="display page-title">Where should your dollars sit?</h1>
        <p className="ink2 big">Paste your wallet. Steady finds every USDC, USDT and PYUSD you hold, in your wallet or lent out, and tells you if any of it is at risk. If a coin slips off its dollar, Steady prepares the swap to a safer one, and a depeg guard can send it for you.</p>
      </div>

      <div style={{ marginTop: 34, maxWidth: 760 }}>
        <Door cta="Check my dollars" />
      </div>

      <section style={{ marginTop: 80, paddingTop: 36, borderTop: "1px solid var(--line)" }}>
        <span className="kicker">Today</span>
        {err && <p style={{ color: "var(--risk)", marginTop: 16 }}>{err}</p>}
        {!coins && !err && <p className="mute" style={{ marginTop: 16 }}><span className="live-dot" /> Reading prices and reserve reports. About 20 seconds.</p>}
        {coins && (
          <div className="does" style={{ marginTop: 18 }}>
            {coins.map((c) => {
              const v = verdict(c);
              return (
                <div key={c.symbol} className="does-i">
                  <span className="kicker">{c.symbol} · {c.issuer}</span>
                  <h3 className="does-t" style={{ color: v.color }}>{v.word}</h3>
                  <dl className="kv">
                    <div><dt>Reserves</dt><dd>{c.reservesUsd ? bn(c.reservesUsd) : "not found"}</dd></div>
                    <div><dt>Supply</dt><dd>{bn(c.supplyUsd)}</dd></div>
                    <div><dt>Get out, $1M</dt><dd>{cost(c.exit?.at1m)}</dd></div>
                  </dl>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {coins && (
        <details className="drawer" style={{ marginTop: 56 }}>
          <summary>How Steady checks the reserve numbers</summary>
          <div className="drawer-body">
            <p className="ink2" style={{ maxWidth: 760 }}>Reserve figures are bought from Telegraph miners. A figure counts only when it names the issuer&apos;s own report. A figure that is just the coin&apos;s supply is set aside, and an empty or impossible one is rejected. Reserves are what each issuer publishes: attested, not audited by Steady. They are called short only when they sit 3% or more below the lowest supply of the past month, because issuers report on their own schedule.</p>
            {coins.map((c) => (
              <div key={c.symbol} style={{ marginTop: 22 }}>
                <span className="kicker">{c.symbol}</span>
                <ul className="gaps" style={{ marginTop: 8 }}>
                  {c.answers.map((a, i) => (
                    <li key={i} style={{ marginBottom: 8 }}>
                      <strong>{KIND[a.kind]}</strong> · {a.minerName ?? (a.minerId ? `miner ${a.minerId}` : "a miner")}{a.valueUsd ? `, said ${bn(a.valueUsd)}` : ""}. {a.why[0]!.toUpperCase() + a.why.slice(1)}.
                      {a.signalHash && <span className="mono mute" style={{ fontSize: 12 }}> {short(a.signalHash, 6, 4)}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
