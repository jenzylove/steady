import Link from "next/link";
import HeroDemo from "@/components/HeroDemo";
import Flow from "@/components/Flow";
import Door from "@/components/Door";
import LedgerPreview from "@/components/LedgerPreview";
import MinerLive from "@/components/MinerLive";
import Reveal from "@/components/Reveal";
import RunningNow from "@/components/RunningNow";

function Tilted({ text, start = 0 }: { text: string; start?: number }) {
  return (
    <>
      {text.split(" ").map((w, k) => (
        <span key={k} className="tilt-word" style={{ animationDelay: `${start + k * 90}ms` }}>{w}&nbsp;</span>
      ))}
    </>
  );
}

const FAQ = [
  { q: "Does Steady hold my keys or my money?", a: "No. Steady only reads public chain data. When it prepares a fix, the transaction goes to Phantom and nothing happens unless you sign it there. If you arm a guard, you sign its one transaction in advance and can cancel it at any time." },
  { q: "Do I need to connect a wallet to look?", a: "No. Paste any address and Steady reads it. You connect Phantom only when you want to sign a fix for your own wallet." },
  { q: "What is Telegraph, and why ask miners at all?", a: "Telegraph is a network where independent miners sell answers to questions, each with a receipt. Steady reads balances, loans and pools from the chain itself. It pays miners for what the chain cannot know, like protocol news and sanctions lists. For a lending rate it asks several miners and drops any answer far from the public rate, so a single wrong answer cannot steer you." },
  { q: "What happens when a miner is wrong?", a: "The answer is struck out and kept as evidence with the reason. In our own paid tests one miner said marginfi pays 330% on USDC, and one said $3.5M for an Orca pool that holds about $18M. Neither would have moved a cent." },
  { q: "How do I know the numbers are right?", a: "Steady's health number matched Kamino's own within 0.5% on 14 real loans, and marginfi's within 0.41% on 12, each read at the same moment on Nov 26. Every recommendation also comes as a signed memo listing each read and each miner answer, so you can check it yourself." },
  { q: "Does Steady keep working after I close the tab?", a: "Yes, if you want it to. Tap Watch this wallet after a read and the Steady Telegram bot rereads it every 15 minutes. It messages you only when a risk is new or gets worse, with the fix ready to sign. The numbers at the top of this page are live counts of that work." },
  { q: "What does it cost?", a: "Checking a wallet is free, up to 20 checks a day. Steady pays the miners. Payments to Telegraph run on its testnet until Telegraph mainnet; every read of your wallet is real Solana mainnet." },
  { q: "Is this investment advice?", a: "No. Steady shows you facts about your own positions and a fix you can choose to sign. Code decides every finding and every fix, and the words come from those same rules. No language model writes your advice." },
];

const DOES: { tag: string; t: string; d: string; go: string; href: string; ext?: boolean }[] = [
  { tag: "Loans · Kamino and marginfi", t: "Rescue a loan before liquidation", d: "Steady prepares the repay from the loan's own collateral. Or sign it once, and Guard sends it when your health reaches your line.", go: "Check a wallet", href: "/app" },
  { tag: "Depeg guard", t: "Swap out when a coin loses its peg", d: "A swap you sign once. It goes out only when three different Telegraph price miners agree the coin fell to your line.", go: "Check a wallet", href: "/app" },
  { tag: "Staking", t: "Put idle SOL to work", d: "Compares six staking pools by what they really paid, and can stake directly with P2P.org's validator.", go: "Check a wallet", href: "/app" },
  { tag: "Validators", t: "Check the validator holding your SOL", d: "Offline, earning less than the network, or taking more than the fee it shows, and what it cost you.", go: "Check a validator", href: "/validator" },
  { tag: "Your dollars", t: "Keep your dollars somewhere safe", d: "Finds every USDC, USDT and PYUSD you hold. If one slips off its dollar, Steady prepares the swap to a safer one.", go: "Check my dollars", href: "/stablecoins" },
  { tag: "Before you sign", t: "Block the bad signature", d: "Tests any transaction on live Solana and blocks wallet takeovers, hidden approvals and lookalike addresses.", go: "Check a transaction", href: "/check" },
];

