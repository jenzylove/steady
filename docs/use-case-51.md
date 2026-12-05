# Use case #51, Stablecoin Treasury Intelligence

**Try it:** paste a wallet at [steady.jdollar.site/stablecoins](https://steady.jdollar.site/stablecoins). No sign in.


## What it does for the person holding the money

Steady finds every USDC, USDT and PYUSD a wallet holds, in the wallet or lent out on a protocol such as Kamino, and answers one question: **is any of it at risk, and what should I do?**

- **When every coin is holding its dollar,** it says so, and offers a depeg guard: a swap out of your biggest coin that you sign once, and that Steady sends only if three different price miners agree the coin fell to your line.

- **When a coin slips off its dollar, or its published reserves sit clearly below its supply,** it names the coin and the reason, and prepares the swap into a coin that is holding, ready to sign in Phantom.

- **It keeps watching.** A wallet watched on Telegram gets an alert when one of its coins turns risky, with the swap linked.


## The brief, line by line

| The brief | Steady today | Where |
|---|---|---|
| Reserves | Buys each issuer's published reserves from Telegraph miners and compares them with the coin's supply | `stablecoinHealth`, `classifyReserve` |
| Liquidity and redemption | Measures the cost of each possible move at your size before suggesting it | `exitCostPct`, `planDollars` |
| Changing conditions | The live price against $1, and Telegram alerts when a coin you hold turns risky | `planDollars`, [src/bot](../src/bot) |
| Protocol exposure | Shows how much sits in your wallet and how much is lent out, and where | `stablecoinFindings` |
| Act on it | The swap to a safer coin, and the depeg guard | [src/fix/build.ts](../src/fix/build.ts), [src/guard/depeg.ts](../src/guard/depeg.ts) |


## Rules that keep it honest

- It never moves money only because a reserve report could not be found. Missing data is shown as missing.

- It never suggests a move that costs more than the coin has already lost, and never into a coin that is itself off its dollar.

- Reserves are what each issuer publishes and a miner picked up: attested, not audited by Steady. They count as short only when they sit 3% or more below the lowest supply of the past month.

All of these are tests: [src/engine/stablecoins.test.ts](../src/engine/stablecoins.test.ts)


## What we found asking Telegraph for reserves, Dec 5 2026

USDT came back from Tether's transparency report at $178.1 billion against a supply of $171.8 billion. USDC came back from Circle at $67.5 billion, in line with a supply that fell from $71.1 billion to $68.7 billion over the month. For PYUSD, no miner returned a reserve figure. Some answers were blank, some were the supply restated as reserves, and one was a million times too big. Steady counts only answers that name the issuer's own report.


## Limits

- Solana holders only. The brief is written for Ethereum and its scaling networks.

- USDC, USDT and PYUSD only.

- A move out of coins lent on a protocol needs withdrawing first; Steady shows them but prepares no swap for them yet.

- The swap was tested on live Solana with a real PYUSD holder's wallet. No real depeg has happened since, so no real move has been signed.
