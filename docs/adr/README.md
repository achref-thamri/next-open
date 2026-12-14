# Architecture decision records

Short records of decisions that shape the code: the context, what was decided, and what it costs.

| #                                                   | Decision                                                   |
| --------------------------------------------------- | ---------------------------------------------------------- |
| [0001](0001-ports-and-adapters.md)                  | Ports and adapters in a single service                     |
| [0002](0002-the-llm-proposes-code-enforces-risk.md) | The LLM proposes, code enforces risk                       |
| [0003](0003-forward-testing-only.md)                | Forward testing on paper, no backtests of the LLM strategy |
| [0004](0004-own-liquid-universe-from-sip-bars.md)   | Own liquid universe from SIP bars, not a movers screener   |
| [0005](0005-daily-cadence-with-limit-brackets.md)   | Once a day, limit bracket orders at the open               |
| [0006](0006-missed-jobs-are-never-replayed.md)      | Missed jobs are alerted, never replayed                    |
| [0007](0007-sqlite-and-typed-fetch-clients.md)      | SQLite and typed fetch clients instead of vendor SDKs      |
| [0008](0008-virtual-portfolios-for-comparison.md)   | Virtual portfolios to compare strategies                   |
| [0009](0009-sized-for-a-small-account.md)           | Sized for a small account                                  |
| [0010](0010-trend-in-the-shortlist.md)              | Uptrends in the shortlist, a year of data per stock        |
| [0011](0011-stops-and-size-from-volatility.md)      | Stops and position size from volatility                    |
| [0012](0012-earnings-dates-in-the-prompt.md)        | Earnings dates in the prompt                               |
| [0013](0013-short-term-holding.md)                  | Short-term holding with a time limit                       |
| [0014](0014-backtest-of-the-rules.md)               | Larger stocks and wider stops, from a backtest             |
| [0015](0015-stop-loss-on-the-close.md)              | The stop-loss is checked on the close                      |
| [0016](0016-sells-move-the-take-profit.md)          | Sells move the bracket's take-profit                       |
| [0017](0017-where-the-profit-comes-from.md)         | Where the backtest's profit comes from                     |
| [0018](0018-opening-range-breakout-fails.md)        | The opening-range breakout fails its backtest              |
| [0019](0019-drift-after-a-jump-fails.md)            | Drift after an earnings-style jump fails its backtest      |
| [0020](0020-stop-the-strategy-search.md)            | Stop searching for a strategy that beats VT                |
