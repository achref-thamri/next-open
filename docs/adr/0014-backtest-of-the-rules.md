# 0014: Larger stocks and wider stops, from a backtest

Date: 2026-12-05

## Context

From the reset on 11 November to 4 December the account fell 3.7%, the same as VT. All seven closed trades ended at
their stop-loss and none at a take-profit. Three of them (AMZN, ELF, SN) were stopped on 20 November, when the S&P
500 fell 3.5% during the day, and the market rose 4.3% the next session. Most of the buys since the shortlist change
(ADR 0010) were mid caps trading $40M to $340M a day, often 20% to 30% above their 50-day average.

Three weeks and seven trades can't separate bad luck from bad rules. The model's choices can't be backtested (ADR
0003), but the rules around them can: the universe, stop and take-profit distances, the time limit and sizing.

## Method

- Daily SIP bars from Alpaca for January 2016 to 4 December 2026, for every US stock that traded at least $20M a
  day at some point: 3,473 stocks, 434 of them since delisted, so stocks that failed or were bought are in the test.
  A position in a stock that stops trading is cashed out at its last close.
- The model is replaced by random picks from the same uptrend list it sees: the 20 best 6-month returns among stocks
  above their 200-day average. Each variant runs with 20 random seeds and the median is reported, with the 10th and
  90th percentiles to show how much is luck.
- Everything else copies production: $2,900 start, whole shares, 5 positions of up to 20%, 10% cash, 2% risk per
  trade, buy limit 1% above the last close at the open, stop and take-profit from the last close, take-profit at
  twice the stop, the 10-day/3% time limit. Slippage is 0.1% a side; doubling it changes no conclusion.
- Settings were chosen on 2017 to 2020 and checked on 2021 to December 2026, which they had not seen. A variant
  counts only if it wins in both periods.

## Results

Median of 20 seeds, January 2017 to 4 December 2026, 0.1% slippage a side:

| Variant                          | Return a year | Max drawdown | Sharpe | Win rate |
| -------------------------------- | ------------- | ------------ | ------ | -------- |
| VT buy and hold                  | 11.7%         | 34%          | 0.73   |          |
| Current rules                    | 1.8%          | 58%          | 0.20   | 39%      |
| Stocks trading ≥ $200M a day     | 7.1%          | 43%          | 0.40   | 44%      |
| Same, stop floor 3.5 daily moves | 10.1%         | 40%          | 0.53   | 45%      |

- Larger stocks win in both periods (Sharpe 0.39 to 0.79 in 2017-2020, 0.05 to 0.50 since 2021) and at every floor
  from $50M up, with the best result at $200M in both. The win rate rises with the floor, from 43% to 51% in
  2017-2020: smaller momentum stocks gap through their stops more often.
- A 3.5-move stop floor keeps the Sharpe about level in 2017-2020 and lowers the drawdown in both periods (28% to
  24%, 40% to 32%).
- Rejected, because they lost out of sample: skipping stocks far above their 50-day average or after a 4% up day,
  not buying while the S&P 500 is below its 50- or 200-day average, selling everything in that case, breakeven and
  trailing stops, a 15-day maximum hold, no take-profit, and dropping the 10-day time limit. Ranking by 6-month
  return over volatility and buying pullbacks looked best on 2017-2020 and fell apart after.
- A stop that checks the close and sells at the next open did better again (13.2% a year, 35% drawdown, Sharpe
  0.65). It needs order changes, so it is a separate decision.

## Decision

- The universe floor is $200M traded a day (`minAvgDollarVolumeUsd`), up from $20M. Holdings below it stay in the
  shortlist and can still be sold.
- The stop floor is 3.5 typical daily moves (`MIN_STOP_DAILY_MOVES`), up from 2.5. The prompt asks for 3.5 to 5.

## Consequences

- About 600 of the roughly 1,800 liquid stocks pass, down from all of them. The momentum and patient portfolios use
  the same list, so the comparison stays fair.
- Wider stops mean smaller positions through the 2% risk rule, so the account holds a little more cash.
- Even with both changes the backtest only roughly matches VT. It doesn't beat it.
- The settings next to the chosen ones ($100M and $500M, 3 and 4 daily moves, with the close stop from ADR 0015)
  all beat the current rules in both periods, with a Sharpe of 0.73 to 1.10 in 2017-2020 and 0.36 to 0.75 since 2021. $200M with 3.5 moves was the best of them out of sample, so part of its result is luck: expect something
  nearer the middle of that range, a Sharpe around 0.5 since 2021, which is below VT's 0.72. 2026 has been a bad year for
  every variant (about -8% to -12% against VT's +7%), which fits the live losses.
- The test can't say anything about the model's own picks; the go-live gate still measures those. Market caps
  aren't available historically, so the backtest uses dollar volume alone, and old prices are split-adjusted, which
  makes the "one share fits a position" check approximate.
- The go-live clock keeps running (see ADR 0010).
