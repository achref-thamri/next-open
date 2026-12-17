import { beforeEach, describe, expect, it, vi } from "vitest";
import { cents } from "../../core/money.js";
import { toTicker, toTradingDate, type DailyBar } from "../../core/types.js";
import { runEveningAnalysis } from "../runEveningAnalysis.js";
import { simulateShadowDay } from "../shadowStrategies.js";
import { ASOF, decision, harness, llmOutput, NEXT, seedLiquidList, seedStock, type Harness } from "./harness.js";

const AAA = toTicker("AAA");
const BBB = toTicker("BBB");

function addBar(h: Harness, ticker: string, bar: Omit<DailyBar, "date" | "volume">): void {
    h.marketData.bars.get(toTicker(ticker))?.push({ date: NEXT, volume: 1_000_000, ...bar });
}

describe("virtual strategies", () => {
    let h: Harness;

    beforeEach(async () => {
        h = harness();
        seedStock(h, "AAA", { lastMove: 0.05, lastVolumeMultiple: 3 }); // up into the close: momentum candidate
        seedStock(h, "BBB", { lastMove: -0.02 }); // last month down: not a momentum candidate
        seedStock(h, "SPY");
        seedStock(h, "VT");
        await seedLiquidList(h, ["AAA", "BBB"]);
        h.llm.respondWith(() => llmOutput(decision("AAA")));
    });

    it("opens a portfolio per strategy and stores each strategy's orders for the next day", async () => {
        await runEveningAnalysis(h);

        for (const strategy of ["momentum", "random"] as const) {
            expect(await h.repos.shadow.getAccount(strategy)).toMatchObject({
                portfolio: { cash: 10_000_000, positions: [] },
                startDate: ASOF,
                startValue: 10_000_000,
            });
        }
        // 6% of $100,000 (90% over the 15 positions the test limits allow) at a limit of $105 × 1.01 = $106.05
        expect(await h.repos.shadow.pendingOrders("momentum", NEXT)).toMatchObject([
            { ticker: AAA, side: "buy", qty: 56, limitPrice: 10_605, stopLossPrice: 8_925, status: "pending" },
        ]);
    });

    it("leaves the real account alone when a virtual strategy fails", async () => {
        const saveOrders = h.repos.shadow.saveOrders.bind(h.repos.shadow);
        vi.spyOn(h.repos.shadow, "saveOrders").mockImplementation((strategy, ...rest) =>
            strategy === "momentum" ? Promise.reject(new Error("disk full")) : saveOrders(strategy, ...rest),
        );

        const result = await runEveningAnalysis(h);

        expect(result.status).toBe("succeeded");
        expect(await h.repos.proposals.list({ tradeDate: NEXT })).toHaveLength(1);
        expect(await h.repos.shadow.pendingOrders("momentum", NEXT)).toEqual([]);
        expect(await h.repos.shadow.pendingOrders("random", NEXT)).toHaveLength(1);
    });

    it("still runs the virtual strategies when the real one fails", async () => {
        h.llm.respondWith(() => "garbage");

        const result = await runEveningAnalysis(h);

        expect(result.status).toBe("failed");
        expect(await h.repos.shadow.pendingOrders("momentum", NEXT)).toHaveLength(1);
        // No real buys to swap tonight.
        expect(await h.repos.shadow.pendingOrders("random", NEXT)).toEqual([]);
    });

    it("swaps each of the real account's buys for a random stock from the same list", async () => {
        await runEveningAnalysis(h);

        const orders = await h.repos.shadow.pendingOrders("random", NEXT);
        expect(orders).toHaveLength(1);
        expect([AAA, BBB]).toContain(orders[0]?.ticker);
        expect(orders[0]).toMatchObject({ side: "buy", reasoning: "Random pick in place of AAA." });
        expect(h.llm.prompts).toHaveLength(1);
    });

    it("draws again when the random pick can't be bought", async () => {
        // $9,000 a share swinging 8% a day: the stop floor is 25%, so one share risks over 2% of $100,000.
        const pricey = ["CCC", "DDD", "EEE", "FFF", "GGG"];
        for (const symbol of pricey) {
            seedStock(h, symbol, { price: 9000, volume: 100_000 });
            const bars = h.marketData.bars.get(toTicker(symbol)) ?? [];
            bars.forEach((bar, index) => {
                const close = cents(index % 2 === 0 ? 900_000 : 828_000);
                Object.assign(bar, { open: close, high: close, low: close, close });
            });
        }
        await seedLiquidList(h, ["AAA", "BBB", ...pricey]);
        h.llm.respondWith(() => llmOutput(decision("AAA"), decision("BBB")));

        await runEveningAnalysis(h);

        const orders = await h.repos.shadow.pendingOrders("random", NEXT);
        expect(orders.map((shadowOrder) => shadowOrder.ticker).sort()).toEqual([AAA, BBB]);
    });

    it("picks the same stocks when the same evening runs again", async () => {
        await runEveningAnalysis(h);
        const again = harness();
        seedStock(again, "AAA", { lastMove: 0.05, lastVolumeMultiple: 3 });
        seedStock(again, "BBB", { lastMove: -0.02 });
        seedStock(again, "SPY");
        seedStock(again, "VT");
        await seedLiquidList(again, ["AAA", "BBB"]);
        again.llm.respondWith(() => llmOutput(decision("AAA")));

        await runEveningAnalysis(again);

        const ticker = async (harnessed: Harness) =>
            (await harnessed.repos.shadow.pendingOrders("random", NEXT)).map((shadowOrder) => shadowOrder.ticker);
        expect(await ticker(again)).toEqual(await ticker(h));
    });

    it("sells random picks that stalled, like the real account", async () => {
        seedStock(h, "OLD");
        seedStock(h, "NEW");
        const position = (ticker: string, openedOn: string) => ({
            ticker: toTicker(ticker),
            qty: 10,
            cost: 100_000,
            stopLossPrice: undefined,
            takeProfitPrice: undefined,
            openedOn: toTradingDate(openedOn),
            lastPrice: cents(10_000),
        });
        await h.repos.shadow.openAccount({
            strategy: "random",
            portfolio: {
                cash: cents(9_800_000),
                positions: [position("OLD", "2026-10-20"), position("NEW", "2026-10-30")],
            },
            startDate: ASOF,
            startValue: cents(10_000_000),
        });

        await runEveningAnalysis(h);

        const orders = await h.repos.shadow.pendingOrders("random", NEXT);
        expect(orders.filter((shadowOrder) => shadowOrder.side === "sell")).toMatchObject([
            { ticker: toTicker("OLD"), qty: 10 },
        ]);
    });

    it("simulates the next day once from its bars and reports each strategy", async () => {
        await runEveningAnalysis(h);
        addBar(h, "AAA", { open: cents(10_550), high: cents(10_800), low: cents(10_500), close: cents(10_700) });
        addBar(h, "BBB", { open: cents(9_800), high: cents(9_800), low: cents(9_000), close: cents(9_200) });
        h.clock.set("2026-11-03T21:20:00Z");

        const lines = await simulateShadowDay(h, NEXT);

        // Momentum: 56 AAA bought at $105.50, worth $107.00 at the close: +$84
        expect(lines).toContain("Momentum rule: $100,084.00 (+0.08% since start)");
        expect(await h.repos.shadow.fills("momentum")).toMatchObject([
            { ticker: AAA, side: "buy", qty: 56, price: 10_550, reason: "entry" },
        ]);
        expect(await h.repos.shadow.snapshots("momentum")).toEqual([{ date: NEXT, equity: 10_008_400 }]);

        expect(await simulateShadowDay(h, NEXT)).toEqual([]);
        expect(await h.repos.shadow.fills("momentum")).toHaveLength(1);
    });

    it("includes the virtual portfolios' holdings in the evening's data and sells them at the rebalance", async () => {
        // Friday evening: the next trading day starts a new week, so momentum rebalances.
        const friday = toTradingDate("2026-11-06");
        h.clock.set("2026-11-06T21:30:00Z");
        for (const symbol of ["AAA", "BBB", "SPY", "VT", "XYZ"]) {
            seedStock(h, symbol, { until: friday, lastMove: symbol === "AAA" ? 0.05 : 0 });
        }
        await h.repos.shadow.openAccount({
            strategy: "momentum",
            portfolio: {
                cash: cents(9_000_000),
                positions: [
                    {
                        ticker: toTicker("XYZ"),
                        qty: 100,
                        cost: 1_000_000,
                        stopLossPrice: undefined,
                        takeProfitPrice: undefined,
                        openedOn: ASOF,
                        lastPrice: cents(10_000),
                    },
                ],
            },
            startDate: ASOF,
            startValue: cents(10_000_000),
        });

        await runEveningAnalysis(h);

        expect(h.marketData.barRequests[0]).toContain("XYZ");
        // XYZ is not in the liquid list, so momentum sells it at the rebalance.
        const monday = toTradingDate("2026-11-09");
        expect(
            (await h.repos.shadow.pendingOrders("momentum", monday)).map((shadowOrder) => [
                shadowOrder.ticker,
                shadowOrder.side,
                shadowOrder.qty,
            ]),
        ).toEqual([
            ["XYZ", "sell", 100],
            ["AAA", "buy", 56],
        ]);
    });
});
