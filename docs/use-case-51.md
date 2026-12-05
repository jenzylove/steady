# Use case #51, Stablecoin Treasury Intelligence

**Try it, no wallet:** [steady.jdollar.site/stablecoins](https://steady.jdollar.site/stablecoins). Or open any wallet that holds USDC, USDT or PYUSD at [steady.jdollar.site/app](https://steady.jdollar.site/app).


## What Steady does

| The brief | Steady today | Where |
|---|---|---|
| Reserves | Buys each issuer's published reserves from Telegraph miners and compares them with the coin's supply | `stablecoinHealth`, `classifyReserve` |
| Liquidity and redemption | The cost to swap out of the coin at your size, and at $10,000 and $1,000,000 for everyone | `exitCostPct` |
| Changing conditions | The price against $1, read live | `stablecoinHealth` |
| Protocol exposure | Where your coins sit: your wallet, or lent out in a protocol such as Kamino | `stablecoinFindings` |
| Act on it | The depeg guard: a swap you sign once, sent when three different price miners agree the coin fell to your line | [src/guard/depeg.ts](../src/guard/depeg.ts) |

Code: [src/engine/stablecoins.ts](../src/engine/stablecoins.ts) · tests: [src/engine/stablecoins.test.ts](../src/engine/stablecoins.test.ts)


## How Telegraph is used, and what we found

Steady asks up to four reserve miners (`ASSET_RESERVE_ATTESTATION_GENERAL`) for each coin and sorts every answer:

- **Counted** when it names the issuer's own report.

- **Set aside** when it is just the coin's supply restated as "reserves".

- **Rejected** when it is empty, far from the supply, or does not say where it came from.

On Dec 5 2026: USDT's reserves came back from Tether's transparency report at $178.1 billion, from two miners, against a supply of $171.8 billion. USDC's came from Circle at $67.5 billion, in line with a supply that fell from $71.1 billion to $68.7 billion over the month. For PYUSD, no miner returned a reserve figure. Several answers were blank, and one was given a million times too big, in raw token units.


## Limits

- Solana holders only. The brief is written for Ethereum and its scaling networks.

- Reserves are what each issuer publishes and a miner picked up: attested, not audited by Steady.

- An issuer reports on its own schedule, so reserves are called short only when they sit 3% or more below the lowest supply of the past month.

- Reserve answers are bought once and reused for 6 hours.
