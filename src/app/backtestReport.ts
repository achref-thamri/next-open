import type { PeriodStats } from "../core/backtestSummary.js";
import { percent } from "../core/format.js";
import { cents, formatCents } from "../core/money.js";
import type { OrbTrade } from "../core/strategies/orb.js";
import type { TradingDate } from "../core/types.js";

export interface BacktestReport {
    name: string;
    strategy: readonly PeriodStats[];
    benchmark: readonly PeriodStats[];
    trades: readonly (OrbTrade & { date: TradingDate })[];
    verdict: { pass: boolean; reasons: readonly string[] };
}

/** The per-period table against the benchmark, long and short apart, then PASS or FAIL. */
export function formatReport(report: BacktestReport): string {
    const lines = [`Backtest: ${report.name}`, ""];
    report.strategy.forEach((own, index) => {
        const other = report.benchmark[index];
        lines.push(`${own.from} to ${own.to}`);
        lines.push(`  strategy   ${row(own)}  ${own.trades} trades`);
        if (other) lines.push(`  benchmark  ${row(other)}`);
    });
    lines.push("");
    for (const side of ["long", "short"] as const) {
        const trades = report.trades.filter((trade) => trade.side === side);
        const pnl = cents(trades.reduce((sum, trade) => sum + trade.pnl, 0));
        const wins = trades.filter((trade) => trade.pnl > 0).length;
        const winRate = trades.length > 0 ? percent(wins / trades.length) : "n/a";
        lines.push(`${side.padEnd(5)}  ${trades.length} trades, ${formatCents(pnl)} total, ${winRate} won`);
    }
    lines.push("", report.verdict.pass ? "PASS" : "FAIL", ...report.verdict.reasons.map((reason) => `  ${reason}`));
    return lines.join("\n");
}

function row(stats: PeriodStats): string {
    const sharpe = stats.sharpe === undefined ? "n/a" : stats.sharpe.toFixed(2);
    return `${percent(stats.annualReturn).padStart(7)} a year, Sharpe ${sharpe.padStart(5)}, max drawdown ${percent(stats.maxDrawdown)}`;
}
