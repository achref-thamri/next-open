import { parseArgs } from "node:util";
import { pino } from "pino";
import { AlpacaClient } from "./adapters/alpaca/client.js";
import { AlpacaMarketData } from "./adapters/alpaca/marketData.js";
import { SqliteBacktestCache } from "./adapters/sqlite/backtestCache.js";
import { openDatabase } from "./adapters/sqlite/db.js";
import { lastCompleteDay, runOrbBacktest } from "./app/backtestOrb.js";
import { formatReport } from "./app/backtestReport.js";
import { loadConfig } from "./config/index.js";
import { passesBar, periodStats } from "./core/backtestSummary.js";
import { cents } from "./core/money.js";
import { ORB_PASS_BAR } from "./core/strategies/orb.js";
import { toTicker, toTradingDate } from "./core/types.js";

const CACHE_PATH = "data/backtest-cache.db";
const START_EQUITY = cents(290_000);

/** `npm run backtest -- orb [--feed sip|iex] [--from YYYY-MM-DD] [--to YYYY-MM-DD]`; docs/operations.md. */
async function main(): Promise<void> {
    const { positionals, values } = parseArgs({
        allowPositionals: true,
        options: { feed: { type: "string", default: "sip" }, from: { type: "string" }, to: { type: "string" } },
    });
    if (positionals[0] !== "orb") throw new Error("Usage: npm run backtest -- orb [--feed sip|iex] [--from] [--to]");
    const feed = values.feed === "iex" ? "iex" : "sip";
    const periods = feed === "iex" ? ORB_PASS_BAR.periods.slice(1) : ORB_PASS_BAR.periods;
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
        const result = await runOrbBacktest(
            data,
            { from, to, feed, startEquity: START_EQUITY, costPerSide: ORB_PASS_BAR.costPerSide, benchmark },
            (date, equity) => {
                if (date.slice(0, 7) === month) return;
                month = date.slice(0, 7);
                process.stderr.write(`${date} equity ${(equity / 100).toFixed(2)}\n`);
            },
        );
        const benchmarkBars = (await data.dailyBars([benchmark], from, to)).get(benchmark) ?? [];
        const benchmarkCurve = benchmarkBars.map((bar) => ({ date: bar.date, equity: bar.close }));
        const tradeDates = result.trades.map((trade) => trade.date);
        const strategy = periods.map(([start, end]) => periodStats(result.curve, tradeDates, start, end));
        const benchmarkStats = periods.map(([start, end]) => periodStats(benchmarkCurve, [], start, end));
        console.log(
            formatReport({
                name: `orb (${feed}), ${from} to ${to}`,
                strategy,
                benchmark: benchmarkStats,
                trades: result.trades,
                verdict: passesBar(strategy, benchmarkStats, ORB_PASS_BAR.minTradesPerPeriod),
            }),
        );
    } finally {
        db.close();
    }
}

await main();
