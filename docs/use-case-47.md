# Use case #47, Validator Reliability and Incident Intelligence

**Try it, no wallet:** paste any Solana validator at [steady.jdollar.site/validator](https://steady.jdollar.site/validator). Or open any wallet that has staked SOL at [steady.jdollar.site/app](https://steady.jdollar.site/app).


## What Solana looked like on Dec 3 2026

- **33 validators were offline**, with **493,851 SOL** staked on them earning nothing.

- **87 validators were online but earned under 90%** of the network median, with about 12.8 million SOL staked on them.

- **One validator showed a 0% fee but took 100%** of its rewards in each of the last four epochs. It had 9,408 SOL staked on it. This may be its own stake or a recent fee change, so Steady shows the numbers and does not accuse anyone.

- One wallet had **78,701 SOL** on a validator that last voted 3 days earlier.


## What the brief asks for, and what Steady does

| The brief | Steady today | Where |
|---|---|---|
| Missed votes and validator failures | Flags a validator Solana lists as offline, with the time since its last vote | `validatorHealth` |
| Unusual reward changes | Compares what each validator's stakers earned with the network median, for each of the last four epochs | `readNetwork` |
| Reward discrepancies | Works out the fee a validator really took and compares it with the fee it shows | `validatorHealth` |
| Quantify financial exposure | The SOL a stake missed against the network median, over the same epochs | `missedSol` |
| Something an operator or staker can act on | One finding per validator a wallet stakes with, and an unstake transaction the owner signs | `validatorFindings`, [src/fix/build.ts](../src/fix/build.ts) |

Code: [src/engine/validators.ts](../src/engine/validators.ts) · tests: [src/engine/validators.test.ts](../src/engine/validators.test.ts)


## Reading the fee Solana stopped recording

Solana's reward records no longer carry a validator's fee. Steady works it out from the reward the validator's own account received over the rewards that epoch earned. On Dec 2 2026 that matched the shown fee on 630 of 632 validators.


## Telegraph

We asked Telegraph for a Solana validator's performance (`VALIDATOR_PERFORMANCE_VERIFY_GENERAL`). The answer came from a general model that said it cannot give real time data for Solana validators. The specialist validator miners on the network answer for Ethereum. So these numbers are Steady's own chain reads, and no Telegraph answer is used for them.

That is a gap on the network: no miner answers this for Solana yet.


## Limits

- Solana only. The brief also covers Ethereum attestations.

- Rewards are compared before tips.

- Unstaking on Solana takes about 2 days. Steady prepares the unstake; staking again is a second step.

- A validator can look worse for a short while after an upgrade or restart. Steady compares four epochs, not one.
