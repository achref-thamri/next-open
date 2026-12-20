# Architecture

One long-running Node process. The trading logic doesn't know which broker, LLM or database it talks to, so any of
them can be swapped without touching it.

## Layers

```mermaid
flowchart LR
    M["main.ts / compose.ts<br/>wires it together"] --> A["app<br/>one file per job"]
    A --> C["core<br/>pure logic, no I/O"]
    A --> P["ports<br/>interfaces"]
    AD["adapters<br/>Alpaca, FMP, Finnhub,<br/>Anthropic, Telegram, SQLite"] -. implement .-> P
    M --> AD
```

| Layer       | Folder                          | Rules                                                                                                                                                                                       |
| ----------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core        | `src/core`                      | Pure functions and types. No I/O, no system clock, no network. Risk checks, sizing, universe filters, metrics, Danish tax, portfolio simulation, the momentum and opening-range strategies. |
| Ports       | `src/ports`                     | Interfaces for everything outside the process: broker, market data, news, fundamentals, LLM, notifier, clock, repositories.                                                                 |
| Adapters    | `src/adapters`                  | One folder per vendor (Alpaca, FMP, Finnhub, Anthropic, Telegram, SQLite). The only code that knows a vendor's API. `fake/` holds in-memory versions of every port.                         |
| Use cases   | `src/app`                       | One file per job or command. Orchestrate core logic through ports; receive all dependencies as one `AppDeps` object.                                                                        |
| Composition | `src/compose.ts`, `src/main.ts` | Read config, build adapters, inject them, start the scheduler and Telegram.                                                                                                                 |

Imports only point inward: `core` imports nothing but config types, `ports` nothing but `core`, and `app` never
imports an adapter. ESLint enforces this outside tests. Another broker or database is a new adapter plus one line in
`compose.ts`.

## Code layout

```
src/
  main.ts, compose.ts   composition root: config → adapters → use cases → scheduler + Telegram
  backtest.ts           backtest command; bars cached in data/backtest-cache.db
  config/               zod schema for env and limits; fails fast on bad config
  core/                 pure domain: risk/, universe/, strategies/, sizing, metrics, tax, simulation, backtestSummary
  ports/                broker, marketData, backtestData, news, fundamentals, llm, notifier, clock, repositories
  adapters/             alpaca/, fmp/, finnhub/, anthropic/, telegram/, sqlite/ (+ migrations), fake/
  app/                  one use case per file
  scheduler/            job timing, catch-up windows, missed-job alerts
  lib/                  logging, retry, errors, HTTP
```

## Jobs and scheduling

The scheduler (`src/scheduler`) checks once a minute which jobs are due. Trading-day jobs take their times from the
broker calendar, so holidays and half days need no special code.

| Job                 | When (New York)     | Window | Does                                                                                    |
| ------------------- | ------------------- | ------ | --------------------------------------------------------------------------------------- |
| `backup`            | 02:00               | 6 h    | SQLite online backup, 14 days kept                                                      |
| `liquid_list`       | 07:00               | 12 h   | Weekly list of liquid common stocks; continues daily while FMP profiles fill            |
| `approval_reminder` | 06:00, trading days | 1 h    | Reminds about pending proposals (live mode)                                             |
| `execute_at_open`   | session open        | 15 min | Re-checks risk against the live account, places orders                                  |
| `end_of_day`        | close + 20 min      | 1 h    | Equity and benchmark snapshot, virtual portfolios, daily loss check, summary            |
| `evening_analysis`  | close + 30 min      | 90 min | Candidates, earnings dates, Claude decision, validation, sizing, risk checks, proposals |
| `weekly_report`     | Sunday 10:00        | 12 h   | Performance against the benchmark and the go-live gate                                  |

Each job runs at most once a day, and the run record survives restarts. A job that can't start inside its window is
marked missed and alerted, never run late ([ADR 0006](adr/0006-missed-jobs-are-never-replayed.md)). Jobs run one at a
time, in the background, so the scheduler tick and health check keep going.

## A proposal's path

```mermaid
sequenceDiagram
    participant S as Scheduler
    participant E as runEveningAnalysis
    participant C as Claude
    participant R as core/risk
    participant T as Telegram
    participant X as executeAtOpen
    participant B as Alpaca
    S->>E: close + 30 min
    E->>B: sync account and positions
    E->>C: portfolio, candidates, news (as data), recent outcomes
    C-->>E: decisions (JSON)
    E->>E: zod validation, sizing to whole shares
    E->>R: risk checks
    R-->>E: accept / trim / reject, with reasons
    E->>T: proposals (auto-approved in paper mode)
    S->>X: session open
    X->>B: sync again
    X->>R: risk checks against the live account
    X->>B: bracket limit orders, client_order_id = proposal id
```

If the model's answer doesn't validate, there are no trades that day and an alert goes out. Every call's prompt,
answer, model, tokens and cost are stored, which is what `/why TICKER` reads.

### Proposal statuses

```mermaid
stateDiagram-v2
    [*] --> pending: evening analysis
    pending --> approved: Approve tap (automatic on paper)
    pending --> rejected: Reject tap
    pending --> expired: not approved by the open
    approved --> executed: order placed
    approved --> rejected: fails the risk rules at the open
```

## Risk checks