const API = "https://steady-api-production-df2c081e.up.railway.app";
const PLUGS: { t: string; d: string; cmd: string; go: string; href: string }[] = [
  { t: "Your app, before it signs", d: "Send any Solana transaction before your app or agent signs it. Steady tests it on live Solana, checks who gets paid, and answers ok, caution or block. Mainnet and devnet. MONEY OWED checks every payment its agent makes this way.", cmd: "POST /presign\nx-steady-key: <your key>\n{ wallet, transaction, cluster }", go: "A payment it checked", href: "https://moneyowed.vercel.app/check/1hWyMFVW" },
  { t: "Telegraph, both ways", d: "Steady buys price, reserve and sanctions answers from Telegraph miners and never acts on one alone. Its own miner sells Solana pool depth to any app, read from the pool's own vaults.", cmd: "LIQUIDITY_DEPTH_VERIFY_GENERAL\nminer 7420317", go: "The live miner board", href: "/miner" },
  { t: "Truvian, a partner both ways", d: "Truvian's Telegraph node confirms every rescue Steady Guard sends, and Truvian buys Steady's pool depth for its token checks. On Nov 30 Guard fired on mainnet and Truvian confirmed it settled.", cmd: "CRYPTO_TRANSFER_VERIFY_GENERAL\nnode 8453", go: "The rescue on mainnet", href: "https://explorer.solana.com/tx/2Nkmhw9Hsn3yvEtJnKC4uPKg9UGh42XhgVdmSA3UCZ6W9PpARTYHjFx1ZoXq2CQjvfMWiTJEUeZNHtWLqbg3yhH3" },
  { t: "Telegram", d: "Steady rereads your wallet every 15 minutes and messages you only when a risk is new or gets worse, with the fix linked and ready to sign.", cmd: "/watch <wallet>", go: "Open the bot", href: "https://t.me/steadysol_bot" },
  { t: "Other agents, on Virtuals", d: "Agents hire Steady for a Solana wallet check for 0.5 USDC, held in ACP escrow until delivered. Every job is on its public books with what it earned and what it spent.", cmd: "GET /acp/books", go: "The books", href: `${API}/acp/books` },
  { t: "Any answer, checked again", d: "Every answer comes as a signed memo listing each chain read and each miner answer. Change one number and the check says it is no longer valid. Steady's calls about real positions are signed before the outcome and settled from the chain.", cmd: "POST /verify\n{ memo }", go: "Signed calls and misses", href: "/proof" },
];

