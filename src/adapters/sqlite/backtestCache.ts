import { cents } from "../../core/money.js";
import {
    newYorkInstant,
    toTicker,
    toTradingDate,
    type DailyBar,
    type IntradayBar,
    type Ticker,
    type TradingDate,
} from "../../core/types.js";
import type { BacktestData } from "../../ports/backtestData.js";
import type { Adjustment, MarketData } from "../../ports/marketData.js";
import type { Db } from "./db.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS fetched (kind TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (kind, key)) STRICT;
CREATE TABLE IF NOT EXISTS assets (ticker TEXT PRIMARY KEY) STRICT;
CREATE TABLE IF NOT EXISTS daily_bars (
    ticker TEXT NOT NULL, date TEXT NOT NULL,
    open INTEGER NOT NULL, high INTEGER NOT NULL, low INTEGER NOT NULL, close INTEGER NOT NULL, volume REAL NOT NULL,
    PRIMARY KEY (ticker, date)
) STRICT;
CREATE TABLE IF NOT EXISTS split_daily_bars (
    ticker TEXT NOT NULL, date TEXT NOT NULL,
    open INTEGER NOT NULL, high INTEGER NOT NULL, low INTEGER NOT NULL, close INTEGER NOT NULL, volume REAL NOT NULL,
    PRIMARY KEY (ticker, date)
) STRICT;
CREATE TABLE IF NOT EXISTS all_daily_bars (
    ticker TEXT NOT NULL, date TEXT NOT NULL,
    open INTEGER NOT NULL, high INTEGER NOT NULL, low INTEGER NOT NULL, close INTEGER NOT NULL, volume REAL NOT NULL,
    PRIMARY KEY (ticker, date)
) STRICT;
CREATE TABLE IF NOT EXISTS first_bars (
    feed TEXT NOT NULL, date TEXT NOT NULL, ticker TEXT NOT NULL, bar TEXT,
    PRIMARY KEY (feed, date, ticker)
) STRICT;
CREATE TABLE IF NOT EXISTS session_bars (
    date TEXT NOT NULL, ticker TEXT NOT NULL, bars TEXT NOT NULL,
    PRIMARY KEY (date, ticker)
) STRICT;
`;

/** Raw prices are what traded that day; split-adjusted ones keep returns right across splits; "all" adds dividends. */
const DAILY_TABLES = {
    raw: { table: "daily_bars", kind: "daily" },
    split: { table: "split_daily_bars", kind: "daily-split" },
    all: { table: "all_daily_bars", kind: "daily-all" },
} as const;

type StoredBar = [time: number, open: number, high: number, low: number, close: number, volume: number];

/**
 * Raw Alpaca bars, unadjusted, kept in their own SQLite file: the prices of that day, and they never change. A
 * ticker without a bar is stored too, so it isn't asked for again.
 */
export class SqliteBacktestCache implements BacktestData {
    constructor(
        private readonly db: Db,
        private readonly source: MarketData,
    ) {
        db.exec(SCHEMA);
    }

    async tickers(): Promise<Ticker[]> {
        if (!this.isFetched("assets", "all")) {
            const assets = await this.source.listHistoricalAssets();
            const insert = this.db.prepare("INSERT OR IGNORE INTO assets (ticker) VALUES (?)");
            this.db.transaction(() => {
                for (const asset of assets) insert.run(asset.ticker);
                this.markFetched("assets", ["all"]);
            })();
        }
        const rows = this.db.prepare("SELECT ticker FROM assets ORDER BY ticker").all() as { ticker: string }[];
        return rows.map((row) => toTicker(row.ticker));
    }

    async dailyBars(
        tickers: readonly Ticker[],
        from: TradingDate,
        to: TradingDate,
        adjustment: Adjustment = "raw",
    ): Promise<Map<Ticker, DailyBar[]>> {
        const { table, kind } = DAILY_TABLES[adjustment];
        const key = (ticker: Ticker) => `${ticker}|${from}|${to}`;
        const missing = tickers.filter((ticker) => !this.isFetched(kind, key(ticker)));
        if (missing.length > 0) {
            const fetched = await this.source.getDailyBars(missing, from, to, adjustment);
            const insert = this.db.prepare(
                `INSERT OR REPLACE INTO ${table} (ticker, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            );
            this.db.transaction(() => {
                for (const [ticker, bars] of fetched) {
                    for (const bar of bars) {
                        insert.run(ticker, bar.date, bar.open, bar.high, bar.low, bar.close, bar.volume);
                    }
                }
                this.markFetched(kind, missing.map(key));
            })();
        }
        const select = this.db.prepare(
            `SELECT date, open, high, low, close, volume FROM ${table} WHERE ticker = ? AND date >= ? AND date <= ? ORDER BY date`,
        );
        const result = new Map<Ticker, DailyBar[]>();
        for (const ticker of tickers) {
            const rows = select.all(ticker, from, to) as {
                date: string;
                open: number;
                high: number;
                low: number;
                close: number;
                volume: number;
            }[];
            if (rows.length === 0) continue;
            result.set(
                ticker,
                rows.map((row) => ({
                    date: toTradingDate(row.date),
                    open: cents(row.open),
                    high: cents(row.high),
                    low: cents(row.low),
                    close: cents(row.close),
                    volume: row.volume,
                })),
            );
        }
        return result;
    }

    async firstBars(
        date: TradingDate,
        tickers: readonly Ticker[],
        feed: "sip" | "iex",
    ): Promise<Map<Ticker, IntradayBar>> {
        const select = this.db.prepare("SELECT bar FROM first_bars WHERE feed = ? AND date = ? AND ticker = ?");
        const result = new Map<Ticker, IntradayBar>();
        const missing: Ticker[] = [];
        for (const ticker of tickers) {
            const row = select.get(feed, date, ticker) as { bar: string | null } | undefined;
            if (!row) missing.push(ticker);
            else if (row.bar !== null) result.set(ticker, fromStored(JSON.parse(row.bar) as StoredBar));
        }
        if (missing.length === 0) return result;

        const fetched = await this.source.getIntradayBars(
            missing,
            newYorkInstant(date, "09:30"),
            newYorkInstant(date, "09:35"),
            "5Min",
            feed,
            "raw",
        );
        const insert = this.db.prepare(
            "INSERT OR REPLACE INTO first_bars (feed, date, ticker, bar) VALUES (?, ?, ?, ?)",
        );
        this.db.transaction(() => {
            for (const ticker of missing) {
                const bar = fetched.get(ticker)?.[0];
                insert.run(feed, date, ticker, bar ? JSON.stringify(toStored(bar)) : null);
                if (bar) result.set(ticker, bar);
            }
        })();
        return result;
    }

    async sessionBars(date: TradingDate, tickers: readonly Ticker[]): Promise<Map<Ticker, IntradayBar[]>> {
        const select = this.db.prepare("SELECT bars FROM session_bars WHERE date = ? AND ticker = ?");
        const result = new Map<Ticker, IntradayBar[]>();
        const missing: Ticker[] = [];
        for (const ticker of tickers) {
            const row = select.get(date, ticker) as { bars: string } | undefined;
            if (!row) missing.push(ticker);
            else addBars(result, ticker, (JSON.parse(row.bars) as StoredBar[]).map(fromStored));
        }
        if (missing.length === 0) return result;

        const fetched = await this.source.getIntradayBars(
            missing,
            newYorkInstant(date, "09:35"),
            newYorkInstant(date, "16:00"),
            "1Min",
            "sip",
            "raw",
        );
        const insert = this.db.prepare("INSERT OR REPLACE INTO session_bars (date, ticker, bars) VALUES (?, ?, ?)");
        this.db.transaction(() => {
            for (const ticker of missing) {
                const bars = fetched.get(ticker) ?? [];
                insert.run(date, ticker, JSON.stringify(bars.map(toStored)));
                addBars(result, ticker, bars);
            }
        })();
        return result;
    }

    private isFetched(kind: string, key: string): boolean {
        return this.db.prepare("SELECT 1 FROM fetched WHERE kind = ? AND key = ?").get(kind, key) !== undefined;
    }

    private markFetched(kind: string, keys: readonly string[]): void {
        const insert = this.db.prepare("INSERT OR IGNORE INTO fetched (kind, key) VALUES (?, ?)");
        for (const key of keys) insert.run(kind, key);
    }
}

function addBars(result: Map<Ticker, IntradayBar[]>, ticker: Ticker, bars: IntradayBar[]): void {
    if (bars.length > 0) result.set(ticker, bars);
}

function toStored(bar: IntradayBar): StoredBar {
    return [bar.time.getTime(), bar.open, bar.high, bar.low, bar.close, bar.volume];
}

function fromStored([time, open, high, low, close, volume]: StoredBar): IntradayBar {
    return { time: new Date(time), open: cents(open), high: cents(high), low: cents(low), close: cents(close), volume };
}