`src/core/risk` has one file per rule, run in order by `runRiskChecks`. Each returns accept, trim (with a new size)
or reject, and the reason is stored and shown in Telegram.

1. Halted: after a manual `/stop`, reject every order; after the daily loss stop, reject buys and let sells through.
2. Long only: no short positions.
3. Universe: the ticker must still pass the filters.
4. Max position size (20% of equity): trim.
5. Risk per trade (2% of equity lost at the stop-loss): trim buys, so a wide stop means a smaller position.
6. Max positions (5): reject new buys unless a sell frees a slot.
7. Min cash (10%): trim buys.
8. Daily caps (10 orders, 40% of equity traded).
9. Daily loss (−3% against the previous close): reject buys, halt and alert. Sells still go through, since they
   only lower the money at risk.

Limits come from `src/config/schema.ts` and are checked at startup. The defaults suit an account of about $3,000
([ADR 0009](adr/0009-sized-for-a-small-account.md)).

Before the rules run, the evening also:

- widens a buy's stop-loss to at least 3.5 typical daily moves, at most 25% (the decisions table keeps the model's value)
- turns a holding into a sell if it was bought 10+ days ago and is up less than 3% ([ADR 0013](adr/0013-short-term-holding.md))
- turns a holding into a sell if it closed at or below its stop-loss ([ADR 0015](adr/0015-stop-loss-on-the-close.md))
- drops stocks where one share costs more than a full position
- takes any reserved cash (`reservedCashUsd`) off the account before sizing

## Data

SQLite (better-sqlite3) with versioned migrations (`PRAGMA user_version`, `src/adapters/sqlite/migrations`).

| Area                | Tables                                                                   |
| ------------------- | ------------------------------------------------------------------------ |
| Audit trail         | `runs`, `candidates`, `llm_calls`, `decisions`, `proposals`              |
| Trading             | `orders`, `fills`, `equity_snapshots`, `settings`                        |
| Universe cache      | `profiles`, `liquid_lists`, `api_usage`                                  |
| Strategy comparison | `shadow_portfolios`, `shadow_orders`, `shadow_fills`, `shadow_snapshots` |

The broker is the truth for positions and cash. The database records what Next Open meant to do and why.

## Strategy comparison

The virtual portfolios start with the same money and see the same data as the real account. The README has the
list. In code they are `momentum`, `random` and the VT benchmark.
A portfolio added later is reported from its own first day.

`core/simulation.ts` fills their orders from the next day's bars: a limit against the open, the stop before the
target if both are hit the same day, and gaps. The reports compare all of them after fees and estimated Danish tax.

## Failure handling

- Calls to outside services retry with backoff (`lib/retry.ts`). If they keep failing, the job fails and alerts.
- Free-tier quotas are counted per day (`api_usage`). Hitting one pauses the job until the next day.
- Each order's `client_order_id` comes from the proposal id, so a retry or restart can't place it twice.
- At the open, one failed order doesn't stop the others. After a timeout the order is looked up by that id, since it
  may have reached the broker anyway.
- A sell moves the take-profit to the sell price, so the stop-loss stays until the shares are gone
  ([ADR 0016](adr/0016-sells-move-the-take-profit.md)).
- Telegram polling retries every 5 minutes, with one alert per outage (`lib/keepPolling.ts`).
- Telegram messages are sent again after a network failure, a 429 or a 5xx, up to 4 attempts
  (`adapters/telegram/retrySends.ts`). A blip can make a message arrive twice, but not get lost.
- A daily summary that still fails after that is only a warning, not a failed job.
- On shutdown the running job gets up to 100 seconds (`lib/shutdown.ts`). Docker waits 2 minutes.
- At startup margin and short selling are switched off at the broker. If that can't be checked, it won't start.
- Live trading needs both `TRADING_MODE=live` and `/golive` in Telegram.

## Testing

| Level       | What                                                 | How                                                       |
| ----------- | ---------------------------------------------------- | --------------------------------------------------------- |
| Domain      | Risk, sizing, filters, metrics, tax, simulation      | Plain unit tests                                          |
| Use cases   | Full daily pipeline, idempotency, halts, missed jobs | In-memory fakes of every port, with injectable failures   |
| Adapters    | Alpaca, FMP, Finnhub, Anthropic mapping and errors   | API responses in `__fixtures__`, real shape, made-up data |
| Persistence | Repositories and migrations                          | In-memory SQLite                                          |
| Container   | Native module loads, config fails fast, health check | CI Docker job                                             |

Tests live in `__tests__` folders next to the code. `npm run check` runs everything CI runs except Docker.

## Tech stack

Node 24 and TypeScript (strict, `noUncheckedIndexedAccess`, ESM), zod, better-sqlite3, croner, grammY, the
Anthropic SDK and pino. Alpaca, FMP and Finnhub use small typed `fetch` clients instead of vendor SDKs
([ADR 0007](adr/0007-sqlite-and-typed-fetch-clients.md)). Tooling is Vitest, ESLint, Prettier, knip, husky with
lint-staged, Docker and GitHub Actions.

## Quality checks

CI runs format, lint, typecheck, knip (unused code), the tests with coverage thresholds, Docker smoke tests (the
native SQLite module loads, bad config fails fast, the health check fails without a heartbeat) and an audit of the
production dependencies. Dependabot opens updates every Saturday. Commits are signed, and `main` deploys only after CI passes.
