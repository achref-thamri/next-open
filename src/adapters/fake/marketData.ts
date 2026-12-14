import type { DailyBar, IntradayBar, Ticker, TradingDate } from "../../core/types.js";
import { HttpError } from "../../lib/errors.js";
import type { Adjustment, MarketData, TradableAsset } from "../../ports/marketData.js";
import { FailureInjector } from "./failures.js";

export class FakeMarketData implements MarketData {
    readonly failures = new FailureInjector();
    readonly assets: TradableAsset[] = [];
    readonly bars = new Map<Ticker, DailyBar[]>();
    readonly intradayBars = new Map<Ticker, IntradayBar[]>();
    /** Ticker lists of every getDailyBars call, for assertions. */
    readonly barRequests: Ticker[][] = [];

    async listTradableAssets(): Promise<TradableAsset[]> {
        await this.failures.check("listTradableAssets");
        return this.assets.map((asset) => ({ ...asset }));
    }

    async getDailyBars(
        tickers: readonly Ticker[],
        from: TradingDate,
        to: TradingDate,
        _adjustment?: Adjustment,
    ): Promise<Map<Ticker, DailyBar[]>> {
        await this.failures.check("getDailyBars");
        this.barRequests.push([...tickers]);
        // Like Alpaca: one symbol it has never heard of fails the whole request (B3SA3).
        const unknown = tickers.find(
            (ticker) => !this.bars.has(ticker) && !this.assets.some((asset) => asset.ticker === ticker),
        );
        if (unknown !== undefined) {
            const body = JSON.stringify({ message: `invalid symbol: ${unknown}` });
            throw new HttpError(`Alpaca GET /v2/stocks/bars: 400 invalid symbol: ${unknown}`, 400, body);
        }
        const result = new Map<Ticker, DailyBar[]>();
        for (const ticker of tickers) {
            const bars = (this.bars.get(ticker) ?? []).filter((bar) => bar.date >= from && bar.date <= to);
            if (bars.length > 0)
                result.set(
                    ticker,
                    bars.map((bar) => ({ ...bar })),
                );
        }
        return result;
    }

    async listHistoricalAssets(): Promise<TradableAsset[]> {
        await this.failures.check("listHistoricalAssets");
        return this.assets.map((asset) => ({ ...asset }));
    }

    async getIntradayBars(
        tickers: readonly Ticker[],
        from: Date,
        to: Date,
        _timeframe: "1Min" | "5Min",
        _feed: "sip" | "iex",
        _adjustment?: Adjustment,
    ): Promise<Map<Ticker, IntradayBar[]>> {
        await this.failures.check("getIntradayBars");
        const result = new Map<Ticker, IntradayBar[]>();
        for (const ticker of tickers) {
            const bars = (this.intradayBars.get(ticker) ?? []).filter((bar) => bar.time >= from && bar.time < to);
            if (bars.length > 0)
                result.set(
                    ticker,
                    bars.map((bar) => ({ ...bar })),
                );
        }
        return result;
    }
}
