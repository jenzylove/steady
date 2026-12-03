# Use case #46, Institutional Staking Allocation Intelligence (P2P.org)

**Try it:** open [steady.jdollar.site/app](https://steady.jdollar.site/app) with any Solana wallet that holds more than 1.03 SOL. No sign in. Look for "SOL is idle" and "Or stake it directly with P2P.org's validator", then press **Prepare fix** on either. Steady tests the exact transaction on live Solana, then you can sign it.

| What the brief asks for | What Steady does today | Where |
|---|---|---|
| Assess staking opportunities and allocation risks | Compares six staking pools and P2P.org's main validator for the SOL in your wallet, at your size | [src/engine/staking.ts](../src/engine/staking.ts) |
| Expected rewards | What each pool really paid last epoch, from its own exchange rate; what P2P.org's validator paid its stakers, after its fee and before tips | `decodeStakePool`, `readValidator` |
| Withdrawal conditions and liquidity | The measured cost of getting in and out of each token; about 2 days to unstake from the validator | `roundTripPct` |
| Operator concentration | Pools that use fewer than five validators are never recommended; the most spread out option is shown beside the best paying one | `STAKING.minValidators` |
| Compare specialist assessments through Telegraph | `CRYPTO_YIELD_RATE_GENERAL` answers from different miners, each checked against what the pool paid on chain. If none is confirmed, there is no button for that pool. On Dec 2 2026 two miners answered 511% for JupSOL, which paid about 5% | `telegraphRate` |
| Ongoing portfolio oversight | If you already hold a staking token, Steady says move or stay put. The bot rereads watched wallets every 15 minutes | `stakingOpportunities` |
| Show that it improves decisions | Six signed, anchored predictions a day about what each pool will pay over the next 72 hours, settled from the pool account. The first six settle on Dec 6 2026 | [/proof](https://steady.jdollar.site/proof), "Staking pays" |

## How P2P.org is involved

P2P.org runs Solana validators. Steady reads their main one, `FKsC411dik9ktS6xPADxs4Fk2SCENvAiuccQHLAPndvk`, straight from Solana. [P2P.org publishes that address](https://p2p.org/networks/solana), and the validator names itself P2P.org on chain. The prepared transaction creates a stake account the owner controls and delegates it to that validator.

**Reading its fee:** since the validator fee left Solana's reward records, Steady works with the rewards an epoch earned. On Dec 2 2026, fee paid divided by rewards earned matched the shown fee on 630 of 632 validators.

## What this is not

- P2P.org is not a partner and has not reviewed this. Steady does not use P2P.org's API, which needs a token they issue by email.
- Solana only. The brief asks for several networks.
- Telegraph's miners confirm the staking token rates. They do not confirm P2P.org's validator: that number is Steady's own chain read.

## Status

Live on Solana mainnet. Anyone can prepare either stake with their own wallet and sign it in Phantom. Before the sign button appears, Steady test runs that exact transaction on live Solana. As of Dec 3 2026 that test passes for both; the first owner signed stake will be linked here.
