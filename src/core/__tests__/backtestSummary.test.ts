import { describe, expect, it } from "vitest";
import { passesBar, periodStats, type PeriodStats } from "../backtestSummary.js";
import { toTradingDate } from "../types.js";

const curve = (points: [string, number][]) => points.map(([date, equity]) => ({ date: toTradingDate(date), equity }));

const stats = (values: Partial<PeriodStats>): PeriodStats => ({
    from: toTradingDate("2016-01-01"),
    to: toTradingDate("2020-12-31"),
    annualReturn: 0,
    sharpe: 0,
    maxDrawdown: 0,
    trades: 0,
    ...values,
});

describe("periodStats", () => {
    it("annualises over calendar days", () => {
        const result = periodStats(
            curve([
                ["2020-01-01", 100],
                ["2021-01-01", 110],
            ]),
            [],
            "2020-01-01",
            "2021-12-31",
        );
        expect(result.annualReturn).toBeCloseTo(0.1, 3);
    });

    it("counts only trades inside the period", () => {
        const result = periodStats(
            curve([
                ["2020-01-01", 100],
                ["2020-06-01", 90],
                ["2021-01-01", 110],
            ]),
            [toTradingDate("2019-12-31"), toTradingDate("2020-03-02"), toTradingDate("2020-03-03")],
            "2020-01-01",
            "2020-12-31",
        );
        expect(result.trades).toBe(2);
        expect(result.maxDrawdown).toBeCloseTo(0.1, 6);
    });
});

describe("passesBar", () => {
    it("fails on too few trades even with a better Sharpe", () => {
        const result = passesBar(
            [stats({ sharpe: 2, annualReturn: 0.3, trades: 150 })],
            [stats({ sharpe: 0.7, annualReturn: 0.1 })],
            200,
        );
        expect(result.pass).toBe(false);
        expect(result.reasons[0]).toMatch(/150 trades/);
    });

    it("needs both a better Sharpe and a better return in every period", () => {
        const vt = [stats({ sharpe: 0.75, annualReturn: 0.13 }), stats({ sharpe: 0.68, annualReturn: 0.1 })];
        const weak = [
            stats({ sharpe: 1, annualReturn: 0.2, trades: 900 }),
            stats({ sharpe: 0.6, annualReturn: 0.2, trades: 900 }),
        ];
        const strong = [
            stats({ sharpe: 1, annualReturn: 0.2, trades: 900 }),
            stats({ sharpe: 0.9, annualReturn: 0.2, trades: 900 }),
        ];
        expect(passesBar(weak, vt, 200).pass).toBe(false);
        expect(passesBar(strong, vt, 200)).toEqual({ pass: true, reasons: [] });
    });
});
