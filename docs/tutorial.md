# Buy your first Telegraph answer, and know who gave it to you

About 10 minutes and 1 cent of test money. Telegraph is a network where miners sell answers to questions. You pay per answer, with no account and no API key: the payment is the sign in.

You will ask a real question, see which miner answered, and check the answer against a source you trust. That last step matters most. On Dec 2 2026 we asked three miners what JupSOL pays. One said 5.11%. Two said 511%.

## 1. Try it free first

Steady's own miner can be called directly. It tells you how much money sits in a Solana pool, read from the pool's own vaults.

```bash
curl "https://steady-miner-production.up.railway.app/liquidity?pool=Orca%20SOL/USDC&chain=solana"
```

## 2. Get set up

You need Node 22 or newer, and a **new test wallet** with a little Base Sepolia test USDC from [Circle's faucet](https://faucet.circle.com). Never use a wallet that holds real money.

```bash
git clone https://github.com/jenzylove/steady && cd steady
npm install            # on Windows add --force
cp .env.example .env   # put the test wallet's private key in TELEGRAPH_PAYER_KEY
```

## 3. Buy one answer

```bash
npx tsx scripts/ask.ts LIQUIDITY_DEPTH_VERIFY_GENERAL '{"pool":"Orca SOL/USDC","chain":"solana"}' 6203
```

What we got on Dec 3 2026:

```
miner:   6203 Steady Solana Pool Liquidity
cost:    $0.01 in test USDC
answer:  {
  "liquidity_usd": 17887692.57566
}
look up: https://devnode.telegraphprotocol.com/engine/v1/signal/0xbbb0…a41d
```

`6203` picks the miner. Leave it out and Telegraph chooses one for you:

```bash
npx tsx scripts/ask.ts CRYPTO_PRICE_USD '{"symbol":"SOL"}'
```

## 4. Check who really answered

Open the `look up` link. It names the miner behind the answer.

**If you ask several miners and count votes, compare the miner ids first.** A routed question can land on the same miner you already picked, and then two votes are really one. Steady made this mistake; see [lessons](lessons.md). The fix is in [src/telegraph/client.ts](../src/telegraph/client.ts): one vote per miner, and for anything that moves money, three miners on three different servers.

## 5. Check the answer itself

Never act on one answer. Steady does three things you can copy:

1. **Refuse the impossible.** A yield of 511% a year is not a yield.
2. **Compare with a source you can read yourself**, such as the chain.
3. **Do nothing when nobody is confirmed.** No confirmed rate means no button.

## If something goes wrong

| You see | What it means |
|---|---|
| `Set TELEGRAPH_PAYER_KEY` | `.env` has no test wallet key yet |
| `no answer`, and it mentions payment or funds | The test wallet has no Base Sepolia USDC |
| `no answer` from one miner | It is offline or does not know this question. Try without the miner id |
| `npm install` fails on Windows | Run `npm install --force`; one optional package is Linux only |

## Costs and limits

Answers cost $0.01 to $0.02 in test USDC. This is Telegraph's test network, so nothing here is a real payment. The client refuses to pay more than $0.05 for one answer.

## Next step

Run step 3 with a Solana pool **you** know, compare it with any site you trust, and [tell us what you got](https://github.com/jenzylove/steady/issues/new?template=reproduction.md). A wrong answer is just as useful as a right one.

More: [Telegraph docs](https://docs.telegraphprotocol.com/) · [Telegraph bounties](https://github.com/telegraphprotocol/bounties)
