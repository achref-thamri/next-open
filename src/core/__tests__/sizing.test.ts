import { describe, expect, it } from "vitest";
import { cents } from "../money.js";
import { backstopPct, bracketPrices, limitPrice, oneShareFits, sizeOrder, stopFloor } from "../sizing.js";

const equity = cents(10_000_000); // $100,000

describe("oneShareFits", () => {
    it("is true while one share costs at most a full position", () => {
        expect(oneShareFits(cents(58_000), cents(290_000), 0.2)).toBe(true);
        expect(oneShareFits(cents(58_001), cents(290_000), 0.2)).toBe(false);
    });
});

describe("sizeOrder", () => {
    it("buys whole shares up to the target, rounding down", () => {
        // 10% of $100,000 at $187.42 = 53.36 shares
        expect(sizeOrder({ equity, targetWeight: 0.1, currentQty: 0, limitPrice: cents(18_742) })).toEqual({
            side: "buy",
            qty: 53,
        });
    });

    it("buys exactly the target when it divides evenly despite float noise", () => {
        // 0.07 × 10,000,000 = 700,000.0000000001
        expect(sizeOrder({ equity, targetWeight: 0.07, currentQty: 0, limitPrice: cents(10_000) })).toEqual({
            side: "buy",
            qty: 70,
        });
    });

    it("tops up an existing position", () => {
        expect(sizeOrder({ equity, targetWeight: 0.1, currentQty: 40, limitPrice: cents(20_000) })).toEqual({
            side: "buy",
            qty: 10,
        });
    });

    it("buys one share when the target is worth less than a share", () => {
        // 10% of $2,900 = $290 < one share at $350; the risk rules still cap the position
        expect(
            sizeOrder({ equity: cents(290_000), targetWeight: 0.1, currentQty: 0, limitPrice: cents(35_000) }),
        ).toEqual({ side: "buy", qty: 1 });
    });

    it("keeps the last share while the target is above zero", () => {
        expect(
            sizeOrder({ equity: cents(290_000), targetWeight: 0.05, currentQty: 2, limitPrice: cents(35_000) }),
        ).toEqual({ side: "sell", qty: 1 });
        expect(
            sizeOrder({ equity: cents(290_000), targetWeight: 0.05, currentQty: 1, limitPrice: cents(35_000) }),
        ).toBeUndefined();
    });

    it("returns nothing when already at target", () => {
        expect(sizeOrder({ equity, targetWeight: 0.1, currentQty: 50, limitPrice: cents(20_000) })).toBeUndefined();
    });

    it("sells down to the target", () => {
        expect(sizeOrder({ equity, targetWeight: 0.05, currentQty: 50, limitPrice: cents(20_000) })).toEqual({
            side: "sell",
            qty: 25,
        });
    });

    it("sells everything on a zero target", () => {
        expect(sizeOrder({ equity, targetWeight: 0, currentQty: 37, limitPrice: cents(20_000) })).toEqual({
            side: "sell",
            qty: 37,
        });
    });

    it("treats a negative target as an exit, never a short", () => {
        expect(sizeOrder({ equity, targetWeight: -0.1, currentQty: 0, limitPrice: cents(20_000) })).toBeUndefined();
        expect(sizeOrder({ equity, targetWeight: -0.1, currentQty: 5, limitPrice: cents(20_000) })).toEqual({
            side: "sell",
            qty: 5,
        });
    });

    it("never buys with zero or negative equity", () => {
        expect(
            sizeOrder({ equity: cents(-100), targetWeight: 0.1, currentQty: 0, limitPrice: cents(100) }),
        ).toBeUndefined();
    });

    it("rejects invalid inputs", () => {
        expect(() => sizeOrder({ equity, targetWeight: 0.1, currentQty: 0, limitPrice: cents(0) })).toThrow(RangeError);
        expect(() => sizeOrder({ equity, targetWeight: 0.1, currentQty: 1.5, limitPrice: cents(100) })).toThrow(
            RangeError,
        );
    });
});

describe("limitPrice", () => {
    it("caps buys at the previous close plus the gap, rounded down", () => {
        expect(limitPrice(cents(18_742), "buy", 0.01)).toBe(18_929); // 189.2942
    });

    it("floors sells at the previous close minus the gap, rounded up", () => {
        expect(limitPrice(cents(18_742), "sell", 0.01)).toBe(18_555); // 185.5458
    });

    it("returns the previous close with no gap", () => {
        expect(limitPrice(cents(18_742), "buy", 0)).toBe(18_742);
        expect(limitPrice(cents(18_742), "sell", 0)).toBe(18_742);
    });
});

describe("bracketPrices", () => {
    it("measures stop and target from the previous close, not the limit", () => {
        // CSCO on 13 Nov 2026: close $102.01, limit $103.03, 7% stop. From the limit the stop was $95.82.
        expect(bracketPrices(cents(10_201), cents(10_303), 0.07, 0.12)).toEqual({
            stopLossPrice: 9_486,
            takeProfitPrice: 11_426,
        });
    });

    it("rounds the stop down and the target up", () => {
        expect(bracketPrices(cents(18_929), cents(18_929), 0.07, 0.12)).toEqual({
            stopLossPrice: 17_603,
            takeProfitPrice: 21_201,
        });
    });

    it("keeps at least one cent between the legs and the limit", () => {
        expect(bracketPrices(cents(500), cents(500), 0, 0)).toEqual({ stopLossPrice: 499, takeProfitPrice: 501 });
    });

    it("keeps the target above a limit that sits further from the close than the target", () => {
        expect(bracketPrices(cents(10_000), cents(10_300), 0.05, 0.02)).toEqual({
            stopLossPrice: 9_500,
            takeProfitPrice: 10_301,
        });
    });
});

describe("backstopPct", () => {
    it("puts the broker's stop twice as far as the stop-loss", () => {
        expect(backstopPct(0.08)).toBeCloseTo(0.16);
    });

    it("never goes past 50%", () => {
        expect(backstopPct(0.3)).toBe(0.5);
    });
});

describe("stopFloor", () => {
    it("widens a stop tighter than 3.5 typical daily moves", () => {
        expect(stopFloor(0.03, 0.02)).toBeCloseTo(0.07);
    });

    it("keeps a stop that is already wide enough", () => {
        expect(stopFloor(0.08, 0.02)).toBe(0.08);
        expect(stopFloor(0.07, 0.02)).toBe(0.07);
    });

    it("never widens past 25%", () => {
        expect(stopFloor(0.05, 0.2)).toBe(0.25);
        expect(stopFloor(0.3, 0.2)).toBe(0.3);
    });

    it("keeps the model's stop without volatility data", () => {
        expect(stopFloor(0.04, undefined)).toBe(0.04);
    });
});
