import { cents, type Cents } from "../money.js";
import type { DailyBar, IntradayBar, Ticker } from "../types.js";

/**
 * The 5-minute opening-range breakout on stocks in play, as published by Zarattini, Barbon and Aziz (2024).
 * Prices in cents.
 */
export const ORB_RULES = {
    minPrice: cents(500),
    minAvgVolume: 1_000_000,
    minAtr: 50,
    lookbackDays: 14,
    stocksInPlay: 20,
    minRelativeVolume: 1,
    stopAtrFraction: 0.1,
    riskPerTrade: 0.01,
    maxLeverage: 4,
} as const;

/** Fixed before the first backtest run. A strategy that fails it is retired, never retuned. */
export const ORB_PASS_BAR = {
    costPerSide: 0.0012,
    minTradesPerPeriod: 200,
    periods: [
        ["2016-01-01", "2020-12-31"],
        ["2021-01-01", "2026-12-31"],
    ],
} as const;

/** Simple mean of the last `days` true ranges, in cents. */
export function averageTrueRange(bars: readonly DailyBar[], days: number): number | undefined {
    if (bars.length < days + 1) return undefined;
    let total = 0;
    for (let index = bars.length - days; index < bars.length; index++) {
        const bar = bars[index];
        const previous = bars[index - 1];
        if (!bar || !previous) return undefined;
        total += Math.max(bar.high - bar.low, Math.abs(bar.high - previous.close), Math.abs(bar.low - previous.close));
    }
    return total / days;
}

/** The universe test for one stock: `history` ends the day before `openToday`. */
export function orbEligible(history: readonly DailyBar[], openToday: Cents): { atr: number } | undefined {
    if (openToday <= ORB_RULES.minPrice) return undefined;
    const recent = history.slice(-ORB_RULES.lookbackDays);
    if (recent.length < ORB_RULES.lookbackDays) return undefined;
    const avgVolume = recent.reduce((sum, bar) => sum + bar.volume, 0) / recent.length;
    if (avgVolume < ORB_RULES.minAvgVolume) return undefined;
    const atr = averageTrueRange(history, ORB_RULES.lookbackDays);
    if (atr === undefined || atr <= ORB_RULES.minAtr) return undefined;
    return { atr };
}

export interface OpeningRow {
    ticker: Ticker;
    firstBar: IntradayBar;
    /** Average volume of the same 09:30 bar over the previous 14 sessions. */
    avgFirstBarVolume: number;
}

/** The stocks with the highest relative volume in the first bar, at least 100%, best first. */
export function selectStocksInPlay(rows: readonly OpeningRow[]): Ticker[] {
    return rows
        .filter((row) => row.avgFirstBarVolume > 0)
        .map((row) => ({ ticker: row.ticker, relative: row.firstBar.volume / row.avgFirstBarVolume }))
        .filter((row) => row.relative >= ORB_RULES.minRelativeVolume)
        .sort((a, b) => b.relative - a.relative || (a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0))
        .slice(0, ORB_RULES.stocksInPlay)
        .map((row) => row.ticker);
}
