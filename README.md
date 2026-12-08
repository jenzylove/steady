<p align="center"><img src="docs/media/brand/mark.svg" width="72" alt="Steady"></p>

<h1 align="center">Steady</h1>

<p align="center"><b>Know what could hurt your Solana wallet. Then fix it.</b><br>
Steady reads everything a Solana wallet holds from mainnet, buys what the chain cannot tell it from Telegraph miners and checks every answer, then prepares the fix for you to sign in Phantom. It can also act on its own with a transaction you signed in advance: a loan rescue, or a swap out of a stablecoin that lost its peg.</p>

<p align="center">
<a href="https://steady.jdollar.site">Live app</a> ·
<a href="https://steady.jdollar.site/proof">Proof</a> ·
<a href="https://t.me/steadysol_bot">Telegram watcher</a> ·
<a href="https://steady.jdollar.site/miner">Telegraph miner</a> ·
<a href="docs/evaluator.md">Evaluation material</a>
</p>

<p align="center">
<img alt="Telegraph Season II" src="https://img.shields.io/badge/Telegraph-Season%20II-c6f432">
<img alt="Solana mainnet reads" src="https://img.shields.io/badge/Solana-mainnet%20reads-14F195">
<img alt="tests" src="https://img.shields.io/badge/tests-210%20passing-informational">
<img alt="license" src="https://img.shields.io/badge/license-MIT-lightgrey">
</p>

<p align="center"><img src="docs/media/hero.png" alt="Steady reading a real wallet with a Kamino loan near liquidation" width="100%"></p>

## What Steady covers

