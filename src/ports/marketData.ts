import type { DailyBar, IntradayBar, Ticker, TradingDate } from "../core/types.js";

/** "all" adjusts past prices for later splits and dividends, "split" for splits only; "raw" is what traded. */
export type Adjustment = "all" | "split" | "raw";

export interface TradableAsset {
    ticker: Ticker;
    exchange: string;
    name: string;
}

/** Prices and the list of tradable US equities. */
export interface MarketData {
    /** Active, tradable US equities. */
    listTradableAssets(): Promise<TradableAsset[]>;
    /** Daily SIP bars per ticker in the inclusive range, oldest first. Tickers without bars are absent. */
    getDailyBars(
        tickers: readonly Ticker[],
        from: TradingDate,
        to: TradingDate,
        adjustment?: Adjustment,
    ): Promise<Map<Ticker, DailyBar[]>>;
    /** Active and delisted US stocks, funds left out. */
    listHistoricalAssets(): Promise<TradableAsset[]>;
    /** Intraday bars starting from `from` up to, not including, `to`, oldest first. */
    getIntradayBars(
        tickers: readonly Ticker[],
        from: Date,
        to: Date,
        timeframe: "1Min" | "5Min",
        feed: "sip" | "iex",
        adjustment?: Adjustment,
    ): Promise<Map<Ticker, IntradayBar[]>>;
}
