# 0017: Where the backtest's profit comes from

Date: 2026-12-08

## Context

The rules from ADR 0014 and 0015 backtest at about 13% a year since 2021 but a lower Sharpe than holding VT. Every
exit change tried since then failed out of sample. Before trying more, we wanted to know what the profit is made of.

## Method

The ADR 0014 backtest with today's live rules: $200M a day volume, stop at least 3.5 daily moves checked on the
close, broker backstop twice as far, take-profit at twice the stop, the 10-day/3% rule. Random picks from the top 20
uptrends stand in for the model, 20 seeds, 0.1% slippage a side. Each test had its pass bar set before it ran, and
had to hold in both 2017-2020 and 2021-2026.

## Results

How trades ended, 2021-2026:

| Ended by          | Share of trades | Average return                 |
| ----------------- | --------------- | ------------------------------ |
| Take-profit       | 17%             | +34%                           |
| Stop on the close | 17%             | -17%                           |
| 10-day rule       | 64%             | -2.1% (was -0.7% in 2017-2020) |

The same rules with other picks, 2021-2026:

| Picks                                          | Return a year | Max drawdown | Sharpe |
| ---------------------------------------------- | ------------- | ------------ | ------ |
| VT buy and hold                                | 10.8%         | 26%          | 0.72   |
| Top 20 uptrends (live)                         | 13.3%         | 34%          | 0.60   |
| Random, any eligible stock                     | 7.7%          | 32%          | 0.48   |
| Random, same volatility and beta, not uptrends | -1.2%         | 39%          | 0.06   |

- Over a plain 5 or 10 days the uptrend list barely beats the average stock (+0.08% and +0.30%, inside the noise).
  Inside the rules it does much better than stocks of the same volatility: the trend filter keeps out volatile
  stocks that fall, rather than finding winners.
- Picking only from the top 10 did better since 2021 (Sharpe 0.74) but worse in 2017-2020 (0.81 against 0.92), so
  it failed its bar.

## Decision

No rule change. The trend filter stays, and so do the exits. Whether the model adds anything over random picks from
its own list can't be backtested: at about 150 live decisions, compare its picks with random picks from the stored
shortlists. If it doesn't beat them, and a rule-based picker doesn't beat VT going forward, holding VT is the honest
alternative.
