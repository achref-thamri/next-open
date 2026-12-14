import { describe, expect, it } from "vitest";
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
import { lastCompleteDay, runOrbBacktest } from "../backtestOrb.js";

type Ohlc = [number, number, number, number];

/** 18 weekdays from 2 January 2024. */
const DATES: TradingDate[] = Array.from({ length: 26 }, (_, i) => new Date(Date.UTC(2024, 0, 2 + i)))
    .filter((day) => day.getUTCDay() !== 0 && day.getUTCDay() !== 6)
    .slice(0, 18)
    .map((day) => toTradingDate(day.toISOString().slice(0, 10)));
const [DAY1, DAY2] = [DATES[16], DATES[17]] as [TradingDate, TradingDate];
const [A, B, C] = ["AAA", "BBB", "CCC"].map(toTicker) as [Ticker, Ticker, Ticker];

function intraday(date: TradingDate, time: string, [open, high, low, close]: Ohlc, volume: number): IntradayBar {
    return {
        time: newYorkInstant(date, time),
        open: cents(open),
        high: cents(high),
        low: cents(low),
        close: cents(close),
        volume,
    };
}

function daily(date: TradingDate): DailyBar {
    return { date, open: cents(2000), high: cents(2050), low: cents(1950), close: cents(2000), volume: 2e6 };
}

class MemoryData implements BacktestData {
    readonly first = new Map<string, IntradayBar>();
    readonly session = new Map<string, IntradayBar[]>();

    tickers(): Promise<Ticker[]> {
        return Promise.resolve([A, B, C]);
    }

    dailyBars(tickers: readonly Ticker[], from: TradingDate, to: TradingDate): Promise<Map<Ticker, DailyBar[]>> {
        const days = DATES.filter((date) => date >= from && date <= to);
        return Promise.resolve(new Map(tickers.map((ticker) => [ticker, days.map(daily)])));
    }

    firstBars(date: TradingDate, tickers: readonly Ticker[]): Promise<Map<Ticker, IntradayBar>> {
        return Promise.resolve(
            new Map(
                tickers.flatMap((ticker) => {
                    const bar = this.first.get(`${date}|${ticker}`);
                    return bar ? [[ticker, bar] as const] : [];
                }),
            ),
        );
    }

    sessionBars(date: TradingDate, tickers: readonly Ticker[]): Promise<Map<Ticker, IntradayBar[]>> {
        return Promise.resolve(
            new Map(
                tickers.flatMap((ticker) => {
                    const bars = this.session.get(`${date}|${ticker}`);
                    return bars ? [[ticker, bars] as const] : [];
                }),
            ),
        );
    }
}

function setup(): MemoryData {
    const data = new MemoryData();
    for (const date of DATES.slice(0, 16)) {
        for (const ticker of [A, B, C])
            data.first.set(`${date}|${ticker}`, intraday(date, "09:30", [2000, 2001, 1999, 2000], 1000));
    }
    // Day 1: A breaks out up and closes higher; B is quiet; C has no 09:30 bar.
    data.first.set(`${DAY1}|${A}`, intraday(DAY1, "09:30", [2000, 2010, 1995, 2008], 5000));
    data.first.set(`${DAY1}|${B}`, intraday(DAY1, "09:30", [2000, 2010, 1995, 2008], 500));
    data.session.set(`${DAY1}|${A}`, [intraday(DAY1, "09:35", [2008, 2030, 2009, 2025], 100)]);
    // Day 2: B breaks down and is stopped out; A is quiet.
    data.first.set(`${DAY2}|${A}`, intraday(DAY2, "09:30", [2000, 2010, 1995, 2008], 500));
    data.first.set(`${DAY2}|${B}`, intraday(DAY2, "09:30", [2000, 2002, 1990, 1992], 5000));
    data.session.set(`${DAY2}|${B}`, [
        intraday(DAY2, "09:35", [1992, 1993, 1985, 1986], 100),
        intraday(DAY2, "09:36", [1986, 2005, 1985, 2000], 100),
    ]);
    return data;
}

describe("runOrbBacktest", () => {
    it("trades the stocks in play each day and compounds the equity", async () => {
        const start = cents(290_000);

        const result = await runOrbBacktest(setup(), {
            from: DAY1,
            to: DAY2,
            feed: "sip",
            startEquity: start,
            costPerSide: 0.0012,
            benchmark: toTicker("VT"),
        });

        expect(result.trades.map((trade) => [trade.date, trade.ticker, trade.side, trade.reason])).toEqual([
            [DAY1, A, "long", "close"],
            [DAY2, B, "short", "stop"],
        ]);
        const [first, second] = result.trades;
        expect(result.curve).toEqual([
            { date: DAY1, equity: start + (first?.pnl ?? 0) },
            { date: DAY2, equity: start + (first?.pnl ?? 0) + (second?.pnl ?? 0) },
        ]);
    });

    it("skips a stock without 14 earlier opening bars", async () => {
        const data = setup();
        data.first.delete(`${DATES[3]}|${A}`);

        const result = await runOrbBacktest(data, {
            from: DAY1,
            to: DAY1,
            feed: "sip",
            startEquity: cents(290_000),
            costPerSide: 0.0012,
            benchmark: toTicker("VT"),
        });

        expect(result.trades).toEqual([]);
    });

    it("never reaches today, whose bars are still coming in", () => {
        expect(lastCompleteDay(new Date("2026-12-14T15:00:00Z"), "2026-12-31")).toBe("2026-12-13");
        expect(lastCompleteDay(new Date("2026-12-14T15:00:00Z"), "2026-06-30")).toBe("2026-06-30");
    });
});
