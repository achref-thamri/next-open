# Architecture

One long-running Node process, structured as ports and adapters so that vendors, storage and deployment shape can
change without touching the trading logic.

## Layers

| Layer       | Folder                          | Rules                                                                                                                                                                   |
| ----------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core        | `src/core`                      | Pure functions and types. No I/O, no system clock, no network. Risk checks, sizing, universe filters, metrics, Danish tax, portfolio simulation, the momentum strategy. |
| Ports       | `src/ports`                     | Interfaces for everything outside the process: broker, market data, news, fundamentals, LLM, notifier, clock, repositories.                                             |
| Adapters    | `src/adapters`                  | One folder per vendor (Alpaca, FMP, Finnhub, Anthropic, Telegram, SQLite). The only code that knows a vendor's API. `fake/` holds in-memory versions of every port.     |
| Use cases   | `src/app`                       | One file per job or command. Orchestrate core logic through ports; receive all dependencies as one `AppDeps` object.                                                    |
| Composition | `src/compose.ts`, `src/main.ts` | Read config, build adapters, inject them, start the scheduler and Telegram.                                                                                             |

Dependencies only point inward. `core` imports nothing outside itself; `app` imports `core` and `ports`, never an
adapter. Swapping Alpaca for another broker, or SQLite for Postgres, is a new adapter and a line in `compose.ts`.

## Code layout

```
src/
  main.ts, compose.ts   composition root: config → adapters → use cases → scheduler + Telegram
  config/               zod schema for env and limits; fails fast on bad config
  core/                 pure domain: risk/, universe/, strategies/, sizing, metrics, tax, simulation
  ports/                broker, marketData, news, fundamentals, llm, notifier, clock, repositories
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

Each job runs at most once per date; the run record in SQLite survives restarts. A job that cannot start inside its
window is recorded as missed and alerted, never run late on stale prices ([ADR 0006](adr/0006-missed-jobs-are-never-replayed.md)).
Jobs run one at a time in the background so the minute tick and the health check heartbeat keep going.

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

Invalid model output means no trades that day and an alert, never a partial run. The full prompt, response, model id,
token usage and cost are stored per call so any decision can be replayed and explained (`/why TICKER`).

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

Limits come from config (`src/config/schema.ts`), validated at startup. The defaults are sized for an account of
about $3,000 ([ADR 0009](adr/0009-sized-for-a-small-account.md)). Before the rules, a buy's stop-loss is widened to at least 3.5 typical daily moves (capped at 25%); the decisions
table keeps the model's own value. A holding bought 10 or more days ago that is up less than 3% is turned into a sell
([ADR 0013](adr/0013-short-term-holding.md)), and so is a holding that closed at or below its stop-loss, taken from
its latest buy proposal ([ADR 0015](adr/0015-stop-loss-on-the-close.md)). The evening also leaves out stocks
whose single share costs more than a full position, since they could never be bought. Any reserved cash (`reservedCashUsd`) is
taken off the account when it is read from the broker, before sizing and every rule.

## Data

SQLite (better-sqlite3) with versioned migrations (`PRAGMA user_version`, `src/adapters/sqlite/migrations`).

| Area                | Tables                                                                   |
| ------------------- | ------------------------------------------------------------------------ |
| Audit trail         | `runs`, `candidates`, `llm_calls`, `decisions`, `proposals`              |
| Trading             | `orders`, `fills`, `equity_snapshots`, `settings`                        |
| Universe cache      | `profiles`, `liquid_lists`, `api_usage`                                  |
| Strategy comparison | `shadow_portfolios`, `shadow_orders`, `shadow_fills`, `shadow_snapshots` |

The broker is the source of truth for positions and cash; the database records what Next Open intended and why.

## Strategy comparison

Next to the real (paper) account, virtual portfolios start with the same capital and see the same data each
evening: `claude_patient` (a second prompt that favours few trades and long holds), `momentum` (a weekly rule-based
rebalance, no LLM, as many equal positions as the limits allow), two exit-rule variants that copy the real account's
decisions without another LLM call (`claude_close_stop` checks the stop-loss only at the close, `claude_time_exit`
keeps the stop-loss at the broker during the day, as the real account did before ADR 0015, and sells anything held
more than 28 days), and a VT buy-and-hold benchmark. A portfolio added later is reported from its
own first day. `core/simulation.ts` fills their orders from the next day's bars
(limit vs open, stop before target on the same day, gaps). Daily and weekly reports compare all of them, after fees
and estimated Danish tax, so the paper period answers whether the LLM adds anything over a simple rule.

## Failure handling

- External calls retry transient errors with backoff (`lib/retry.ts`); persistent failure fails the job and alerts.
- Daily vendor quotas are budgeted per day in SQLite (`api_usage`); hitting one pauses the job until the next day
  instead of failing it.
- Orders use `client_order_id` derived from the proposal id, so retries and restarts cannot double-submit.
- At the open, an order that errors does not stop the others. After a timeout or 5xx the order is looked up by its
  client order id, since it may have reached the broker. The "Orders for…" message lists every order either way.
- A sell moves the position's take-profit to the sell price, so the stop-loss stays until the shares are sold
  ([ADR 0016](adr/0016-sells-move-the-take-profit.md)).
- Telegram polling that fails is retried every 5 minutes, with one alert per outage (`lib/keepPolling.ts`).
- An end-of-day summary that fails to send is logged as a warning and the run still succeeds, since the day is
  already saved. It is not resent: after a Telegram timeout the message may have arrived anyway.
- On shutdown each step runs even if one before it fails, and the running job gets up to 100 seconds to finish
  (`lib/shutdown.ts`). Docker's `stop_grace_period` is 2 minutes, above that limit.
- At startup Next Open switches margin and short selling off at the broker and refuses to run if it cannot verify it.
- Going live needs both `TRADING_MODE=live` and a `/golive` confirmation in Telegram.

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
production dependencies. Dependabot opens updates every Saturday. Commits have been signed since 31 October 2026,
and `main` deploys only after CI passes.
