import { describe, expect, it } from "vitest";
import { cents } from "../../core/money.js";
import { toTicker, toTradingDate, type DailyBar, type Ticker, type TradingDate } from "../../core/types.js";
import type { BacktestData } from "../../ports/backtestData.js";
import { runDriftBacktest } from "../backtestDrift.js";

/** 40 weekdays from 2 January 2024; the event is on the 21st. */
const DATES: TradingDate[] = Array.from({ length: 60 }, (_, i) => new Date(Date.UTC(2024, 0, 2 + i)))
    .filter((day) => day.getUTCDay() !== 0 && day.getUTCDay() !== 6)
    .slice(0, 40)
    .map((day) => toTradingDate(day.toISOString().slice(0, 10)));
const EVENT = 20;
const [A, B, C, VT] = ["AAA", "BBB", "CCC", "VT"].map(toTicker) as [Ticker, Ticker, Ticker, Ticker];

function bar(index: number, open: number, close: number, volume = 1_000_000): DailyBar {
    const date = DATES[index] ?? toTradingDate("2024-12-31");
    return {
        date,
        open: cents(open),
        high: cents(Math.max(open, close) + 10),
        low: cents(Math.min(open, close) - 10),
        close: cents(close),
        volume,
    };
}

/** Quiet at $100, an event day closing at $106 on `ratio` times the volume, then `after(day)` as [open, close]. */
function series(ratio: number, after: (day: number) => [number, number]): DailyBar[] {
    return DATES.map((_, index) => {
        if (index < EVENT) return bar(index, 10_000, 10_000);
        if (index === EVENT) return { ...bar(index, 10_000, 10_600, ratio * 1_000_000), high: cents(10_610) };
        const [open, close] = after(index - EVENT);
        return bar(index, open, close);
    });
}

class MemoryData implements BacktestData {
    constructor(private readonly bars: Map<Ticker, DailyBar[]>) {}

    tickers(): Promise<Ticker[]> {
        return Promise.resolve([A, B, C]);
    }

    dailyBars(tickers: readonly Ticker[], from: TradingDate, to: TradingDate): Promise<Map<Ticker, DailyBar[]>> {
        return Promise.resolve(
            new Map(
                tickers.flatMap((ticker) => {
                    const list = (this.bars.get(ticker) ?? []).filter((item) => item.date >= from && item.date <= to);
                    return list.length > 0 ? [[ticker, list] as const] : [];
                }),
            ),
        );
    }

    firstBars(): never {
        throw new Error("not used");
    }

    sessionBars(): never {
        throw new Error("not used");
    }
}

function run(bars: Map<Ticker, DailyBar[]>) {
    return runDriftBacktest(new MemoryData(bars), {
        from: DATES[EVENT] ?? toTradingDate("2024-01-30"),
        to: DATES.at(-1) ?? toTradingDate("2024-02-27"),
        startEquity: cents(290_000),
        costPerSide: 0.0012,
        benchmark: VT,
    });
}

describe("runDriftBacktest", () => {
    it("buys at the next open and sells after 10 trading days", async () => {
        const rising = (day: number): [number, number] => [10_600 + day * 10, 10_610 + day * 10];
        const result = await run(
            new Map([
                [A, series(4, rising)],
                [VT, series(1, () => [10_000, 10_000])],
            ]),
        );

        expect(result.trades).toHaveLength(1);
        expect(result.trades[0]).toMatchObject({
            ticker: A,
            side: "long",
            reason: "time",
            entry: 10_610,
            exit: 10_710,
        });
        expect(result.trades[0]?.date).toBe(DATES[EVENT + 1]);
        // 18% of $2,900 at the $107.06 limit is 4 shares; gross 4 x $1 minus 0.12% on both sides
        expect(result.trades[0]?.pnl).toBe(400 - Math.round(0.0012 * (10_610 + 10_710) * 4));
    });

    it("sells at the next open after a close below the stop", async () => {
        const falling = (day: number): [number, number] => (day < 3 ? [10_600, 10_600] : [10_000, 9_000]);
        const result = await run(
            new Map([
                [B, series(5, falling)],
                [VT, series(1, () => [10_000, 10_000])],
            ]),
        );

        expect(result.trades[0]).toMatchObject({ ticker: B, reason: "stop", exit: 10_000 });
    });

    it("skips a buy when the stock opens more than 1% above the event close", async () => {
        const gapped = (): [number, number] => [10_800, 10_800];
        const result = await run(
            new Map([
                [C, series(4, gapped)],
                [VT, series(1, () => [10_000, 10_000])],
            ]),
        );

        expect(result.trades).toEqual([]);
        expect(result.curve.at(-1)?.equity).toBe(290_000);
    });
});
