import { describe, expect, it } from "vitest";
import { cents } from "../../core/money.js";
import { toTicker, toTradingDate } from "../../core/types.js";
import { formatReport } from "../backtestReport.js";

const period = {
    from: toTradingDate("2016-01-04"),
    to: toTradingDate("2020-12-31"),
    annualReturn: 0.2,
    sharpe: 1.1,
    maxDrawdown: 0.15,
    trades: 150,
};

describe("formatReport", () => {
    it("prints FAIL with the reasons", () => {
        const text = formatReport({
            name: "orb (sip)",
            strategy: [period],
            benchmark: [{ ...period, annualReturn: 0.1, sharpe: 0.7, trades: 0 }],
            trades: [
                {
                    date: toTradingDate("2016-02-01"),
                    ticker: toTicker("AAA"),
                    side: "short",
                    shares: 1,
                    entry: cents(100),
                    exit: cents(90),
                    reason: "close",
                    pnl: cents(10),
                },
            ],
            verdict: { pass: false, reasons: ["2016-01-04 to 2020-12-31: 150 trades, need 200"] },
        });

        expect(text).toContain("FAIL");
        expect(text).toContain("150 trades, need 200");
        expect(text).toMatch(/short.*\$0\.10/);
    });
});
