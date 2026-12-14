import { describe, expect, it } from "vitest";
import { cents } from "../../money.js";
import { toTicker, toTradingDate, type DailyBar, type IntradayBar } from "../../types.js";
import { averageTrueRange, orbEligible, orbShares, selectStocksInPlay, simulateOrbTrade } from "../orb.js";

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

type Ohlc = [number, number, number, number];

function minute(index: number, [open, high, low, close]: Ohlc): IntradayBar {
    return {
        time: new Date(Date.UTC(2026, 10, 2, 14, 35 + index)),
        open: cents(open),
        high: cents(high),
        low: cents(low),
        close: cents(close),
        volume: 1000,
    };
}

/** Equity chosen so the leverage cap gives `shares` at an entry of 1010 cents. */
function trade({ first, bars: rows, atr, shares = 10 }: { first: Ohlc; bars: Ohlc[]; atr: number; shares?: number }) {
    return {
        ticker: toTicker("AAA"),
        firstBar: { ...minute(-5, first), volume: 5000 },
        bars: rows.map((ohlc, index) => minute(index, ohlc)),
        atr,
        equity: cents(shares * 1010 * 5),
        costPerSide: 0.0012,
    };
}

describe("simulateOrbTrade", () => {
    it("goes long above an up first bar and exits at the close", () => {
        const result = simulateOrbTrade(
            trade({
                first: [1000, 1010, 995, 1008],
                bars: [
                    [1008, 1012, 1007, 1011],
                    [1011, 1030, 1010, 1025],
                ],
                atr: 100,
            }),
        );
        expect(result).toMatchObject({ side: "long", entry: 1010, exit: 1025, reason: "close" });
    });

    it("fills a gap through the entry at the open", () => {
        const result = simulateOrbTrade(
            trade({ first: [1000, 1010, 995, 1008], bars: [[1015, 1020, 1014, 1018]], atr: 100 }),
        );
        expect(result?.entry).toBe(1015);
    });

    it("counts entry and stop in the same bar as stopped", () => {
        const result = simulateOrbTrade(
            trade({ first: [1000, 1010, 995, 1008], bars: [[1008, 1011, 990, 1000]], atr: 100 }),
        );
        expect(result).toMatchObject({ entry: 1010, exit: 1000, reason: "stop" });
    });

    it("fills a gap through the stop at the open", () => {
        const result = simulateOrbTrade(
            trade({
                first: [1000, 1010, 995, 1008],
                bars: [
                    [1008, 1012, 1005, 1011],
                    [990, 995, 985, 992],
                ],
                atr: 100,
            }),
        );
        expect(result).toMatchObject({ exit: 990, reason: "stop" });
    });

    it("shorts below a down first bar", () => {
        const result = simulateOrbTrade(
            trade({ first: [1000, 1002, 990, 992], bars: [[992, 993, 985, 986]], atr: 100 }),
        );
        expect(result).toMatchObject({ side: "short", entry: 990, exit: 986, reason: "close" });
    });

    it("skips a flat first bar and a breakout that never triggers", () => {
        expect(
            simulateOrbTrade(trade({ first: [1000, 1005, 995, 1000], bars: [[1000, 1009, 999, 1001]], atr: 100 })),
        ).toBeUndefined();
        expect(
            simulateOrbTrade(trade({ first: [1000, 1010, 995, 1008], bars: [[1008, 1009, 1001, 1002]], atr: 100 })),
        ).toBeUndefined();
    });

    it("charges cost on both sides", () => {
        // gross 15 cents x 10 shares = 150; cost round(0.0012 * (1010 + 1025) * 10) = 24
        const result = simulateOrbTrade(
            trade({ first: [1000, 1010, 995, 1008], bars: [[1008, 1030, 1009, 1025]], atr: 100 }),
        );
        expect(result).toMatchObject({ shares: 10, pnl: 126 });
    });
});

describe("orbShares", () => {
    it("sizes by risk, capped by leverage", () => {
        // risk: 2,900 / 20 = 145 shares; cap: 1,160,000 / 20 / 5,000 = 11.6, so 11
        expect(orbShares(cents(290_000), cents(5000), 20)).toBe(11);
    });

    it("sizes by risk when the stop is wide", () => {
        expect(orbShares(cents(290_000), cents(1000), 500)).toBe(5);
    });
});
