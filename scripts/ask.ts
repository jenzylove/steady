// Ask Telegraph one question and see who answered, what it cost and how to look the answer up.
// npx tsx scripts/ask.ts LIQUIDITY_DEPTH_VERIFY_GENERAL '{"pool":"Orca SOL/USDC","chain":"solana"}' [minerId]
import "dotenv/config";
import { ask, NODE } from "../src/telegraph/client.js";

const [intent, params = "{}", miner] = process.argv.slice(2);
if (!intent) {
  console.log("usage: npx tsx scripts/ask.ts <INTENT> '<json params>' [minerId]");
} else if (!process.env.TELEGRAPH_PAYER_KEY) {
  console.log("Set TELEGRAPH_PAYER_KEY in .env to a test wallet that holds Base Sepolia test USDC.");
} else {
  const a = await ask(intent, JSON.parse(params), miner);
  console.log("miner:  ", a.minerId ?? "none", a.minerName ?? "");
  console.log("cost:   ", a.costUsd !== undefined ? `$${a.costUsd} in test USDC` : "nothing charged");
  console.log("answer: ", a.ok ? JSON.stringify(a.result, null, 2) : `no answer (${a.error})`);
  if (a.signalHash) console.log("look up:", `${NODE}/engine/v1/signal/${a.signalHash}`);
}
