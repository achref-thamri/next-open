import { parseArgs } from "node:util";
import { pino } from "pino";
import { AlpacaClient } from "./adapters/alpaca/client.js";
import { AlpacaMarketData } from "./adapters/alpaca/marketData.js";
import { SqliteBacktestCache } from "./adapters/sqlite/backtestCache.js";
import { openDatabase } from "./adapters/sqlite/db.js";
import { runDriftBacktest } from "./app/backtestDrift.js";
import { lastCompleteDay, runOrbBacktest } from "./app/backtestOrb.js";
import { formatReport } from "./app/backtestReport.js";
import { loadConfig } from "./config/index.js";
import { passesBar, periodStats } from "./core/backtestSummary.js";
import { cents, type Cents } from "./core/money.js";
import { DRIFT_PASS_BAR } from "./core/strategies/drift.js";
import { ORB_PASS_BAR } from "./core/strategies/orb.js";
import { toTicker, toTradingDate, type TradingDate } from "./core/types.js";

const CACHE_PATH = "data/backtest-cache.db";
const START_EQUITY = cents(290_000);
const USAGE = "Usage: npm run backtest -- orb|drift [--feed sip|iex] [--from YYYY-MM-DD] [--to YYYY-MM-DD]";

/** `npm run backtest -- orb|drift`; docs/operations.md. */
async function main(): Promise<void> {
    const { positionals, values } = parseArgs({
        allowPositionals: true,
        options: { feed: { type: "string", default: "sip" }, from: { type: "string" }, to: { type: "string" } },
    });
    const strategy = positionals[0];
    if (strategy !== "orb" && strategy !== "drift") throw new Error(USAGE);
    const feed = values.feed === "iex" ? "iex" : "sip";
    const bar = strategy === "orb" ? ORB_PASS_BAR : DRIFT_PASS_BAR;
    const periods = feed === "iex" ? bar.periods.slice(1) : bar.periods;
    const from = toTradingDate(values.from ?? periods[0][0]);
    const to = lastCompleteDay(new Date(), values.to ?? "9999-12-31");

    const config = loadConfig();
    const logger = pino({ level: "warn" });
    const source = new AlpacaMarketData(new AlpacaClient({ ...config.alpaca, mode: config.mode, logger }));
    const db = openDatabase(CACHE_PATH);
    try {
        const data = new SqliteBacktestCache(db, source);
        const benchmark = toTicker(config.benchmarkSymbol);
        let month = "";
        const progress = (date: TradingDate, equity: Cents) => {
            if (date.slice(0, 7) === month) return;
            month = date.slice(0, 7);
            process.stderr.write(`${date} equity ${(equity / 100).toFixed(2)}\n`);
        };
        const options = { from, to, startEquity: START_EQUITY, costPerSide: bar.costPerSide, benchmark };
        const result =
            strategy === "orb"
                ? await runOrbBacktest(data, { ...options, feed }, progress)
                : await runDriftBacktest(data, options, progress);
        const benchmarkBars = (await data.dailyBars([benchmark], from, to, "all")).get(benchmark) ?? [];
        const benchmarkCurve = benchmarkBars.map((item) => ({ date: item.date, equity: item.close }));
        const tradeDates = result.trades.map((trade) => trade.date);
        const own = periods.map(([start, end]) => periodStats(result.curve, tradeDates, start, end));
        const benchmarkStats = periods.map(([start, end]) => periodStats(benchmarkCurve, [], start, end));
        console.log(
            formatReport({
                name: `${strategy}${strategy === "orb" ? ` (${feed})` : ""}, ${from} to ${to}`,
                strategy: own,
                benchmark: benchmarkStats,
                trades: result.trades,
                verdict: passesBar(own, benchmarkStats, bar.minTradesPerPeriod),
            }),
        );
    } finally {
        db.close();
    }
}

await main();
