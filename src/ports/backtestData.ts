import type { DailyBar, IntradayBar, Ticker, TradingDate } from "../core/types.js";
import type { Adjustment } from "./marketData.js";

/** Historical bars for backtests, each fetched once. */
export interface BacktestData {
    /** Active and delisted US stocks. */
    tickers(): Promise<Ticker[]>;
    /** Raw by default; "split" for returns across splits; "all" adds dividends, for a total-return benchmark. */
    dailyBars(
        tickers: readonly Ticker[],
        from: TradingDate,
        to: TradingDate,
        adjustment?: Adjustment,
    ): Promise<Map<Ticker, DailyBar[]>>;
    /** The 09:30 five-minute bar of each ticker that traded then. */
    firstBars(date: TradingDate, tickers: readonly Ticker[], feed: "sip" | "iex"): Promise<Map<Ticker, IntradayBar>>;
    /** One-minute SIP bars from 09:35 to 16:00. */
    sessionBars(date: TradingDate, tickers: readonly Ticker[]): Promise<Map<Ticker, IntradayBar[]>>;
}