| What it does | Telegraph Season II | Try it | Proof |
|---|---|---|---|
| Rescues a loan before liquidation, on Kamino and marginfi | Mission 14 | [Check a wallet](https://steady.jdollar.site/app?wallet=44tDHrCk3yr91ruoGk9VZMHJoKDjviuHAXZrwYBfsCaS) | [Real rescue on mainnet, Nov 30](#the-first-real-rescue-nov-30-2026) |
| Swaps out of a stablecoin only when three different price miners agree it lost its peg | Mission 02 | [Check a wallet](https://steady.jdollar.site/app) | [Swap on Solscan](https://solscan.io/tx/sthJNcUCHR148YyCss8uUjzbjTxCEmaN6AMN1MjwmADy4MnyjS9VufF5JZ77ECsqQ9Tmj5PhjqNHkZNNhhgnT76) |
| Watches your wallet on its own, on a daily spend limit, and tells you on Telegram | Mission 09 | [@steadysol_bot](https://t.me/steadysol_bot) | [Counters](https://steady-api-production-df2c081e.up.railway.app/stats) |
| Makes signed calls before the outcome and settles them from the chain | Mission 13 | [Proof](https://steady.jdollar.site/proof) | [Raw ledger](https://steady-api-production-df2c081e.up.railway.app/ledger) |
| Sells a wallet check to other agents on Virtuals ACP | Use case 07 | [Books](https://steady-api-production-df2c081e.up.railway.app/acp/books) | [Payout on Base](https://basescan.org/tx/0x5997a3e638271618fcb4a3dde0d1806e507f3e56c276eb0e41383b5f8f58a073) |
| Pays for routed Telegraph answers in USDC on Monad testnet | Use case 14 (Monad) | [Code](src/telegraph/client.ts) | [Monad tx](https://testnet.monadscan.com/tx/0x824ee4244ac2af91ca78b9fb6adba198945fbf7ce9c3e909ca8b91f6436f9d37) |
| Puts idle SOL to work, including a direct stake with P2P.org's validator | Use case 46 | [Check a wallet](https://steady.jdollar.site/app) | [Line by line](docs/use-case-46.md) |
| Finds every stablecoin you hold, tells you if any is at risk, and prepares the swap to a safer one | Use case 51 | [Check my dollars](https://steady.jdollar.site/stablecoins) | [Line by line](docs/use-case-51.md) |
| Checks the validator holding your SOL | Use case 47 | [Check a validator](https://steady.jdollar.site/validator) | [Line by line](docs/use-case-47.md) |
| Answers pool depth for every app on Telegraph: Solana, plus Ethereum, Base, Arbitrum, Optimism, Avalanche, BNB Chain and Polygon | Miners track | [Miner](https://steady.jdollar.site/miner) | [Call it](#for-builders) |

Both paid Virtuals jobs so far were bought by our own test agent. The P2P.org and marginfi paths are live and tested on mainnet; no real stake or marginfi Guard has been signed yet.

## The first real rescue, Nov 30 2026

A live test on a real Kamino loan on mainnet, armed with a line of 1.22. The owner pushed the loan to the line with a 0.5 USDC borrow (health 1.238 to 1.188), the way a falling price would. Steady sent the rescue the owner had signed earlier: it sold part of the SOL collateral and repaid 2.9547 USDC in one transaction. Steady never held a key.

| | Before | After |
|---|---|---|
| Health | 1.188 | **1.288** |
| Debt | $13.00 | **$10.04** |

- Transaction: [2Nkmhw9H…3yhH3 on Solscan](https://solscan.io/tx/2Nkmhw9Hsn3yvEtJnKC4uPKg9UGh42XhgVdmSA3UCZ6W9PpARTYHjFx1ZoXq2CQjvfMWiTJEUeZNHtWLqbg3yhH3), slot 475692597
- The Telegram bot sent the alert in the same minute.
- A second, independent Telegraph miner, [Truvian](https://truvian.xyz) (node 8453, `CRYPTO_TRANSFER_VERIFY_GENERAL`), confirmed it settled, for $0.01 (signal `0x5760893f…2d22b3d`).

On Oct 10 2025 about $19B of leveraged positions were wiped out in hours, $1.7B of it long SOL. Most of those people could see their health number. Nobody told them what to do about it, and nobody watched it for them.

## Judges: start here

| Path | What you see | Sign in | Time |
|---|---|---|---|
| [Arm a guard](https://steady.jdollar.site/app) | Connect Phantom on a wallet with a Kamino or marginfi loan, pick a line, sign the rescue once. Steady checks every 45 seconds and sends it at the line | Phantom | 3 min |
| [Open the sample wallet](https://steady.jdollar.site/app?wallet=44tDHrCk3yr91ruoGk9VZMHJoKDjviuHAXZrwYBfsCaS) | A real Kamino JLP loan about 12% from liquidation, the Telegraph answers bought for it, and **Prepare fix**: a repay with collateral built and simulated on mainnet | none | 1 min |
| [Paste your own wallet](https://steady.jdollar.site/app) | The same read on any Solana address | none | 1 min |
| [Put idle SOL to work](https://steady.jdollar.site/app) | On a wallet with more than 0.22 SOL: every staking pool that passed the checks, what each really paid on chain, the miner answers it threw out. Pick the pool and the amount; Steady deposits straight into the pool, tested on live mainnet, ready to sign. Staking tokens you hold get a swap back to SOL | none to see it, Phantom to stake | 1 min |
| [Check your dollars](https://steady.jdollar.site/stablecoins) | Every USDC, USDT and PYUSD in a wallet, held or lent out, whether each is holding its dollar and its reserves cover its supply, and a depeg guard ([use case #51](docs/use-case-51.md)) | none | 1 min |
| [Check a validator](https://steady.jdollar.site/validator) | Paste any Solana validator: offline, earning less than the network, or taking more than the fee it shows, from chain reads ([use case #47](docs/use-case-47.md)) | none | 1 min |
| [Check a transaction](https://steady.jdollar.site/check) | Steady simulates a transaction before you sign and blocks takeovers, hidden approvals and lookalike addresses | none | 1 min |
| [Proof](https://steady.jdollar.site/proof) | The forward prediction ledger against a blind frontier model, signed calls that settle from chain reads | none | 2 min |
| [Miner](https://steady.jdollar.site/miner) | Steady's own Telegraph miner answering pool depth from the vaults (Orca, Raydium, Meteora, Byreal, BisonFi, Scorch, Manifest) | none | 1 min |
| [@steadysol_bot](https://t.me/steadysol_bot) | Watches a wallet every 15 minutes and sends the fix when something crosses a line | Telegram | 2 min |

## What it does

0. **Guards the loan, on Kamino and marginfi.** For Kamino, Steady builds a repay with collateral (flash borrow, sell part of the collateral, repay) sized to still cover the debt after the collateral falls to your line. You sign it once with a durable nonce, so it stays valid until it is used or you cancel. Steady checks the loan every 45 seconds and sends exactly those signed bytes at the line. Cancel closes the nonce account, which kills the signed rescue for good. Code: [src/guard/](src/guard/).
   **marginfi, added Dec 3 2026:** one transaction opens marginfi's flash loan, takes out part of the collateral, swaps it, repays the debt and closes the flash loan, where marginfi checks the account itself. Run without sending on 20 real marginfi loans (SOL collateral, USDC debt, owners with SOL for fees) on Dec 3 2026, all 20 passed. A marginfi Guard has not fired with real money yet; the Nov 30 rescue was on Kamino. Guard acts only on the health marginfi computes fresh, never on its stored prices.
1. **Reads the whole wallet from mainnet.** Tokens, staked SOL and LSTs, loans on Kamino, marginfi and Save, LP on Orca, Raydium and Meteora, perps on Drift and Jupiter. Every loan shows Steady's own health next to the number the protocol reports, so you can see they agree.
2. **Buys what the chain cannot know.** News about each protocol the wallet uses, sanctions screening for recipients, and supply rates, paid per answer through Telegraph with x402. Code judges every answer, and the ones that do not hold up are shown struck out with the reason.
3. **Builds the fix.** For the sample loan, Steady uses Kamino's SDK to flash borrow, repay the USDT, withdraw JLP and swap it back in one transaction, so no spare tokens are needed. It runs on mainnet first without sending, then Phantom asks you to approve.
4. **Checks before you sign.** Paste or build a transaction and Steady simulates it against your real accounts. It blocks any change of owner or authority over your wallet, token or stake accounts, flags large outflows to addresses that are not in your history, and screens recipients.
5. **Signs every recommendation.** Each result is an EIP-191 signed memo over the exact numbers, sources and Telegraph receipts. `POST /verify` recomputes it. A fix memo is only signed when the fix came from Steady's own signed advice for that wallet.
6. **Puts idle SOL to work.** Steady reads six Solana staking pools from their own accounts and works out what each really paid in its last epoch. It plans with the lower of that and the published rate, measures the cost of getting in and out at your size, and only recommends pools that use at least five validators. A Telegraph rate miner has to confirm the rate of the pool Steady suggests. You pick the pool and the amount, and Steady deposits your SOL straight into that pool, so the staking token comes to your own wallet and Steady never holds it. Staking tokens you already hold get a swap back to SOL at any time. If your staking token is already good enough, Steady says stay put. Above 1 SOL it also offers a direct stake with **P2P.org's own Solana validator**, with what it paid last epoch after its fee, read from the chain ([use case #46, line by line](docs/use-case-46.md)). Solana only; natively staked SOL is shown but not compared, because validator tips are not in the numbers Steady can read.
7. **Checks your validator.** For staked SOL, Steady reads the validator from the chain: offline, missing rewards against the network, or taking more than the fee it shows, and how much SOL that cost. It prepares the unstake for you to sign ([use case #47](docs/use-case-47.md)).
8. **Checks where your dollars sit.** Every USDC, USDT and PYUSD in the wallet, held or lent out. If one slips off its dollar, or its reserves fall below its supply, Steady prepares the swap to a coin that is holding, and a depeg guard can send it for you ([use case #51](docs/use-case-51.md)).
9. **Checks transactions for other apps.** Any app or agent can send a Solana transaction to `POST /presign` with a partner key before it signs, on mainnet or devnet, and get back ok, caution or block with reasons and a signed memo. [MONEY OWED](https://moneyowed.vercel.app/check/1hWyMFVW) runs it before every Solana payment its agent makes.
10. **Keeps watching.** The Telegram bot sweeps watched wallets every 15 minutes and sends the alert with the fix ready.

## Telegraph integration

Every wrong answer we paid for is the reason Steady checks them. How votes are counted, and the mistake we fixed on Dec 3 2026: [docs/lessons.md](docs/lessons.md).

| What | Where |
|---|---|
| `CRYPTO_PRICE_USD` from three different miners on three different servers near the line; the rescue fires early only if all three agree within 1% and the market price already puts the loan at the line | [src/guard/early.ts](src/guard/early.ts) |
| `CRYPTO_TRANSFER_VERIFY_GENERAL` on node 8453 confirms each fired rescue settled | [src/guard/routes.ts](src/guard/routes.ts) |
| Partner: [Truvian](https://truvian.xyz) confirms every fired rescue with its miner (node 8453), and Truvian uses Steady's miner (node 7420317) for Solana pool liquidity in its token checks | [src/guard/routes.ts](src/guard/routes.ts), [src/miner/](src/miner/) |
| Paid asks over x402 (test USDC on Base Sepolia or Monad testnet, $0.05 cap per answer, daily cap that resets at 00:00 UTC) | [src/telegraph/client.ts](src/telegraph/client.ts) |
| `NEWS_SEARCH_GENERAL` per protocol held, judged by code | [src/engine/advice/advise.ts](src/engine/advice/advise.ts) |
| `CRYPTO_YIELD_RATE_GENERAL` checked against the public rate | [src/engine/advice/advise.ts](src/engine/advice/advise.ts) |
| `CRYPTO_YIELD_RATE_GENERAL` for staking pools, each answer checked against what the pool paid on chain; on Dec 2 2026 the miners ranked 2 and 3 answered 511% for JupSOL, which paid about 5% | [src/engine/staking.ts](src/engine/staking.ts) |
| Partner: sanctions screening by [Cachet](https://github.com/AjKadri/cachet-sanctions), a Telegraph Miner (registration 6209, `SANCTIONS_SCREENING_MATCH_GENERAL`). Every match cites its official list entry: OFAC SDN, US CSL incl. the BIS Entity List, UK, EU and UN, refreshed daily. Steady asks Cachet by registration for every wallet a checked transaction pays; a match blocks it. Cachet lists Steady and MONEY OWED as [apps using Cachet](https://github.com/AjKadri/cachet-sanctions#apps-using-cachet), with the paid signals | [src/presign/check.ts](src/presign/check.ts) |
| Partner: [MONEY OWED](https://github.com/Jennycruzy/moneyowed) checks every Solana payment its agent makes to a Telegraph miner with Steady's `/presign` before it is sent, on devnet, and its proof stamps on mainnet ([first mainnet stamp checked](https://explorer.solana.com/tx/4gaYrjAE13UznjJZbXfArg9bJXKtpkJ7mXMsnQXqv2p9A5wAiaopHNRZuMUMaGbivp36aqKRZou6hfUecPv6iw3V)); the verdict shows under each payment on its check pages ([example](https://moneyowed.vercel.app/check/1hWyMFVW)), and every verdict and signed memo is public in its [purchases](https://moneyowed.vercel.app/purchases.json) | [src/api/limits.ts](src/api/limits.ts), [src/presign/check.ts](src/presign/check.ts) |
| Receipt hash, signal hash and cost kept in every memo | [src/memo/memo.ts](src/memo/memo.ts) |
| Miner for `LIQUIDITY_DEPTH_VERIFY_GENERAL`, registration 6203 (miner id 7420317), active. A second registration, 6259 (miner id 9620316), points at the same miner; I made it from my Anjoman account (wallet `0xfe7a…a0aa`) so it shows in the Miners track | [src/miner/](src/miner/), [miner/steady-liquidity.yaml](miner/steady-liquidity.yaml) |
| 21 signed evaluation rows for three Solana intents, all eligible on the node | [docs/evaluator.md](docs/evaluator.md), [scripts/evalpool-make.ts](scripts/evalpool-make.ts) |

**Mission:** 14, Web3 Native and DeFi.

**Network:** Solana mainnet for every read and simulation. Telegraph payments in test USDC, on Base Sepolia and, for routed questions, on Monad testnet; miner and evaluation material on the Telegraph testnet node (Ethereum Sepolia registry). Steady never holds keys for your wallet. The only transactions it ever sends are the Guard rescue and the depeg swap you signed yourself, and you can cancel them with one signature.

**A correction to the demo video:** at 3:04 the video says Telegraph answers can settle in USDC on mainnet. Today they are paid in test USDC, on Base Sepolia and Monad testnet; real USDC comes when Telegraph mainnet launches. The video also says three price miners decide when a guard fires: that is true for the depeg swap. A loan rescue fires on the loan's own health at your line, and the three price miners can only fire it sooner.

## Public updates

Steady is a Telegraph Hackathon Season II entry, competing for prizes.

- **Nov 27:** [what Steady is and why](https://x.com/Dollar782/status/2126218277479125377)
- **Nov 29:** [progress in numbers](https://x.com/Dollar782/status/2127169859741982850)
- **Nov 30:** [the first real rescue, and what broke on the way](https://github.com/telegraphprotocol/bounties/issues/202#issuecomment-7273098533)
- **Dec 2:** [submission and demo](https://x.com/Dollar782/status/2128054983610253511)
- **Dec 7:** [update film: idle SOL, validators and your dollars](https://x.com/Dollar782/status/2129852689878011981)
- **Dec 7:** another team adopts Steady: [MONEY OWED checks every payment with it](https://moneyowed.vercel.app/check/1hWyMFVW)
- **Dec 8:** [Steady now works with Cachet and MONEY OWED](https://x.com/Dollar782/status/2130204197903622228)
- **From outside testers, Dec 2:** a tester's blocked send showed a raw Solana code; the fix is [8aa890f](https://github.com/jenzylove/steady/commit/8aa890f). Another tester asked the miner for a Raydium pool and compared the answer with two public sites (Telegraph Discord, showcase).

## Measured, not guessed

| Claim | How it is checked |
|---|---|
| Loan health matches the protocol | Kamino and marginfi readers compared with each protocol's own numbers, recorded fixtures in [src/engine/__fixtures__](src/engine/__fixtures__) |
| A single miner answer is not safe to act on | A paid miner answered $3,500,000 for Orca SOL/USDC (`Czfq3x…u44zE`) on Nov 25 2026. Read on Nov 27 2026, the vaults hold about $18M. Steady's own miner reads the vaults. |
| Calls are made before the outcome | Signed predictions since Nov 26 2026, a new batch each day, settled from chain reads, each next to a frontier model asked twice: blind, and with the same numbers. On yes or no calls the model is ahead of Steady, and the page says so ([/proof](https://steady.jdollar.site/proof), `GET /ledger`) |
| Fixes would land | Every prepared transaction is test run on live mainnet before you can sign it |
| Takeovers are caught | Unit tests on real instruction bytes ([src/presign/check.test.ts](src/presign/check.test.ts)) and a live probe ([scripts/probe-audit.ts](scripts/probe-audit.ts)) |

## Run it

Requires Node 22+, a Helius key, and an EVM key holding a little Base Sepolia test USDC for Telegraph answers.

```bash
git clone https://github.com/jenzylove/steady && cd steady
npm install          # on Windows add --force (one optional dependency is Linux only)
cp .env.example .env # fill HELIUS_API_KEY, TELEGRAPH_PAYER_KEY, MEMO_SIGNER_KEY
npm test             # 210 tests, live tests skipped
npm run api          # http://localhost:8788
```

Try it:

```bash
# Read a wallet, buy the Telegraph checks, get a signed memo (about 30 s, about $0.02 in test USDC)
curl -s -X POST localhost:8788/advise -H 'content-type: application/json' \
  -d '{"wallet":"44tDHrCk3yr91ruoGk9VZMHJoKDjviuHAXZrwYBfsCaS"}'

# Expected: findings[0] is "kamino loan liquidates if JLP falls to …" with a fix of action "repay"

# Check the live API rejects a wallet takeover and a forged fix memo
npx tsx scripts/probe-audit.ts http://localhost:8788
```

Error cases: a non Solana address returns 400; more than the free daily runs returns 429; the miner returns 404 `unknown_pool` for a pool name it does not know and 400 `unsupported_pool` for an address that is not an Orca, Raydium, Meteora, Byreal, BisonFi, Scorch or Manifest pool (Scorch and Manifest answers carry a note: Scorch vaults are shared across its pools, and a Manifest vault holds the whole order book); a chain the miner does not read returns 400 `unsupported_chain`. On Ethereum, Base, Arbitrum, Optimism, Avalanche, BNB Chain and Polygon the miner finds the pool by address, or by name through DexScreener or GeckoTerminal search, then reads the tokens the pool itself holds at one block (token0 and token1, or Curve coins) and prices them with DefiLlama; the search sites only find the pool, the number comes from the chain, and their own figure is returned beside it for comparison only.

The web app is in [web/](web/) (`cd web && npm install && npm run dev`, set `NEXT_PUBLIC_API_URL`). The miner runs with `npm run miner`, the bot with `npm run bot`.

## For builders

- **Start here:** [buy your first Telegraph answer and check who gave it](docs/tutorial.md). 10 minutes, 1 cent of test money. Then [tell us what you got](https://github.com/jenzylove/steady/issues/new?template=reproduction.md).
- **What we got wrong, and the fixes:** [lessons from building on Telegraph](docs/lessons.md), including a vote count that let one miner answer twice.

- **Use the miner from your app:** ask Telegraph for `LIQUIDITY_DEPTH_VERIFY_GENERAL` with `{"pool": "Orca SOL/USDC", "chain": "solana"}`, or call it directly: `curl "https://steady-miner-production.up.railway.app/liquidity?pool=Orca%20SOL/USDC&chain=solana"`.
- **Check a transaction before your users sign it:** `POST /presign` with header `x-steady-key` and `{wallet, transaction, cluster}` (transaction in base64, cluster `mainnet` or `devnet`) returns `ok`, `caution` or `block` with reasons and a signed memo. Ask [@jenzylove](https://github.com/jenzylove) for a free partner key.
- **Add evaluation material for Solana intents:** [docs/evaluator.md](docs/evaluator.md) shows how the rows are made from chain reads and signed for the pool.

## Commercial summary

**Who is it for?** Anyone holding real money on Solana in more than a plain wallet: borrowers on Kamino, marginfi and Save, LPs, perp traders. A borrower near liquidation faces this every volatile day.

**What does it improve?** Today a borrower sees a health number on each protocol's own dashboard and has to work out the fix alone. Steady reads every protocol at once, explains the risk in plain words, and prepares the transaction that fixes it, simulated before you see it.

**What does it cost and earn?** On Virtuals ACP a wallet check sells for $0.50. Telegraph answers for it cost about $0.02 and gas about $0.008, so each check keeps about 96% ([books](https://steady-api-production-df2c081e.up.railway.app/acp/books)). Both paid jobs so far came from my own test agent.

**What does it do today?** Everything above is live on mainnet reads. Telegraph answers cost $0.01 to $0.02 each in test USDC, with up to a few per wallet check; a small wallet takes 10 to 30 seconds, a very large one can take over a minute.

**Why would someone adopt it?** Because it saves the position, not just reports it. Before production: real USDC payments on Telegraph mainnet, deposit builders for marginfi and Save, rescues for Save loans, and a paid plan for continuous watching.

**How can someone try it?** Open the sample wallet or paste your own at [steady.jdollar.site](https://steady.jdollar.site), or start [@steadysol_bot](https://t.me/steadysol_bot). Maintained by [@jenzylove](https://github.com/jenzylove).

## Security

See [SECURITY.md](SECURITY.md). Built with AI coding assistance.

## License

MIT
