# 0019: Drift after an earnings-style jump fails its backtest

Date: 2026-12-14

## Context

After the breakout failed (ADR 0018), the second contestant holds for days instead of minutes, so costs and noise
matter less. Stocks that jump on earnings tend to keep drifting the same way for a while. Free plans have no
history of earnings dates, so the event is found from prices alone.

## Method

`npm run backtest -- drift`, rules fixed in `src/core/strategies/drift.ts` before the first run:

- Event: a close at least 5% above the day before, on 3x the 20-day average volume, in the top quarter of the
  day's range. Price at least $5 that day and $50M a day traded.
- Buy at the next open unless it opens more than 1% above the event close. Five positions of 18%, the biggest
  volume jump first.
- Sell at the next open after 10 sessions, or after a close 3 ATR below the entry.

Raw prices for the $5 floor, split-adjusted ones for returns and stops, 0.12% cost a side. VT includes dividends.
Same pass bar as ADR 0018.

## Results

| Period    | Drift: return a year / Sharpe / max drawdown | VT                 | Trades |
| --------- | -------------------------------------------- | ------------------ | ------ |
| 2016-2020 | 5.6% / 0.39 / 25%                            | 12.9% / 0.75 / 34% | 473    |
| 2021-2026 | -10.0% / -0.19 / 71%                         | 10.1% / 0.68 / 26% | 606    |

1,079 trades, 49.6% won, $2,900 to about $2,080. A coin flip on each trade, minus costs.

## Decision

Retired, not retuned.

## Consequences

The backtest reads split-adjusted and fully adjusted daily bars too, and VT's total return is the benchmark for
every strategy from now on. Three strategy families have now failed against VT on this account size: the LLM's
picks, trend rules (ADR 0014, 0017) and these two. The code was removed in #158; #148 has it.
