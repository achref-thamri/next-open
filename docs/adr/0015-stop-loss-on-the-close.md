# 0015: The stop-loss is checked on the close

Date: 2026-12-05

## Context

The stop-loss was a stop order at the broker, so any dip during the day sold the position. On 20 November the S&P
500 fell 3.5% during the day and AMZN, ELF and SN were all stopped out; the market rose 4.3% the next session, and by
4 December ELF and SN were 10% and 14% above their buy prices. The `claude_close_stop` portfolio, which copies the
real account's trades but checks the stop on the close, was 0.4% up from 16 November to 4 December while the real
account was 2.7% down.

The backtest from [ADR 0014](0014-backtest-of-the-rules.md) (larger stocks, 3.5-move stop floor, January 2017 to
4 December 2026, median of 20 seeds) gives:

| Stop                                           | Return a year | Max drawdown | Sharpe |
| ---------------------------------------------- | ------------- | ------------ | ------ |
| Stop order at the broker                       | 10.1%         | 40%          | 0.53   |
| Checked on the close, sold at the next open    | 13.2%         | 35%          | 0.65   |
| Same, plus a broker stop at twice the distance | 14.4%         | 37%          | 0.68   |
| VT buy and hold                                | 11.7%         | 34%          | 0.73   |

The sells use the usual day limit 1% below the previous close, so a stock that gaps further down is sold a day later
or not at all until it recovers; the backtest includes that. With the 3.5-move floor the close check beat the broker
stop in 9 of the 10 years (2023 was the exception). With the old 2.5-move floor it made no difference in 2017-2020,
so it depends on the wider floor. The unlucky seeds improve too: the 10th percentile is 6.9% a year, against 4.6%
with the broker stop.

## Decision

- The evening job turns a holding into a sell when its close is at or below its stop-loss: the previous close times
  one minus the stop distance of the latest buy proposal placed since the position opened.
- The bracket's stop leg at the broker sits twice as far from the previous close (`backstopPct`, at most 50%). It
  only fires on a crash, or if the evening job doesn't run, so a position is never left without a stop.
- The take-profit leg is unchanged.
- The Telegram proposal shows both prices, and the prompt tells the model the stop is checked on the close.

## Consequences

- A stock that falls through its stop late in the day is sold the next morning, which can be lower or higher than
  the close.
- Losses past the stop can be larger than before, up to the broker stop, so the 2% risk per trade is a target, not a
  cap. The backtest's drawdown still fell.
- `claude_time_exit` kept the old stop at the broker to compare against the previous rule, until #145 removed it.
- Positions bought before this change keep their old stop legs until they are sold; the close check applies to them
  as well.
- The go-live clock keeps running (see ADR 0010).
