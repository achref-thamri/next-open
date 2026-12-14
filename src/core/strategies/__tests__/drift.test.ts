import { describe, expect, it } from "vitest";
import { cents } from "../../money.js";
import { toTradingDate, type DailyBar } from "../../types.js";
import { driftSignal } from "../drift.js";

/** 20 quiet days at $100 on 1M shares, then the event day. */
function history(event: { close: number; high: number; low: number; volume: number }): DailyBar[] {
    const quiet = Array.from({ length: 20 }, (): DailyBar => ({
        date: toTradingDate("2024-01-02"),
        open: cents(10_000),
        high: cents(10_050),
        low: cents(9_950),
        close: cents(10_000),
        volume: 1_000_000,
    }));
    return [
        ...quiet,
        {
            date: toTradingDate("2024-01-30"),
            open: cents(10_000),
            high: cents(event.high),
            low: cents(event.low),
            close: cents(event.close),
            volume: event.volume,
        },
    ];
}

const strong = { close: 10_600, high: 10_650, low: 10_000, volume: 4_000_000 };

describe("driftSignal", () => {
    it("fires on a strong gap on heavy volume that holds into the close", () => {
        expect(driftSignal(history(strong), cents(10_600))).toMatchObject({ volumeRatio: 4 });
    });

    it("gives the ATR in cents for the stop", () => {
        expect(driftSignal(history(strong), cents(10_600))?.atr).toBeGreaterThan(100);
    });

    it("ignores small moves, normal volume and closes that faded", () => {
        expect(driftSignal(history({ ...strong, close: 10_400 }), cents(10_400))).toBeUndefined();
        expect(driftSignal(history({ ...strong, volume: 2_500_000 }), cents(10_600))).toBeUndefined();
        expect(driftSignal(history({ ...strong, high: 11_500 }), cents(10_600))).toBeUndefined();
    });

    it("ignores stocks under $5 on the day and thin stocks", () => {
        expect(driftSignal(history(strong), cents(450))).toBeUndefined();
        const thin = history(strong).map((bar) => ({ ...bar, volume: bar.volume / 40 }));
        expect(driftSignal(thin, cents(10_600))).toBeUndefined();
    });

    it("needs 20 days before the event", () => {
        expect(driftSignal(history(strong).slice(1), cents(10_600))).toBeUndefined();
    });
});
