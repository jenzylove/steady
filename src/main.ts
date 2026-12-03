// One image, several Railway services: STEADY_SERVICE picks what runs (miner by default for the registered miner host).
import { createServer } from "node:http";
const which = process.env.STEADY_SERVICE ?? "miner";
if (which === "api") await import("./api/server.js");
else if (which === "bot") {
  // The bot long polls Telegram; /health lets the host check it is alive, /stats gives counts only (no addresses, no chat ids).
  const { botStats } = await import("./bot/stats.js");
  createServer((req, res) => {
    const stats = (req.url ?? "").startsWith("/stats");
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(stats ? botStats() : { status: "ok", service: "steady-bot" }));
  }).listen(Number(process.env.PORT ?? 8789));
  await import("../scripts/bot.js");
} else if (which === "seller") {
  // Virtuals ACP seller. The official CLI lives on the volume, with its own signing key made on this host.
  const { execFileSync } = await import("node:child_process");
  const { existsSync } = await import("node:fs");
  const js = process.env.ACP_JS ?? "/data/acp/node_modules/@virtuals-protocol/acp-cli/dist/bin/acp.js";
  process.env.ACP_JS = js;
  if (!existsSync(js)) execFileSync("npm", ["install", "--prefix", "/data/acp", "--no-audit", "--no-fund", "@virtuals-protocol/acp-cli@1.0.40"], { stdio: "inherit" });
  const { main, sellerState } = await import("./acp/provider.js");
  createServer((_req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ status: "ok", service: "steady-seller", ...sellerState })); }).listen(Number(process.env.PORT ?? 8790));
  await main();
} else {
  // The miner module only listens when run directly, so start it here.
  const { createMinerServer } = await import("./miner/server.js");
  const { makeContext } = await import("./engine/context.js");
  const ctx = makeContext();
  const port = Number(process.env.PORT ?? 8787);
  createMinerServer({ ctx: () => ctx }).listen(port, () => console.log(`steady liquidity miner on :${port}`));
}