export default function Home() {
  return (
    <>
      <section className="hero">
        <div className="wrap">
          <p className="kicker hero-kicker">For anyone with real money on Solana</p>
          <h1 className="display hero-h1">
            <Tilted text="Know what could hurt your" /><br className="br-wide" />
            <Tilted text="Solana wallet." start={450} />{" "}
            <span className="hero-steady"><Tilted text="Then fix it." start={700} /></span>
          </h1>
          <p className="hero-sub ink2">
            Paste any wallet. Steady reads everything it holds from Solana mainnet, buys what the chain cannot know from Telegraph miners, and hands you the exact transaction to sign in Phantom. Got a Kamino loan? Sign one rescue today and Steady Guard sends it only if the loan needs it.
          </p>
          <HeroDemo />
          <div className="hero-door">
            <Door autoFocus={false} />
          </div>
          <RunningNow />
        </div>
      </section>

      <section className="sec" id="does">
        <div className="wrap">
          <Reveal className="sec-head">
            <span className="sec-num">01</span>
            <h2 className="display sec-title">What Steady does</h2>
          </Reveal>
          <div className="does">
            {DOES.map((d, i) => (
              <Reveal key={d.t} className="does-i" delay={(i % 4) * 80}>
                <span className="kicker">{d.tag}</span>
                <h3 className="does-t">{d.t}</h3>
                <p className="ink2">{d.d}</p>
                {d.ext ? <a className="does-go" href={d.href} target="_blank" rel="noreferrer">{d.go}</a> : <Link className="does-go" href={d.href}>{d.go}</Link>}
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <section className="sec" id="guard">
        <div className="wrap">
          <Reveal className="sec-head">
            <span className="sec-num">02</span>
            <h2 className="display sec-title">Sign the rescue once. Steady sends it when your loan needs it.</h2>
          </Reveal>
          <div className="trio">
            <Reveal className="trio-i">
              <span className="kicker">You pick the line</span>
              <p className="ink2" style={{ marginTop: 10 }}>Choose the health at which a Kamino or marginfi loan gets rescued. You sign the rescue once in Phantom, and Phantom does not send it.</p>
            </Reveal>
            <Reveal className="trio-i" delay={120}>
              <span className="kicker">Steady watches</span>
              <p className="ink2" style={{ marginTop: 10 }}>Steady checks the loan every 45 seconds. When it gets close, it asks three different Telegraph price miners what the market says.</p>
            </Reveal>
            <Reveal className="trio-i" delay={240}>
              <span className="kicker">Only your rescue</span>
              <p className="ink2" style={{ marginTop: 10 }}>Steady sends only the rescue you signed, which repays your own debt. It never holds a key. Cancel any time with one signature.</p>
            </Reveal>
          </div>
          <Reveal>
            <Link href="/app" className="btn" style={{ textDecoration: "none", marginTop: 40, width: "fit-content" }}><span className="bub" /> Guard a loan</Link>
          </Reveal>
        </div>
      </section>

      <section className="sec" id="how">
        <div className="wrap">
          <Reveal className="sec-head">
            <span className="sec-num">03</span>
            <h2 className="display sec-title">How it works</h2>
          </Reveal>
          <Reveal><Flow /></Reveal>
        </div>
      </section>

      <section className="sec" id="proof">
        <div className="wrap">
          <Reveal className="sec-head">
            <span className="sec-num">04</span>
            <h2 className="display sec-title">Proof, not promises</h2>
          </Reveal>
          <div className="trio">
            <Reveal className="trio-i">
              <span className="num-xl">0.5%</span>
              <p className="ink2">Steady&apos;s loan health matched Kamino&apos;s own number within half a percent on 14 real loans, read at the same moment on Nov 26. Read a few seconds apart, as the live app does, the gap can be a little wider.</p>
            </Reveal>
            <Reveal className="trio-i" delay={120}>
              <span className="num-xl"><span className="strike">330%</span></span>
              <p className="ink2">What one paid miner said marginfi pays on USDC. A single source would have acted on it. Steady rejected it.</p>
            </Reveal>
            <Reveal className="trio-i" delay={240}>
              <span className="num-xl"><span className="strike">$3.5M</span></span>
              <p className="ink2">What one miner said an Orca SOL/USDC pool holds. Read again on Nov 27, the chain says about $18M.</p>
            </Reveal>
          </div>
          <Reveal className="ledger-wrap">
            <div>
              <span className="kicker">The forward ledger</span>
              <h3 className="display" style={{ fontSize: "clamp(28px, 3.4vw, 44px)", margin: "12px 0 14px" }}>Calls signed before the outcome. Misses published.</h3>
              <p className="ink2" style={{ maxWidth: 420 }}>Will this loan still be safe tomorrow? Will this rate hold for three days? Steady signs its answer first, then settles it from mainnet. A frontier model answers the same questions blind.</p>
            </div>
            <LedgerPreview />
          </Reveal>
        </div>
      </section>

      <section className="sec" id="sign">
        <div className="wrap">
          <Reveal className="sec-head">
            <span className="sec-num">05</span>
            <h2 className="display sec-title">Before you sign anything</h2>
          </Reveal>
          <Reveal className="split">
            <p className="ink2 big">
              Check a send before you make it, or a transaction a site wants you to sign. Steady runs it on mainnet first and tells you what leaves your wallet, who gains control of your tokens or the wallet itself, and whether the recipient imitates an address you have paid before.
            </p>
            <div className="verdicts">
              <div><span className="display v ok">OK</span><span className="mute">No takeover, drain or hidden approval found</span></div>
              <div><span className="display v warn">Caution</span><span className="mute">Read the reasons first</span></div>
              <div><span className="display v risk">Block</span><span className="mute">Do not sign this</span></div>
              <Link href="/check" className="btn" style={{ textDecoration: "none", marginTop: 18, width: "fit-content" }}><span className="bub" /> Check a transaction</Link>
            </div>
          </Reveal>
        </div>
      </section>

      <section className="sec" id="miner">
        <div className="wrap">
          <Reveal className="sec-head">
            <span className="sec-num">06</span>
            <h2 className="display sec-title">The miner</h2>
          </Reveal>
          <Reveal className="split">
            <div>
              <p className="ink2 big">Steady also sells one answer to every app on Telegraph: how much money sits in a Solana pool right now, read from the pool&apos;s own vaults on Orca, Raydium, Meteora, Byreal, BisonFi, Scorch and Manifest. No third party index in between.</p>
              <p className="mute" style={{ marginTop: 18, fontSize: 15 }}>Registrations 6203 (miner id 7420317) and 6259 (miner id 9620316, made from my Anjoman account for the Miners track), both pointing at the same miner, serving pool liquidity checks.</p>
              <Link href="/miner" className="btn btn-ghost" style={{ textDecoration: "none", marginTop: 26 }}><span className="bub" /> See the live board</Link>
            </div>
            <MinerLive />
          </Reveal>
        </div>
      </section>

      <section className="sec" id="plugs">
        <div className="wrap">
          <Reveal className="sec-head plug-head">
            <span className="sec-num">07</span>
            <h2 className="display sec-title">Where it plugs in</h2>
            <p className="ink2 plug-sub">One engine, reached from your wallet, your chat, your app and other agents. Every card has something you can run and something you can check.</p>
          </Reveal>
          <div className="does">
            {PLUGS.map((d, i) => (
              <Reveal key={d.t} className="does-i" delay={(i % 3) * 80}>
                <h3 className="does-t">{d.t}</h3>
                <p className="ink2">{d.d}</p>
                <pre className="mono plug-cmd">{d.cmd}</pre>
                {d.href.startsWith("/") ? <Link className="does-go" href={d.href}>{d.go}</Link> : <a className="does-go" href={d.href} target="_blank" rel="noreferrer">{d.go}</a>}
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <section className="sec" id="faq">
        <div className="wrap">
          <Reveal className="sec-head">
            <span className="sec-num">08</span>
            <h2 className="display sec-title">Questions</h2>
          </Reveal>
          <Reveal>
            {FAQ.map((f, k) => (
              <details key={f.q} className="row" open={k === 0}>
                <summary><span style={{ fontSize: 20, fontWeight: 500 }}>{f.q}</span><span className="chev" /></summary>
                <div className="body">{f.a}</div>
              </details>
            ))}
          </Reveal>
        </div>
      </section>

      <section className="sec closing">
        <div className="wrap">
          <Reveal>
            <h2 className="display" style={{ fontSize: "clamp(44px, 8vw, 120px)", marginBottom: 40 }}>Check a wallet now.</h2>
            <Door cta="Check it" />
          </Reveal>
        </div>
      </section>
    </>
  );
}
