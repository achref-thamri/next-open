import { percent } from "./format.js";
import { maxDrawdown, sharpeRatio } from "./metrics.js";
import { daysBetween, toTradingDate, type TradingDate } from "./types.js";

export interface PeriodStats {
    from: TradingDate;
    to: TradingDate;
    annualReturn: number;
    sharpe: number | undefined;
    maxDrawdown: number;
    trades: number;
}

/** Stats for the part of an equity curve between `from` and `to`, both inclusive. */
export function periodStats(
    curve: readonly { date: TradingDate; equity: number }[],
    tradeDates: readonly TradingDate[],
    from: string,
    to: string,
): PeriodStats {
    const inside = (date: TradingDate) => date >= from && date <= to;
    const slice = curve.filter((point) => inside(point.date));
    const values = slice.map((point) => point.equity);
    const first = slice[0];
    const last = slice.at(-1);
    const days = first && last ? daysBetween(first.date, last.date) : 0;
    return {
        from: first?.date ?? toTradingDate(from),
        to: last?.date ?? toTradingDate(to),
        annualReturn:
            first && last && days > 0 && first.equity > 0 ? (last.equity / first.equity) ** (365.25 / days) - 1 : 0,
        sharpe: sharpeRatio(values),
        maxDrawdown: maxDrawdown(values),
        trades: tradeDates.filter(inside).length,
    };
}

/** The pass bar: enough trades, and a Sharpe at least and a return above the benchmark's, in every period. */
export function passesBar(
    strategy: readonly PeriodStats[],
    benchmark: readonly PeriodStats[],
    minTrades: number,
): { pass: boolean; reasons: string[] } {
    const reasons: string[] = [];
    strategy.forEach((own, index) => {
        const other = benchmark[index];
        const period = `${own.from} to ${own.to}`;
        if (own.trades < minTrades) reasons.push(`${period}: ${own.trades} trades, need ${minTrades}`);
        if (!other) return;
        if ((own.sharpe ?? -Infinity) < (other.sharpe ?? Infinity)) {
            reasons.push(`${period}: Sharpe ${fixed(own.sharpe)} below the benchmark's ${fixed(other.sharpe)}`);
        }
        if (own.annualReturn <= other.annualReturn) {
            reasons.push(
                `${period}: ${percent(own.annualReturn)} a year, not above the benchmark's ${percent(other.annualReturn)}`,
            );
        }
    });
    return { pass: reasons.length === 0, reasons };
}

function fixed(value: number | undefined): string {
    return value === undefined ? "n/a" : value.toFixed(2);
}
