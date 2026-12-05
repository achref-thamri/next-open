import { beforeEach, describe, expect, it } from "vitest";
import { FakeBroker } from "../../adapters/fake/index.js";
import { cents } from "../../core/money.js";
import { toTicker, toTradingDate } from "../../core/types.js";
import { TransientError } from "../../lib/errors.js";
import { runEveningAnalysis } from "../runEveningAnalysis.js";
import { ASOF, decision, harness, llmOutput, NEXT, seedLiquidList, seedStock, type Harness } from "./harness.js";

describe("runEveningAnalysis", () => {
    let h: Harness;

    async function seedMarket(target: Harness): Promise<void> {
        seedStock(target, "AAA", { lastMove: 0.05, lastVolumeMultiple: 3 });
        seedStock(target, "BBB", { lastMove: -0.02 });
        seedStock(target, "TINY", { marketCapUsd: 5e8 });
        seedStock(target, "SPY");
        seedStock(target, "VT");
        await seedLiquidList(target, ["AAA", "BBB", "TINY"]);
    }

    beforeEach(async () => {
        h = harness();
        await seedMarket(h);
    });

    const runs = async () => h.repos.runs.latest("evening_analysis", ASOF);

    it("proposes, risk-checks and auto-approves trades in paper mode", async () => {
        h.llm.respondWith(llmOutput(decision("AAA", { targetWeight: 0.08 })));

        const result = await runEveningAnalysis(h);

        expect(result).toEqual({ status: "succeeded", message: "1 proposals" });
        const [proposal] = await h.repos.proposals.list({ tradeDate: NEXT });
        // $8,000 at a limit of $105 × 1.01 = $106.05 → 75 shares
        expect(proposal).toMatchObject({
            ticker: "AAA",
            side: "buy",
            qty: 75,
            requestedQty: 75,
            limitPrice: 10_605,
            stopLossPct: 0.08,
            takeProfitPct: 0.2,
            status: "approved",
            riskNotes: [],
        });
        expect(h.notifier.texts()[0]).toContain("1 order for the open on 2026-11-03 (paper: auto-approved)");
        expect(h.notifier.texts()[0]).toContain("🟢 BUY 75 AAA at ≤ $106.05");
        expect((await runs())?.status).toBe("succeeded");
    });

    it("stores candidates with filter results and the decisions", async () => {
        h.llm.respondWith(llmOutput(decision("AAA")));

        await runEveningAnalysis(h);

        const run = await runs();
        const candidates = await h.repos.candidates.listByRun(run?.id ?? "");
        expect(candidates.map((record) => [record.candidate.ticker, record.passed, record.rejectReason])).toEqual([
            ["AAA", true, undefined],
            ["BBB", true, undefined],
            ["TINY", false, "market cap $500M below $2B"],
        ]);
        expect((await h.repos.decisions.latestForTicker(toTicker("AAA")))?.reasoning).toBe("Reason for AAA.");
    });

    it("sends the shortlist, holdings and news in the prompt", async () => {
        h.broker.seedPosition(toTicker("BBB"), 50, cents(9_000));
        h.news.items.push({
            id: "n1",
            headline: "AAA soars on earnings",
            summary: "",
            source: "test",
            createdAt: new Date("2026-11-02T20:00:00Z"),
            tickers: [toTicker("AAA")],
        });
        h.llm.respondWith(llmOutput(decision("BBB", { action: "hold", targetWeight: 0.05 })));

        await runEveningAnalysis(h);

        const user = h.llm.prompts[0]?.user ?? "";
        expect(user).toContain('"ticker":"AAA"');
        expect(user).toContain("AAA soars on earnings");
        expect(user).toContain('"ticker":"BBB","qty":50');
        expect(user).not.toContain('"ticker":"TINY"');
        expect(user).toContain('"symbol":"SPY"');
    });

    it("sells a holding that has stalled for 10 days even when the model holds it", async () => {
        // BBB closed at $98, where it was bought.
        h.broker.seedPosition(toTicker("BBB"), 50, cents(9_800));
        await h.repos.fills.saveMany([
            {
                id: "f1",
                orderId: "o1",
                ticker: toTicker("BBB"),
                side: "buy",
                qty: 50,
                price: cents(9_800),
                fee: cents(0),
                date: toTradingDate("2026-10-20"),
                time: new Date("2026-10-20T13:30:00Z"),
            },
        ]);
        h.llm.respondWith(llmOutput(decision("BBB", { action: "hold", targetWeight: 0.05 })));

        await runEveningAnalysis(h);

        const [proposal] = await h.repos.proposals.list({ tradeDate: NEXT });
        expect(proposal).toMatchObject({ ticker: "BBB", side: "sell", qty: 50 });
        expect(proposal?.reasoning).toMatch(/^Held 13 days at \+0\.0%/);
    });

    it("sells a holding that closed at its stop-loss even when the model holds it", async () => {
        // BBB was bought on 30 Oct with a 2% stop from a $100 close, and closed at $98 today.
        h.broker.seedPosition(toTicker("BBB"), 50, cents(10_000));
        await h.repos.fills.saveMany([
            {
                id: "f1",
                orderId: "o1",
                ticker: toTicker("BBB"),
                side: "buy",
                qty: 50,
                price: cents(10_000),
                fee: cents(0),
                date: toTradingDate("2026-10-30"),
                time: new Date("2026-10-30T13:30:00Z"),
            },
        ]);
        await h.repos.runs.start({
            id: "old-run",
            type: "evening_analysis",
            tradeDate: toTradingDate("2026-10-29"),
            startedAt: new Date("2026-10-29T20:30:00Z"),
        });
        await h.repos.proposals.saveMany([
            {
                id: "old-buy",
                runId: "old-run",
                tradeDate: toTradingDate("2026-10-30"),
                ticker: toTicker("BBB"),
                side: "buy",
                requestedQty: 50,
                qty: 50,
                limitPrice: cents(10_100),
                previousClose: cents(10_000),
                targetWeight: 0.05,
                stopLossPct: 0.02,
                takeProfitPct: 0.1,
                confidence: 3,
                reasoning: "Uptrend.",
                status: "executed",
                riskNotes: [],
            },
        ]);
        h.llm.respondWith(llmOutput(decision("BBB", { action: "hold", targetWeight: 0.05 })));

        await runEveningAnalysis(h);

        const [proposal] = await h.repos.proposals.list({ tradeDate: NEXT });
        expect(proposal).toMatchObject({ ticker: "BBB", side: "sell", qty: 50 });
        expect(proposal?.reasoning).toBe(
            "Closed at $98.00, at or below its stop-loss of $98.00, so it is sold at the open.",
        );
    });

    it("tells the model how many days until a candidate's next earnings report", async () => {
        h.earnings.reports.set(toTicker("AAA"), toTradingDate("2026-11-05"));
        h.llm.respondWith(llmOutput());

        await runEveningAnalysis(h);

        const user = h.llm.prompts[0]?.user ?? "";
        expect(user).toContain('"ticker":"AAA","daysToEarnings":3');
        expect(user).not.toContain('"ticker":"BBB","daysToEarnings"');
    });

    it("analyses without earnings dates when the calendar fails", async () => {
        h.earnings.failures.failNext("nextReports", new TransientError("Finnhub down"));
        h.llm.respondWith(llmOutput(decision("AAA")));

        expect((await runEveningAnalysis(h)).status).toBe("succeeded");
        expect(h.llm.prompts[0]?.user).not.toContain("daysToEarnings");
    });

    it("leaves out stocks whose single share costs more than a full position", async () => {
        // Equity is $100,000 and a position is at most 10% here, so a $12,000 share can never be bought.
        seedStock(h, "PRICY", { price: 12_000 });
        await seedLiquidList(h, ["AAA", "BBB", "PRICY"]);
        h.llm.respondWith(llmOutput(decision("AAA")));

        await runEveningAnalysis(h);

        const user = h.llm.prompts[0]?.user ?? "";
        expect(user).toContain('"ticker":"AAA"');
        expect(user).not.toContain('"ticker":"PRICY"');
    });

    it("leaves out news tickers the broker cannot trade, whose bars it would refuse", async () => {
        // On 2026-11-09 a headline tagged B3SA3 (Brazil) and Alpaca rejected the whole bars request with a 400.
        h.news.items.push({
            id: "n2",
            headline: "B3 shares rise",
            summary: "",
            source: "test",
            createdAt: new Date("2026-11-02T20:00:00Z"),
            tickers: [toTicker("B3SA3"), toTicker("AAA")],
        });
        h.llm.respondWith(llmOutput(decision("AAA")));

        expect((await runEveningAnalysis(h)).status).toBe("succeeded");
        expect(h.marketData.barRequests.flat()).not.toContain("B3SA3");
    });

    it("rejects invalid LLM output: no proposals, an alert and a failed run", async () => {
        h.llm.respondWith("not json at all");

        const result = await runEveningAnalysis(h);

        expect(result.status).toBe("failed");
        expect(await h.repos.proposals.list({})).toEqual([]);
        expect(h.notifier.texts().at(-1)).toContain("evening_analysis failed");
        expect((await runs())?.error).toContain("invalid LLM output");
    });

    it("treats a missing holding as invalid output", async () => {
        h.broker.seedPosition(toTicker("BBB"), 50, cents(9_000));
        h.llm.respondWith(llmOutput(decision("AAA")));

        const result = await runEveningAnalysis(h);

        expect(result).toEqual({ status: "failed", message: `invalid LLM output: holding BBB has no decision` });
        expect(await h.repos.proposals.list({})).toEqual([]);
    });

    it("treats an unknown ticker as invalid output", async () => {
        h.llm.respondWith(llmOutput(decision("ZZZZ")));

        expect(await runEveningAnalysis(h)).toEqual({
            status: "failed",
            message: `invalid LLM output: unknown ticker ZZZZ`,
        });
    });

    it("aborts the run when news keeps failing (no partial-data runs)", async () => {
        h.news.failures.failNext("getNews", new TransientError("news API down"), 10);

        const result = await runEveningAnalysis(h);

        expect(result).toEqual({ status: "failed", message: "news API down" });
        expect(h.llm.prompts).toEqual([]);
        expect(h.notifier.texts()[0]).toContain("No trades were made");
    });

    it("refuses to analyse when today's bars are not available yet", async () => {
        h.clock.set("2026-11-03T21:30:00Z"); // bars end on 11-02

        const result = await runEveningAnalysis(h);

        expect(result).toEqual({
            status: "failed",
            message: "No daily bars for 2026-11-03 yet; refusing to analyse stale data",
        });
        expect(h.llm.prompts).toEqual([]);
    });

    it("leaves out tickers without a bar for today", async () => {
        seedStock(h, "OLD", { until: toTradingDate("2026-10-30") });
        await seedLiquidList(h, ["AAA", "BBB", "OLD"]);
        h.llm.respondWith(llmOutput());

        await runEveningAnalysis(h);

        expect(h.llm.prompts[0]?.user).not.toContain('"ticker":"OLD"');
    });

    it("does nothing on a non-trading day", async () => {
        h.clock.set("2026-11-07T21:30:00Z"); // Saturday

        const result = await runEveningAnalysis(h);

        expect(result).toEqual({ status: "skipped", message: "2026-11-07 is not a trading day" });
        expect(h.llm.prompts).toEqual([]);
        expect(h.notifier.sent).toEqual([]);
    });

    it("skips when proposals for the next trading day already exist", async () => {
        h.llm.respondWith(llmOutput(decision("AAA")));
        await runEveningAnalysis(h);
        const calls = h.llm.prompts.length;

        const again = await runEveningAnalysis(h);

        expect(again).toEqual({ status: "skipped", message: "proposals for 2026-11-03 already exist" });
        expect(h.llm.prompts).toHaveLength(calls);
    });

    it("skips until the liquid list has stocks", async () => {
        const fresh = harness();
        seedStock(fresh, "AAA");

        expect(await runEveningAnalysis(fresh)).toMatchObject({ status: "skipped" });

        await fresh.repos.liquidLists.save({ date: toTradingDate("2026-11-01"), tickers: [], complete: false });
        expect(await runEveningAnalysis(fresh)).toMatchObject({ status: "skipped" });
    });

    it("trades from a list that is still filling", async () => {
        await h.repos.liquidLists.save({
            date: toTradingDate("2026-11-01"),
            tickers: [toTicker("AAA")],
            complete: false,
        });
        h.llm.respondWith(llmOutput(decision("AAA")));

        await runEveningAnalysis(h);

        const proposals = await h.repos.proposals.list({ tradeDate: NEXT });
        expect(proposals.map((proposal) => proposal.ticker)).toEqual(["AAA"]);
    });

    it("sends proposals with buttons in live mode and leaves them pending", async () => {
        h = harness({ mode: "live" });
        await seedMarket(h);
        h.llm.respondWith(llmOutput(decision("AAA"), decision("BBB", { targetWeight: 0.05 })));

        await runEveningAnalysis(h);

        const proposals = await h.repos.proposals.list({ tradeDate: NEXT });
        expect(proposals.map((proposal) => proposal.status)).toEqual(["pending", "pending"]);
        expect(h.notifier.sent.map((sentMessage) => sentMessage.kind)).toEqual([
            "text",
            "proposal",
            "proposal",
            "approve_all",
        ]);
    });

    it("records risk trims with their reasons", async () => {
        // $100,000 equity but only $12,000 cash: min cash keeps $10,000, so the $8,000 buy gets $2,000.
        const broker = new FakeBroker({ clock: h.clock, cash: cents(1_200_000) });
        broker.calendar.push(...h.broker.calendar);
        broker.seedPosition(toTicker("BBB"), 880, cents(10_000));
        h.broker = broker;
        h.llm.respondWith(
            llmOutput(decision("AAA", { targetWeight: 0.08 }), decision("BBB", { action: "hold", targetWeight: 0.08 })),
        );

        await runEveningAnalysis(h);

        const [proposal] = await h.repos.proposals.list({ tradeDate: NEXT });
        expect(proposal).toMatchObject({
            status: "approved",
            requestedQty: 75,
            qty: 18,
            riskNotes: ["cash kept at 10% of equity ($10,000.00)"],
        });
        expect(h.notifier.texts()[0]).toContain("Risk: trimmed from 75");
    });

    it("rejects every order while halted", async () => {
        await h.repos.settings.update({ halted: true, haltReason: "manual stop" });
        h.llm.respondWith(llmOutput(decision("AAA")));

        await runEveningAnalysis(h);

        const [proposal] = await h.repos.proposals.list({ tradeDate: NEXT });
        expect(proposal).toMatchObject({ status: "rejected", qty: 0, riskNotes: ["trading is halted"] });
        expect(h.notifier.texts()[0]).toContain("Rejected by risk checks");
    });
});
