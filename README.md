# Next Open

[![CI](https://github.com/achref-thamri/next-open/actions/workflows/ci.yml/badge.svg)](https://github.com/achref-thamri/next-open/actions/workflows/ci.yml)

Can an LLM pick US stocks better than buying the whole market and holding it? Next Open tests that with a paper
account. Every evening after the close it scans the market, asks an LLM what to trade, checks every proposal
against hard risk rules in code, and places limit orders at the next open. It only goes live after beating a
buy-and-hold benchmark under rules fixed before the first trade.

<p>
  <img src="docs/images/telegram-evening.png" width="400" alt="An evening summary in Telegram: the market view, a sell, a buy and a buy trimmed by the cash rule">
  <img src="docs/images/telegram-report.png" width="400" alt="A /report reply in Telegram: returns, drawdown, the go-live checklist and every strategy compared">
</p>

_Example messages on made-up data. Real results are under [Status](#status)._

## The idea

The LLM proposes and deterministic code decides what is allowed. The model never places an order itself: its answer
is validated, sized into whole shares and run through the risk rules, once in the evening and again against the live
account just before the open. Every prompt, answer, risk decision and order is stored, so any trade can be explained
later with `/why TICKER`.

Results only count after fees and estimated Danish tax, and only against strategies that see the same data on the
same days:

| Strategy                 | Trades                                                                        |
| ------------------------ | ----------------------------------------------------------------------------- |
| LLM, real account        | The model's daily decisions, placed on the Alpaca paper account               |
| Patient LLM (virtual)    | Same model and data, told to hold for weeks; at most 3 orders a day           |
| Momentum (virtual)       | No LLM: the 5 best 3-month gainers still rising, rebalanced weekly            |
| Close-stop LLM (virtual) | The real account's picks, but the stop-loss is only checked at the close      |
| Time-exit LLM (virtual)  | The real account's picks with the old intraday stop; sells after 28 days      |
| VT buy-and-hold          | The global stock ETF bought on day one and never sold (the benchmark to beat) |

The virtual portfolios are simulated from daily bars with the same order rules as the broker. The two exit-rule
portfolios copy the real account's decisions instead of asking the model again, so they cost nothing extra and any
difference comes from the exit rule alone.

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

A buy carries a stop-loss and a take-profit, both measured from the last close. The stop is at least 3.5 times the
stock's typical daily move (up to 25%), so ordinary swings don't trigger it, and it is checked against the close: a
holding that closes at or below it is sold at the next open. The broker holds a second stop twice as far away (at
most 50%) for a crash or a day the evening job doesn't run. The limits are defaults in
[`src/config/schema.ts`](src/config/schema.ts) and can be changed with a settings file.

## What happens each day

```mermaid
flowchart LR
    L["07:00<br/>Liquid list<br/>(weekly)"] --> O["09:30<br/>Execute at open"]
    O --> E["close + 20 min<br/>End of day"]
    E --> A["close + 30 min<br/>Evening analysis"]
    A -- "proposals" --> O
```

Times are New York time and follow the broker's calendar, so holidays and half days need no special code.

- **Liquid list**, weekly: every tradable US asset on Alpaca is cut down to listed common stocks above $5, with a
  market cap of at least $2B and $200M traded a day on average.
- **Evening analysis**: 40 stocks go to the LLM with the portfolio, a year of price data and headlines: the holdings,
  the strongest uptrends (best 6-month return while above the 200-day average) for half the rest, then stocks in the
  news and the day's unusual moves. Each stock also comes with the days left until its next earnings report, if one is
  due within three weeks. Its proposals are checked and sent to Telegram.
- **Execute at open**: the risk rules run again against the live account, then the orders go out.
- **End of day**: equity and the benchmark are recorded, the virtual portfolios are simulated, and a summary is sent.

A job that can't start on time is reported and skipped, never run late on old prices.

## On Telegram

| Command       | What it does                                                    |
| ------------- | --------------------------------------------------------------- |
| `/status`     | Account, positions, open orders and pending approvals           |
| `/report`     | Performance against the benchmark and the go-live checklist     |
| `/why TICKER` | The LLM's latest reasoning for a stock                          |
| `/stop`       | Halt trading and cancel open orders (stop-losses stay in place) |
| `/resume`     | Allow trading again                                             |
| `/golive`     | Confirm live trading, once the go-live rules pass               |

The same list shows up in Telegram's command menu next to the message box, so you don't have to remember them.
Nobody else who finds the account sees it.

Telegram also gets the evening proposals, the orders placed at the open, a daily summary and a Sunday report that
compares every strategy. The Sunday report and `/report` also score every LLM buy decision against the S&P 500 after
5 and 20 trading days, approved or not, which shows whether the picks are any good long before closed trades do. In
live mode each order needs an Approve tap before 09:25.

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

## Status

Paper trading on Alpaca since 30 October 2026. Filling the stock list within FMP's free quota took the first two weeks,
and the account was reset to $2,900 on 11 November. The first trades went in on 13 November. By the close on 4 December
it had placed 13 buys and 7 sells and was down 3.7%, level with the VT benchmark (also down 3.7%). Going live needs at
least three months of paper results that beat the benchmark after fees and tax, a drawdown no more than 5 points worse,
and no unexplained failures in the last 30 days.

## More

- [Architecture](docs/architecture.md): layers, jobs, a proposal's path, data, code layout, tech stack and tests
- [Running and deploying](docs/operations.md): settings, going live, scripts, the dry run, deployment and backups
- [Decision records](docs/adr/): why things are built the way they are

Not financial advice. This is a personal project, under the [MIT license](LICENSE).
