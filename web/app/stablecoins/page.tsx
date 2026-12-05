"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { call } from "@/lib/api";
import { short } from "@/lib/format";

interface Answer { minerId?: string; minerName?: string; valueUsd?: number; source?: string; kind: "issuer_report" | "supply_restated" | "rejected"; why: string; signalHash?: string }
interface Coin {
  symbol: string; issuer: string; supplyUsd: number; solanaSupplyUsd: number; price?: number; reservesUsd?: number; reservesSource?: string;
  backing: "covered" | "matches_supply" | "short" | "unknown"; answers: Answer[]; exit?: { at10k?: number; at1m?: number };
}

const BACKING = {
  covered: { word: "Covered", color: "var(--vial-ink)" },
  matches_supply: { word: "In line with supply", color: "var(--vial-ink)" },
  short: { word: "Reserves below supply", color: "var(--risk)" },
  unknown: { word: "No reserve report found", color: "var(--warn)" },
} as const;
const KIND = { issuer_report: "Counted", supply_restated: "Set aside", rejected: "Rejected" } as const;
const bn = (x: number) => `$${(x / 1e9).toFixed(2)}B`;
const cost = (x?: number) => (x === undefined ? "no route right now" : x < 0.01 ? "under 0.01%" : `${x.toFixed(2)}%`);

export default function StablecoinsPage() {
  const [coins, setCoins] = useState<Coin[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { call<{ coins: Coin[] }>("/stablecoins", { timeoutMs: 90_000 }).then((r) => setCoins(r.coins)).catch(() => setErr("The stablecoin check did not load. Try again in a minute.")); }, []);

  return (
    <div className="wrap page">
      <div className="page-head">
        <span className="kicker">Stablecoins on Solana</span>
        <h1 className="display page-title">Is your dollar really a dollar?</h1>
        <p className="ink2 big">For USDC, USDT and PYUSD: are the published reserves at least the coin&apos;s supply, is it holding $1, and what does it cost to get out. Steady buys the reserve figures from Telegraph miners and sorts every answer.</p>
      </div>

      {err && <p style={{ color: "var(--risk)", marginTop: 30 }}>{err}</p>}
      {!coins && !err && <p className="mute" style={{ marginTop: 30 }}><span className="live-dot" /> Asking Telegraph&apos;s reserve miners and reading prices. About 20 seconds.</p>}

      {coins?.map((c) => {
        const b = BACKING[c.backing];
        return (
          <section key={c.symbol} style={{ marginTop: 56, paddingTop: 36, borderTop: "1px solid var(--line)" }}>
            <span className="kicker">{c.symbol} · issued by {c.issuer}</span>
            <div className="display" style={{ fontSize: "clamp(34px, 6vw, 60px)", color: b.color, marginTop: 8 }}>{b.word}</div>

            <dl className="kv" style={{ marginTop: 22 }}>
              <div><dt>Published reserves</dt><dd>{c.reservesUsd ? bn(c.reservesUsd) : "not found"}</dd></div>
              <div><dt>Supply</dt><dd>{bn(c.supplyUsd)}</dd></div>
              <div><dt>Of that on Solana</dt><dd>{bn(c.solanaSupplyUsd)}</dd></div>
              <div><dt>Price now</dt><dd>{c.price !== undefined ? `$${c.price.toFixed(4)}` : "not read"}</dd></div>
              <div><dt>Get out, $10,000</dt><dd>{cost(c.exit?.at10k)}</dd></div>
              <div><dt>Get out, $1,000,000</dt><dd>{cost(c.exit?.at1m)}</dd></div>
            </dl>

            {c.reservesSource && <p className="mute" style={{ fontSize: 14, marginTop: 14 }}>Reserves from: {c.reservesSource}</p>}

            <details className="drawer" style={{ marginTop: 18 }}>
              <summary>What each Telegraph miner said, {c.answers.filter((a) => a.kind === "issuer_report").length} of {c.answers.length} counted</summary>
              <ul className="gaps" style={{ marginTop: 12 }}>
                {c.answers.map((a, i) => (
                  <li key={i} style={{ marginBottom: 12 }}>
                    <strong>{KIND[a.kind]}</strong> · {a.minerName ?? (a.minerId ? `miner ${a.minerId}` : "a miner")}{a.valueUsd ? `, said ${bn(a.valueUsd)}` : ""}. {a.why[0]!.toUpperCase() + a.why.slice(1)}.
                    {a.signalHash && <span className="mono mute" style={{ fontSize: 12 }}> {short(a.signalHash, 6, 4)}</span>}
                  </li>
                ))}
              </ul>
            </details>
          </section>
        );
      })}

      {coins && (
        <p className="mute" style={{ fontSize: 14, marginTop: 50, maxWidth: 760 }}>
          Reserves are what each issuer publishes and a miner picked up: attested, not audited by Steady. An issuer reports on its own schedule, so reserves are only called short when they sit 3% or more below the lowest supply of the past month. Hold one of these? <Link href="/app" className="hash">Open your wallet</Link> to see where yours sits and what getting out costs at your size.
        </p>
      )}
    </div>
  );
}
