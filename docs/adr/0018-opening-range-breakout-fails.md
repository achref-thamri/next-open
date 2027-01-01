# 0018: The opening-range breakout fails its backtest

Date: 2026-12-14

## Context

The LLM's buys did worse than random picks from its own shortlist, and ADR 0017 found no swing rule that beats VT.
Next Open becomes a lab: a strategy has to pass a backtest with a pass bar fixed before its first run, then paper,
before it trades the account. The first contestant was the 5-minute opening-range breakout on stocks in play
(Zarattini, Barbon and Aziz, 2024), which reported over 1,600% net from 2016 to 2023.

## Method

`npm run backtest -- orb`, with the rules as published: price above $5, 1M shares a day, ATR above $0.50, the 20
highest relative volumes in the 09:30 bar, a stop order at that bar's high or low, a stop at 10% of ATR, out at the
close, 1% risk and at most 4x equity. Raw Alpaca SIP minute bars, $2,900 start, whole shares, 0.12% cost a side.
When entry and stop fall in the same minute the trade counts as stopped out.

Pass bar: Sharpe at least VT's and a higher return in 2016-2020 and 2021-2026, 200 trades in each.

## Results

The full run was stopped in January 2018, with the account at $111 from $2,900. January 2024 alone: 322 trades,
5% of longs and 8% of shorts won, and the account dropped as much as 22% within the month.

Checked by hand against minute bars, the trades follow the rules. Two things sink them:

- The stop is 10% of a day's range. On many stocks in play the first minute after the breakout moves further than
  that both ways, so entry and stop land in the same bar.
- A round trip costs 0.24%, more than the stop distance on large stocks (0.18% on ISRG).

The paper's result needs fills at the stop price and almost no costs. An independent replication on index CFDs
found the same: the gross edge is there, the net one isn't.

## Decision

Retired. It isn't rerun with wider stops or lower costs: that would be fitting the rules to the result.

## Consequences

Nothing changes in the scheduled jobs. The backtest code was removed in #158, after the search stopped
([ADR 0020](0020-stop-the-strategy-search.md)); #147 has it.
