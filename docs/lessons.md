# Lessons from building on Telegraph

## One miner can look like two (found and fixed Dec 3 2026)

Steady said three independent price miners had to agree before it moved money. The public signals showed otherwise. In the Nov 30 depeg test the three answers came from two miners (Bitstamp twice, Coinbase once). In the price check before the Nov 30 rescue, one miner also answered twice. The rescue itself fired on Steady's own chain read, not on that check.

**Cause:** one question was routed to the top miner and two were pinned to the top two, so the same miner could answer twice.

**Fix:** every price that can move money now comes from three different miners on three different servers, with spares when one fails, and the cards name them ([src/telegraph/client.ts](../src/telegraph/client.ts), [test](../src/telegraph/quorum.test.ts)). Different servers do not prove different data: two miners can still read the same exchange.

## A confident answer can be 100 times off

On Dec 2 2026 the miners ranked 2 and 3 answered 511% for JupSOL, which paid about 5%. Steady compares every rate with what the pool paid on chain.

## Read the live program, not only its description

marginfi's published layout lists two accounts for closing a flash loan. The live program wants the group as well. A real mainnet transaction showed the order ([src/fix/marginfi.ts](../src/fix/marginfi.ts)).

## Phantom rewrites a transaction that has spare room

A transaction signed today and sent later must stay byte for byte the same. Steady fills the free space with a memo, so there is nothing to add.
