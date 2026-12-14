# Next Open

[![CI](https://github.com/achref-thamri/next-open/actions/workflows/ci.yml/badge.svg)](https://github.com/achref-thamri/next-open/actions/workflows/ci.yml)

Can an LLM pick US stocks better than buying the whole market and holding it? Next Open tests that on a paper
account. Each evening an LLM suggests trades, code checks them against fixed risk rules, and the orders go in at the
next open. Real money only comes after it beats a buy-and-hold benchmark.

<p>
  <img src="docs/images/telegram-evening.png" width="400" alt="An evening summary in Telegram: the market view, a sell, a buy and a buy trimmed by the cash rule">
  <img src="docs/images/telegram-report.png" width="400" alt="A /report reply in Telegram: returns, drawdown, the go-live checklist and every strategy compared">
</p>

_Example messages on made-up data._

## The idea

The LLM suggests, the code decides. The model never places an order. Its answer is checked, sized into whole shares
and run through the risk rules twice: in the evening, and again against the live account at the open. Every prompt,
answer and order is stored, so `/why TICKER` can explain any trade.

```mermaid
flowchart LR
    D["Market data<br/>and news"] --> L["LLM<br/>suggests trades"]
    L --> R{"Risk rules<br/>(code)"}
    R -- "rejected" --> X["Dropped,<br/>reason stored"]
    R -- "ok or trimmed" --> T["Telegram"]
    T --> O["Orders at<br/>the next open"]
```

Results count after fees and estimated Danish tax, against other strategies that see the same data:

| Strategy              | Trades                                                                        |
| --------------------- | ----------------------------------------------------------------------------- |
| LLM, real account     | The model's daily decisions, placed on the Alpaca paper account               |
| Momentum (virtual)    | No LLM: the 5 best 3-month gainers still rising, rebalanced weekly            |
| Random pick (virtual) | A random stock from the same list for each real buy, same size and rules      |
| VT buy-and-hold       | The global stock ETF bought on day one and never sold (the benchmark to beat) |

The virtual ones are simulated from daily bars. Random pick buys as often as the real account and exits by the same
rules, so any difference comes from which stocks the LLM chose.

## Risk rules

| Rule           | Limit                                                                           |
| -------------- | ------------------------------------------------------------------------------- |
| Position size  | At most 20% of equity per stock                                                 |
| Risk per trade | A buy loses at most 2% of equity at its stop-loss; wider stop, smaller position |
| Positions      | At most 5 at once                                                               |
| Cash           | At least 10% of equity stays in cash                                            |
| Daily activity | At most 10 orders and 40% of equity traded per day                              |
| Daily loss     | Buying halts when equity falls 3% below the previous close; sells go on         |
| Entry price    | Buys at most 1% above the last close, so an overnight gap isn't chased          |
| Holding time   | A position held 10 days is sold unless it is up at least 3%                     |
| Instruments    | Long only, US common stocks, no margin, shorts, options or ETFs                 |

The limits are defaults in [`src/config/schema.ts`](src/config/schema.ts) and a settings file can change them.

### How a position ends

```mermaid
flowchart TD
    B["Bought at the open"] --> H["Held"]
    H --> T["Hits the take-profit"]
    H --> C["Closes below the stop"]
    H --> D["10 days, up less than 3%"]
    H --> L["LLM says sell"]
    H --> K["Crash hits the broker's backup stop"]
    T & C & D & L & K --> S["Sold"]
```

The stop is at least 3.5 times the stock's usual daily move (at most 25%), so normal swings don't hit it. It's checked
on the close, and the sell goes in at the next open. The broker keeps a backup stop twice as far away for a crash or
a day Next Open is down.

## What happens each day

```mermaid
flowchart LR
    L["07:00<br/>Liquid list<br/>(weekly)"] --> O["09:30<br/>Execute at open"]
    O --> E["close + 20 min<br/>End of day"]
    E --> A["close + 30 min<br/>Evening analysis"]
    A -- "proposals" --> O
```

Times are New York time and follow the broker's calendar, so holidays need no special code.

- Liquid list (weekly): US common stocks above $5, worth at least $2B, with $200M traded a day.
- Evening analysis: the LLM gets 40 stocks (current holdings, the strongest uptrends, and stocks in the news or
  moving unusually) with a year of prices, headlines and upcoming earnings dates.
- Execute at open: the risk rules run again on the live account, then the orders go out.
- End of day: equity, the benchmark and the virtual portfolios are recorded and a summary is sent.

A job that misses its start time is skipped and reported. It never runs late on old prices.

## On Telegram

| Command       | What it does                                                    |
| ------------- | --------------------------------------------------------------- |
| `/status`     | Account, positions, open orders and pending approvals           |
| `/report`     | Performance against the benchmark and the go-live checklist     |
| `/why TICKER` | The LLM's latest reasoning for a stock                          |
| `/stop`       | Halt trading and cancel open orders (stop-losses stay in place) |
| `/resume`     | Allow trading again                                             |
| `/golive`     | Confirm live trading, once the go-live rules pass               |

The commands also sit in Telegram's menu, visible only to the account's own chat.

Telegram also gets the evening proposals, the orders at the open, a daily summary and a Sunday report. The Sunday
report and `/report` score every LLM buy against the S&P 500 after 5 and 20 trading days, so you can tell whether the
picks are any good long before trades close. In live mode each order needs an Approve tap before 09:25.

## Running it

Needs Node 24. No Docker needed locally.

```sh
npm ci
npm run check                # format, lint, typecheck, unused code, tests
cp .env.example .env         # Alpaca paper, FMP and Finnhub (both free), Anthropic and Telegram keys
npm run dry-run -- --quick   # one evening analysis on real data, fake broker, no orders
npm run dev                  # the scheduler and Telegram
```

[Running and deploying](docs/operations.md) covers the settings, going live, the dry run, deployment and backups.

## Going live

It runs on an Alpaca paper account until the go-live rules pass: three months of paper results that beat the
benchmark after fees and tax, a drawdown at most 5 points worse, and no unexplained failures in the last 30 days.
No strategy has come close, so the search has stopped and the paper account runs until mid-February 2027
([ADR 0020](docs/adr/0020-stop-the-strategy-search.md)).

## What the backtest found

- Larger stocks and wider stops checked on the close turned a losing rule set into one that roughly keeps up with
  the market ([ADR 0014](docs/adr/0014-backtest-of-the-rules.md), [0015](docs/adr/0015-stop-loss-on-the-close.md)).
- The uptrend filter is real: the same rules on random stocks of the same volatility lose money. But since 2021 the
  whole system has a lower Sharpe than holding VT ([ADR 0017](docs/adr/0017-where-the-profit-comes-from.md)).
- Many ideas failed out of sample: market-trend filters, trailing stops, pullback entries, other hold times.
- Whether the LLM beats random picks from its own list can only be measured live, which the Random pick portfolio does.
  In its first month the LLM's buys trailed the rest of the same day's list by 1.5 to 4.5 points.
- Two day-trading and event strategies, with pass bars fixed before the run, lost to VT with dividends: the
  opening-range breakout and drift after a jump ([ADR 0018](docs/adr/0018-opening-range-breakout-fails.md),
  [0019](docs/adr/0019-drift-after-a-jump-fails.md)). `npm run backtest -- orb|drift` reruns them.

## Limits

- Paper money only. Paper fills are kinder than real ones, especially at the open.
- The backtest replaces the LLM with random picks, so it says nothing about the model itself.
- Delisted stocks are in the backtest, but the stock universe and the rules were still chosen with hindsight.
- Danish tax and currency costs are estimated, not taken from real statements.

## Reading the code

Five files that show how it works:

- [`src/app/runEveningAnalysis.ts`](src/app/runEveningAnalysis.ts): shortlist, LLM call, validation, sizing, risk
- [`src/core/risk/index.ts`](src/core/risk/index.ts): the risk rules, one file each
- [`src/app/executeAtOpen.ts`](src/app/executeAtOpen.ts): orders at the open, safe to rerun after a crash
- [`src/core/simulation.ts`](src/core/simulation.ts): the virtual portfolios, filled from daily bars
- [`src/compose.ts`](src/compose.ts): where adapters get wired to the use cases

And the three hardest decisions: [the LLM proposes, code decides](docs/adr/0002-the-llm-proposes-code-enforces-risk.md),
[missed jobs are never replayed](docs/adr/0006-missed-jobs-are-never-replayed.md) and
[the stop is checked on the close](docs/adr/0015-stop-loss-on-the-close.md).

## More

- [Architecture](docs/architecture.md): layers, jobs, a proposal's path, data, code layout, tech stack and tests
- [Running and deploying](docs/operations.md): settings, going live, scripts, the dry run, deployment and backups
- [Decision records](docs/adr/): why things are built the way they are

Not financial advice. This is a personal project, under the [MIT license](LICENSE).
