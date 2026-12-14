import { describe, expect, it } from "vitest";
import { cents } from "../../../core/money.js";
import { toTicker, toTradingDate, type IntradayBar, type Ticker } from "../../../core/types.js";
import { FakeMarketData } from "../../fake/marketData.js";
import { SqliteBacktestCache } from "../backtestCache.js";
import { openDatabase } from "../db.js";

class CountingMarketData extends FakeMarketData {
    readonly intradayRequests: Ticker[][] = [];
    readonly adjustments: (string | undefined)[] = [];

    override getIntradayBars(...args: Parameters<FakeMarketData["getIntradayBars"]>) {
        this.intradayRequests.push([...args[0]]);
        this.adjustments.push(args[5]);
        return super.getIntradayBars(...args);
    }

    override getDailyBars(...args: Parameters<FakeMarketData["getDailyBars"]>) {
        this.adjustments.push(args[3]);
        return super.getDailyBars(...args);
    }
}

const date = toTradingDate("2024-01-03");
const [AAA, BBB, CCC] = ["AAA", "BBB", "CCC"].map(toTicker) as [Ticker, Ticker, Ticker];

function bar(iso: string, volume: number): IntradayBar {
    const price = cents(1000);
    return { time: new Date(iso), open: price, high: price, low: price, close: price, volume };
}

function setup() {
    const source = new CountingMarketData();
    source.intradayBars.set(AAA, [bar("2024-01-03T14:30:00Z", 500), bar("2024-01-03T14:35:00Z", 7)]);
    source.intradayBars.set(BBB, [bar("2024-01-03T14:30:00Z", 900)]);
    return { source, cache: new SqliteBacktestCache(openDatabase(":memory:"), source) };
}

describe("SqliteBacktestCache", () => {
    it("serves a repeated first-bar request from the cache", async () => {
        const { source, cache } = setup();

        const first = await cache.firstBars(date, [AAA, BBB], "sip");
        const second = await cache.firstBars(date, [AAA, BBB], "sip");

        expect(second).toEqual(first);
        expect(first.get(AAA)?.volume).toBe(500);
        expect(source.intradayRequests).toHaveLength(1);
    });

    it("remembers a ticker that had no bar", async () => {
        const { source, cache } = setup();

        await cache.firstBars(date, [CCC], "sip");
        const again = await cache.firstBars(date, [CCC], "sip");

        expect(again.size).toBe(0);
        expect(source.intradayRequests).toHaveLength(1);
    });

    it("fetches only the tickers it doesn't have", async () => {
        const { source, cache } = setup();

        await cache.firstBars(date, [AAA, BBB], "sip");
        await cache.firstBars(date, [AAA, BBB, CCC], "sip");

        expect(source.intradayRequests[1]).toEqual([CCC]);
    });

    it("keeps feeds apart", async () => {
        const { source, cache } = setup();

        await cache.firstBars(date, [AAA], "sip");
        await cache.firstBars(date, [AAA], "iex");

        expect(source.intradayRequests).toHaveLength(2);
    });

    it("caches session bars from 09:35", async () => {
        const { source, cache } = setup();

        const bars = await cache.sessionBars(date, [AAA, CCC]);
        await cache.sessionBars(date, [AAA, CCC]);

        expect(bars.get(AAA)?.map((item) => item.volume)).toEqual([7]);
        expect(bars.has(CCC)).toBe(false);
        expect(source.intradayRequests).toHaveLength(1);
    });

    it("caches daily bars per ticker and range", async () => {
        const { source, cache } = setup();
        source.bars.set(AAA, [{ date, open: cents(1), high: cents(2), low: cents(1), close: cents(2), volume: 5 }]);

        await cache.dailyBars([AAA], date, date);
        const again = await cache.dailyBars([AAA], date, date);

        expect(again.get(AAA)).toHaveLength(1);
        expect(source.barRequests).toHaveLength(1);
    });

    it("asks for raw prices, so thresholds see what traded that day", async () => {
        const { source, cache } = setup();
        source.bars.set(AAA, []);

        await cache.dailyBars([AAA], date, date);
        await cache.firstBars(date, [AAA], "sip");
        await cache.sessionBars(date, [AAA]);

        expect(source.adjustments).toEqual(["raw", "raw", "raw"]);
    });

    it("lists the tickers once and serves them sorted from then on", async () => {
        const { source, cache } = setup();
        source.assets.push({ ticker: BBB, exchange: "NYSE", name: "B" }, { ticker: AAA, exchange: "OTC", name: "A" });

        expect(await cache.tickers()).toEqual([AAA, BBB]);
        source.assets.length = 0;
        expect(await cache.tickers()).toEqual([AAA, BBB]);
    });

    it("keeps raw, split-adjusted and fully adjusted daily bars apart", async () => {
        const { source, cache } = setup();
        source.bars.set(AAA, [{ date, open: cents(1), high: cents(2), low: cents(1), close: cents(2), volume: 5 }]);

        await cache.dailyBars([AAA], date, date);
        await cache.dailyBars([AAA], date, date, "split");
        await cache.dailyBars([AAA], date, date, "split");
        await cache.dailyBars([AAA], date, date, "all");

        expect(source.adjustments).toEqual(["raw", "split", "all"]);
    });
});
