# Running and deploying

## Keys

Copy `.env.example` to `.env` and fill it in. Each line there says what it is for.

| Key                      | Where from                                                   |
| ------------------------ | ------------------------------------------------------------ |
| `ALPACA_PAPER_*`         | Alpaca dashboard, Paper Trading, API Keys                    |
| `FMP_API_KEY`            | Financial Modeling Prep; the free plan is enough             |
| `FINNHUB_API_KEY`        | Finnhub, for earnings dates; the free plan is enough         |
| `ANTHROPIC_API_KEY`      | Anthropic console; `ANTHROPIC_MODEL` picks the model         |
| `TELEGRAM_TOKEN`         | BotFather, for Next Open's own Telegram account              |
| `TELEGRAM_OWNER_CHAT_ID` | Your private chat with that account; no other chat is served |

Next Open checks the config at startup and refuses to start if anything is wrong, listing every problem at once.

`ANTHROPIC_MODEL` defaults to `claude-sonnet-5-5`. Next Open refuses to start with a model that has no price in
`PRICES` (`src/adapters/anthropic/llm.ts`), so the LLM cost figures are never silently 0.

## Settings

Risk limits, universe filters and tax rates have defaults in [`src/config/schema.ts`](../src/config/schema.ts). To
change any of them, point `CONFIG_PATH` at a JSON file with only the values you want to change:

```json
{ "risk": { "maxPositions": 10 }, "universe": { "minMarketCapUsd": 5000000000 } }
```

## Going live

Live trading starts only after the go-live rules pass ([ADR 0003](adr/0003-forward-testing-only.md)), and then in
small steps:

1. Open and fund an Alpaca live account and create live API keys.
2. Set `ALPACA_LIVE_KEY_ID`, `ALPACA_LIVE_SECRET_KEY` and `TRADING_MODE=live`, and restart.
3. To trade only part of the money at first, set `reservedCashUsd` in the settings file, for example
   `{ "risk": { "reservedCashUsd": 5000 } }`. Everything (sizes, limits, reports, the benchmark) then ignores that
   amount. `/status` shows it. Lower it to trade more.
4. Send `/golive` in Telegram. It is refused until the go-live rules pass.
5. Each evening's orders now wait for an Approve tap before 09:25 New York time (15:25 in Denmark); a reminder
   comes at 06:00 New York time.

Things that work differently with real money:

