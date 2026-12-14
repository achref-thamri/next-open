import { cents, type Cents } from "../money.js";
import type { DailyBar } from "../types.js";
import { averageTrueRange } from "./orb.js";

/**
 * Drift after an earnings-style jump: a big gap up on heavy volume that holds into the close, bought at the next
 * open and held 10 trading days. Prices in cents, from split-adjusted bars except the raw close for the price floor.
 */
export const DRIFT_RULES = {
    minPrice: cents(500),
    minAvgDollarVolume: 50_000_000,
    averageDays: 20,
    minGain: 0.05,
    minVolumeRatio: 3,
    minCloseInRange: 0.75,
    atrDays: 14,
    stopAtrMultiple: 3,
    holdDays: 10,
    positions: 5,
    weight: 0.18,
    maxEntryGap: 0.01,
} as const;

/** Fixed before the first backtest run. A strategy that fails it is retired, never retuned. */
export const DRIFT_PASS_BAR = {
    costPerSide: 0.0012,
    minTradesPerPeriod: 200,
    periods: [
        ["2016-01-01", "2020-12-31"],
        ["2021-01-01", "2026-12-31"],
    ],
} as const;

/** The event test for the last bar of `bars` (split-adjusted, oldest first). */
export function driftSignal(
    bars: readonly DailyBar[],
    rawClose: Cents,
): { volumeRatio: number; atr: number } | undefined {
    const event = bars.at(-1);
    const before = bars.slice(-DRIFT_RULES.averageDays - 1, -1);
    const previous = before.at(-1);
    if (!event || !previous || before.length < DRIFT_RULES.averageDays) return undefined;
    if (rawClose < DRIFT_RULES.minPrice) return undefined;

    const avgVolume = before.reduce((sum, bar) => sum + bar.volume, 0) / before.length;
    const avgDollarVolume = before.reduce((sum, bar) => sum + (bar.close / 100) * bar.volume, 0) / before.length;
    if (avgVolume <= 0 || avgDollarVolume < DRIFT_RULES.minAvgDollarVolume) return undefined;

    const gain = event.close / previous.close - 1;
    const volumeRatio = event.volume / avgVolume;
    const range = event.high - event.low;
    const closeInRange = range > 0 ? (event.close - event.low) / range : 0;
    if (gain < DRIFT_RULES.minGain || volumeRatio < DRIFT_RULES.minVolumeRatio) return undefined;
    if (closeInRange < DRIFT_RULES.minCloseInRange) return undefined;

    const atr = averageTrueRange(bars, DRIFT_RULES.atrDays);
    return atr === undefined ? undefined : { volumeRatio, atr };
}
