// Renders steady-launch/x-anim/guard.html frame by frame (window.render(t)) into PNG frames for ffmpeg.
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [html, outDir, seconds = "9", fps = "30"] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const exe = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch({ executablePath: exe });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
await page.goto(pathToFileURL(html).href, { waitUntil: "networkidle" });
await page.evaluate(() => document.fonts.ready);
const n = Math.round(Number(seconds) * Number(fps));
for (let i = 0; i < n; i++) {
  await page.evaluate((t) => window.render(t), i / Number(fps));
  await page.screenshot({ path: `${outDir}/f${String(i).padStart(4, "0")}.png` });
}
await browser.close();
console.log("frames", n);