- At startup Next Open sets margin to 1× and switches short selling off. Alpaca still lets that account buy with
  a sale's unsettled money
  ([limited margin](https://files.alpaca.markets/disclosures/library/SupplementalLimitedMarginAgreement.pdf)), so
  selling and buying at the same open works. The $25,000 pattern day trader minimum is gone
  ([Alpaca](https://docs.alpaca.markets/us/docs/intraday-margin-rule-for-non-leverage-margin-accounts)).
- Alpaca charges no commission. SEC and FINRA sell fees come off the reported equity once a day, so returns
  include them, but the "Fees" line in `/report` stays at $0.00.

## Explaining a failed run

A failed job counts against the go-live rule "No unexplained bugs" for 30 days. Once the cause is understood and
fixed, list the open failures on the server and mark the one you fixed:

```sh
docker compose exec next-open node dist/explainRun.js            # lists unexplained failures with their ids
docker compose exec next-open node dist/explainRun.js <run id>   # marks that run explained
```

## Resetting the paper account

The paper account should hold what the live one will start with, so the go-live rules test the real thing. The
defaults are sized for about $2,900 (20,000 kr, [ADR 0009](adr/0009-sized-for-a-small-account.md)). To change the
size, outside market hours:

1. Reset the paper account to the new balance on Alpaca's dashboard. If Alpaca issues new paper keys, put them in
   `ALPACA_PAPER_KEY_ID` and `ALPACA_PAPER_SECRET_KEY`.
2. On the server, clear the old history and restart:

    ```sh
    docker compose exec next-open node dist/resetPaper.js
    docker compose up -d     # recreates the container so new keys in .env are read; restart would not
    ```

The script deletes the trading history (snapshots, proposals, orders, fills, decisions and the virtual portfolios)
and keeps runs, LLM calls, the liquid list and cached profiles. It refuses to run in live mode. The go-live clock
restarts from the first snapshot after the reset.

## Scripts

| Script                               | What it does                                                       |
| ------------------------------------ | ------------------------------------------------------------------ |
| `npm run check`                      | Everything CI runs except Docker: format, lint, types, knip, tests |
| `npm test` / `npm run test:coverage` | The tests, with a coverage report                                  |
| `npm run dry-run`                    | One evening analysis on live data with an in-memory broker         |
| `npm run reset-paper`                | Clears the paper trading history after a paper account reset       |
| `npm run explain-run`                | Lists unexplained failed runs, or marks one explained              |
| `npm run backtest -- orb\|drift`     | Backtests a strategy against VT, PASS or FAIL                      |
| `npm run dev`                        | The scheduler and Telegram, restarting on changes                  |
| `npm run build && npm start`         | Production build and start                                         |
| `npm run screenshots`                | Redraws the README images from demo data (needs Google Chrome)     |

## Dry run

`npm run dry-run` runs one evening analysis against real market data, news and the LLM, with a fake $2,900 broker
and messages printed instead of sent. It takes an optional date (`npm run dry-run -- 2026-11-06`); the default is
the latest trading day that has closed.

The first run builds the liquid list in a separate cache database, `data/dry-run-cache.db`. Within FMP's free quota
that takes a few days, so rerun it daily until the list is complete. `--quick` skips the list and uses 30 large US
stocks instead, for a same-day check. The cost of the LLM call is printed at the end.

## Backtest

`npm run backtest -- <strategy>` replays a strategy from 2016 on Alpaca SIP bars and compares it with VT, dividends
included, in 2016-2020 and 2021-2026. It prints PASS or FAIL against the strategy's pass bar, which is fixed in its
file under `src/core/strategies/` before its first run.

| Strategy | What it trades                                                                                              |
| -------- | ----------------------------------------------------------------------------------------------------------- |
| `orb`    | 5-minute opening-range breakout on stocks in play, out by the close. `--feed iex` picks by IEX volume       |
| `drift`  | After a +5% day on 3x volume that closes near its high: buy at the next open, hold 10 sessions or to a stop |

`--from` and `--to` give a shorter run. Thresholds like the $5 floor use raw prices, as they traded that day;
returns and stops use split-adjusted ones. Runs stop at yesterday. Funds and names like "...Trust" are left out,
and Alpaca's list of delisted stocks may miss some from before 2018, so survivor bias is smaller but not gone.

Bars are cached in `data/backtest-cache.db`, so only the first run downloads (about an hour for the full range).
Delete the file to start over.

## Deployment

One container on a small VPS with Docker Compose and SQLite on a named volume.

```mermaid
flowchart LR
    M["Merge to main"] --> CI["CI passes"]
    CI --> D["deploy.yml sends<br/>the code over SSH"]
    D --> W{"Near the open or<br/>an evening job?"}
    W -- "yes" --> R["Retry in 5 min"] --> W
    W -- "no" --> B["server-deploy.sh<br/>rebuilds"]
    B --> H{"Healthy within<br/>3 minutes?"}
    H -- "yes" --> L["Live"]
    H -- "no" --> F["Deploy fails"]
```

The SSH key can only run [server-deploy.sh](../scripts/server-deploy.sh) ([deploy.yml](../.github/workflows/deploy.yml)
has the workflow). Workflows use a read-only token and actions pinned to commit SHAs.

`server-deploy.sh` is installed on the server as `~/bin/deploy`. After changing it, copy it there again by hand.

Manual deploy on the server:

```sh
docker compose up -d --build
docker compose ps        # healthy within about two minutes
docker compose logs -f
```

## Backups and monitoring

- A nightly online backup of the SQLite database runs at 02:00 New York time into `BACKUP_DIR`; 14 days are kept.
- Every Sunday at 12:30 the Mac copies the newest backup to `~/Backups/next-open` and keeps 8
  (`scripts/read-access/pull-backup.sh`). A dropped connection is retried twice, 5 minutes apart. With a healthchecks.io URL in `~/Backups/next-open/.ping-url`, each copy
  reports there.
- The scheduler touches a heartbeat file every minute, and the Docker health check fails when it is older than
  three minutes.
- `HEALTHCHECK_PING_URL` (healthchecks.io, 5-minute period) is pinged while the scheduler and Telegram run, so you
  hear about it if the server goes quiet.
- A restart without a clean shutdown sends a Telegram alert, at most once an hour.

## Read-only access

[`scripts/read-access/`](../scripts/read-access/) sets up a second SSH key that can only run one read-only SQL query,
read the logs or fetch the newest backup. It can't change anything:

```sh
echo "select type, status, started_at from runs order by started_at desc limit 5" | ssh next-open-read no-db-read
ssh next-open-read no-logs 2h
ssh next-open-read no-backup > next-open.db
```
