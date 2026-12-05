import { describe, expect, it } from "vitest";
import { cents } from "../../core/money.js";
import { toTicker, toTradingDate } from "../../core/types.js";
import { handleCommand } from "../commands.js";
import { compareStrategies, comparisonText, pickScoreText } from "../strategyReport.js";
import { harness, OWNER, type Harness } from "./harness.js";

const d = toTradingDate;

async function seedHistory(h: Harness): Promise<void> {
    // The real account started a day earlier; the comparison window starts with the virtual portfolios.
    for (const [date, equity, vt] of [
        ["2026-11-02", 9_900_000, 9_950_000],
        ["2026-11-03", 10_000_000, 10_000_000],
        ["2026-11-04", 10_150_000, 10_050_000],
    ] as const) {
        await h.repos.equity.save({ date: d(date), equity: cents(equity), cash: cents(0), benchmarkValue: cents(vt) });
    }
    for (const strategy of ["claude_patient", "momentum", "claude_close_stop"] as const) {
        await h.repos.shadow.openAccount({
            strategy,
            portfolio: { cash: cents(10_000_000), positions: [] },
            startDate: d("2026-11-02"),
            startValue: cents(10_000_000),
        });
    }
    const day = (
        strategy: "claude_patient" | "momentum" | "claude_close_stop",
        date: string,
        equity: number,
        fills: { side: "buy" | "sell"; price: number }[] = [],
    ) =>
        h.repos.shadow.recordDay({
            strategy,
            date: d(date),
            portfolio: { cash: cents(equity), positions: [] },
            fills: fills.map((fill) => ({
                ticker: toTicker("AAA"),
                side: fill.side,
                qty: 10,
                price: cents(fill.price),
                fee: cents(0),
                date: d(date),
                reason: fill.side === "buy" ? ("entry" as const) : ("take_profit" as const),
            })),
            filledOrderIds: [],
            equity: cents(equity),
        });
    await day("momentum", "2026-11-03", 10_000_000, [{ side: "buy", price: 10_000 }]);
    await day("momentum", "2026-11-04", 10_300_000, [{ side: "sell", price: 11_000 }]);
    await day("claude_patient", "2026-11-03", 10_000_000);
    await day("claude_patient", "2026-11-04", 9_900_000);
    // Added a day later; Time-exit LLM has no simulated day yet.
    await day("claude_close_stop", "2026-11-04", 10_000_000);
}

describe("strategy comparison", () => {
    it("is absent before the first simulated day", async () => {
        expect(await compareStrategies(harness())).toBeUndefined();
    });

    it("compares every strategy over the same window", async () => {
        const h = harness();
        await seedHistory(h);

        const comparison = await compareStrategies(h);

        if (!comparison) throw new Error("expected a comparison");
        expect(comparison.since).toBe("2026-11-03");
        expect(comparison.days).toBe(2);
        expect(comparisonText(comparison)).toBe(
            [
                "🏁 Strategies since 2026-11-03 (2 trading days):",
                "• Momentum rule: +3.0% · max drawdown 0.0% · 1 closed trade, 100% won",
                "• LLM (real paper account): +1.5% · max drawdown 0.0% · 0 closed trades",
                "• VT buy-and-hold: +0.5% · max drawdown 0.0%",
                "• Close-stop LLM (from 2026-11-04): +0.0% · max drawdown 0.0% · 0 closed trades",
                "• Patient LLM: -1.0% · max drawdown 1.0% · 0 closed trades",
            ].join("\n"),
        );
    });

    it("is added to /report", async () => {
        const h = harness();
        await seedHistory(h);

        expect(await handleCommand(h, { chatId: OWNER, text: "/report" })).toContain("🏁 Strategies since 2026-11-03");
    });
});

describe("pickScoreText", () => {
    it("shows each horizon, and says when no pick is old enough", () => {
        const text = pickScoreText([
            { horizon: 5, picks: 3, avgExcess: 0.012, beatShare: 2 / 3 },
            { horizon: 20, picks: 0, avgExcess: 0, beatShare: 0 },
        ]);

        expect(text).toBe(
            [
                "🎯 LLM buy picks vs the S&P 500:",
                "• after 5 trading days: +1.2% on average over 3 picks, 67% beat it",
                "• after 20 trading days: no picks that old yet",
            ].join("\n"),
        );
    });

    it("is empty without buy decisions", () => {
        expect(pickScoreText([])).toBeUndefined();
    });
});
