import { describe, expect, it } from "vitest";
import { cents } from "../../money.js";
import { toTicker, toTradingDate, type DailyBar, type IntradayBar } from "../../types.js";
import { averageTrueRange, orbEligible, selectStocksInPlay } from "../orb.js";

/** Daily bars from [high, low, close] in dollars. */
function bars(rows: [number, number, number][]): DailyBar[] {
    return rows.map(([high, low, close]) => ({
        date: toTradingDate("2026-11-02"),
        open: cents(close * 100),
        high: cents(high * 100),
        low: cents(low * 100),
        close: cents(close * 100),
        volume: 1,
    }));
}

/** `days` identical bars around `price` cents with a high-low range of `range` cents. */
function flatBars(days: number, { price, volume, range }: { price: number; volume: number; range: number }) {
    return Array.from({ length: days }, (): DailyBar => ({
        date: toTradingDate("2026-11-02"),
        open: cents(price),
        high: cents(price + range / 2),
        low: cents(price - range / 2),
        close: cents(price),
        volume,
    }));
}

function firstBar(volume: number): IntradayBar {
    const price = cents(1000);
    return { time: new Date("2026-11-02T14:30:00Z"), open: price, high: price, low: price, close: price, volume };
}

const row = (ticker: string, { volume, avg }: { volume: number; avg: number }) => ({
    ticker: toTicker(ticker),
    firstBar: firstBar(volume),
    avgFirstBarVolume: avg,
});

describe("averageTrueRange", () => {
    it("averages true range including gaps", () => {
        // 110-104 after a close of 100: TR = max(6, 10, 4) = 10 dollars
        expect(
            averageTrueRange(
                bars([
                    [100, 100, 100],
                    [110, 104, 105],
                ]),
                1,
            ),
        ).toBe(10 * 100);
    });

    it("needs one bar more than the period", () => {
        expect(averageTrueRange(bars([[100, 100, 100]]), 1)).toBeUndefined();
    });
});

describe("orbEligible", () => {
    it("rejects thin, cheap or quiet stocks", () => {
        expect(orbEligible(flatBars(15, { price: 400, volume: 2e6, range: 100 }), cents(400))).toBeUndefined();
        expect(orbEligible(flatBars(15, { price: 2000, volume: 9e5, range: 100 }), cents(2000))).toBeUndefined();
        expect(orbEligible(flatBars(15, { price: 2000, volume: 2e6, range: 40 }), cents(2000))).toBeUndefined();
        expect(orbEligible(flatBars(15, { price: 2000, volume: 2e6, range: 100 }), cents(2000))).toEqual({
            atr: 100,
        });
    });
});

describe("selectStocksInPlay", () => {
    it("picks the 20 highest relative volumes at or above 100%", () => {
        const rows = Array.from({ length: 30 }, (_, i) => row(`T${i}`, { volume: 1000 + i * 100, avg: 1500 }));

        const picked = selectStocksInPlay(rows);

        expect(picked).toHaveLength(20);
        expect(picked[0]).toBe("T29");
        expect(picked).not.toContain("T4");
    });

    it("breaks ties by ticker", () => {
        expect(selectStocksInPlay([row("BBB", { volume: 2, avg: 1 }), row("AAA", { volume: 2, avg: 1 })])).toEqual([
            "AAA",
            "BBB",
        ]);
    });
});
