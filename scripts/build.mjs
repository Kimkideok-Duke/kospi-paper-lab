import { mkdir, readFile, writeFile, rename, unlink } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
await Promise.all([mkdir("dist/server", { recursive: true }), mkdir("dist/web", { recursive: true }), mkdir("dist/.openai", { recursive: true })]);
const resources = {
  "/": ["text/html; charset=utf-8", "index.html"],
  "/dashboard-panels.mjs": ["text/javascript; charset=utf-8", "dashboard-panels.mjs"],
  "/holdings-donut.mjs": ["text/javascript; charset=utf-8", "holdings-donut.mjs"],
  "/trade-groups.mjs": ["text/javascript; charset=utf-8", "trade-groups.mjs"],
  "/app.js": ["text/javascript; charset=utf-8", "app.js"],
  "/trading-time.mjs": ["text/javascript; charset=utf-8", "trading-time.mjs"],
  "/patterns.js": ["text/javascript; charset=utf-8", "patterns.js"],
  "/vendor/lightweight-charts/lightweight-charts.mjs": ["text/javascript; charset=utf-8", "vendor/lightweight-charts/lightweight-charts.mjs"],
  "/trade-chart-data.mjs": ["text/javascript; charset=utf-8", "trade-chart-data.mjs"],
  "/trade-chart.js": ["text/javascript; charset=utf-8", "trade-chart.js"],
  "/trade-chart-layout.mjs": ["text/javascript; charset=utf-8", "trade-chart-layout.mjs"],
  "/pattern-engine.mjs": ["text/javascript; charset=utf-8", "../server/chart-patterns.mjs"],
  "/app.css": ["text/css; charset=utf-8", "app.css"],
  "/mark.svg": ["image/svg+xml", "mark.svg"],
};
const assets = Object.fromEntries(await Promise.all(Object.entries(resources).map(async ([route, [type, name]]) =>
  [route, [type, await readFile("web/" + name, "utf8")]])));
// Concurrent test workers and a local preview may build together on Windows.
// Replace whole files atomically so imports cannot read a partially copied module.
async function emit(path, content) {
  const bytes = Buffer.from(content);
  try { if ((await readFile(path)).equals(bytes)) return; } catch (error) { if (error.code !== "ENOENT") throw error; }
  const temporary = path + "." + randomUUID() + ".tmp";
  try { await writeFile(temporary, bytes); await rename(temporary, path); }
  finally { try { await unlink(temporary); } catch (error) { if (error.code !== "ENOENT") throw error; } }
}
const copy = async (source, destination) => emit(destination, await readFile(source));
await Promise.all([
  emit("dist/server/assets.mjs", "export const assets = " + JSON.stringify(assets) + ";\n"),
  copy("server/broker-reader.mjs", "dist/server/broker-reader.mjs"),
  copy("server/main.mjs", "dist/server/index.js"),
  copy("server/engine.mjs", "dist/server/engine.mjs"),
  copy("server/analysis-health.mjs", "dist/server/analysis-health.mjs"),
  copy("server/trading-days.mjs", "dist/server/trading-days.mjs"),
  copy("web/trading-time.mjs", "dist/web/trading-time.mjs"),
  copy("server/toss.mjs", "dist/server/toss.mjs"),
  copy("server/scalp-direction.mjs", "dist/server/scalp-direction.mjs"),
  copy("server/gap-trial.mjs", "dist/server/gap-trial.mjs"),
  copy("server/scalp-wallet.mjs", "dist/server/scalp-wallet.mjs"),
  copy("server/box-profit.mjs", "dist/server/box-profit.mjs"),
  copy("server/scalp-ledger.mjs", "dist/server/scalp-ledger.mjs"),
  copy("server/quote-valuation.mjs", "dist/server/quote-valuation.mjs"),
  copy("server/momentum-entry.mjs", "dist/server/momentum-entry.mjs"),
  copy("server/main-entry-policy.mjs", "dist/server/main-entry-policy.mjs"),
  copy("server/closing-study.mjs", "dist/server/closing-study.mjs"),
  copy("server/kr-sessions.mjs", "dist/server/kr-sessions.mjs"),
  copy("server/us-news.mjs", "dist/server/us-news.mjs"),
  copy("server/us-engine.mjs", "dist/server/us-engine.mjs"),
  copy("server/us-sessions.mjs", "dist/server/us-sessions.mjs"),
  copy("server/us-paper.mjs", "dist/server/us-paper.mjs"),
  copy("server/paper-model.mjs", "dist/server/paper-model.mjs"),
  copy("server/manual-sale.mjs", "dist/server/manual-sale.mjs"),
  copy("server/leverage-intraday.mjs", "dist/server/leverage-intraday.mjs"),
  copy("server/rotation.mjs", "dist/server/rotation.mjs"),
  copy("server/staged-entry.mjs", "dist/server/staged-entry.mjs"),
  copy("server/reversal-assets.mjs", "dist/server/reversal-assets.mjs"),
  copy("server/bearish-inverse.mjs", "dist/server/bearish-inverse.mjs"),
  copy("server/benchmark-history.mjs", "dist/server/benchmark-history.mjs"),
  copy("server/paper-analytics.mjs", "dist/server/paper-analytics.mjs"),
  copy("server/market-transport.mjs", "dist/server/market-transport.mjs"),
  copy("server/market-events.mjs", "dist/server/market-events.mjs"),
  copy("server/daily-review.mjs", "dist/server/daily-review.mjs"),
  copy("server/stock-review.mjs", "dist/server/stock-review.mjs"),
  copy("server/day-chart-review.mjs", "dist/server/day-chart-review.mjs"),
  copy("server/closing-audit.mjs", "dist/server/closing-audit.mjs"),
  copy("server/chart-patterns.mjs", "dist/server/chart-patterns.mjs"),
  copy("server/chart-candles.mjs", "dist/server/chart-candles.mjs"),
  copy("server/trade-chart.mjs", "dist/server/trade-chart.mjs"),
  copy("server/liquidity-policy.mjs", "dist/server/liquidity-policy.mjs"),
  copy("server/technical-indicators.mjs", "dist/server/technical-indicators.mjs"),
  copy("server/indicator-policy.mjs", "dist/server/indicator-policy.mjs"),
  copy("server/adaptive-strategy.mjs", "dist/server/adaptive-strategy.mjs"),
  copy("server/domestic-reversal.mjs", "dist/server/domestic-reversal.mjs"),
  copy("server/regime-allocation.mjs", "dist/server/regime-allocation.mjs"),
  copy("server/regime-scan.mjs", "dist/server/regime-scan.mjs"),
  copy("server/scalp-entry.mjs", "dist/server/scalp-entry.mjs"),
  copy("server/tactical-exit.mjs", "dist/server/tactical-exit.mjs"),
  copy("server/tactical-intraday.mjs", "dist/server/tactical-intraday.mjs"),
  copy("server/us-reversal.mjs", "dist/server/us-reversal.mjs"),
  copy("server/strategy-policy.mjs", "dist/server/strategy-policy.mjs"),
  copy(".openai/hosting.json", "dist/.openai/hosting.json"),
]);
