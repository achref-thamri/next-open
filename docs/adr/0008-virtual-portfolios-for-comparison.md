# 0008: Virtual portfolios to compare strategies

Date: 2026-10-30

## Context

Beating a benchmark on paper shows the account made money, not that the LLM was the reason. A simple rule might do as
well for less cost and complexity.

## Decision

Next to the real paper account, virtual portfolios start with the same capital and see the same evening data:

- `claude_patient`: a second prompt favouring few trades and long holds (one extra call, about $0.03 a day).
  Removed in #145.
- `momentum`: a rule-based weekly rebalance with no LLM.
- VT buy-and-hold as the benchmark.

`core/simulation.ts` fills their orders from the next day's daily bars (open vs limit, stop before target within a
day, gaps), and they go through the same risk checks. Daily and weekly reports compare all of them after fees and
estimated tax.

## Consequences

- The paper period answers both "does it make money" and "does the LLM add anything".
- Two exit-rule portfolios (#90) copied the real account's buys and sells and differed only in how they exit.
  `claude_close_stop` checked the stop-loss against the close, after CSCO was stopped out two hours after buying on
  13 November. `claude_time_exit` kept the intraday broker stop and sold anything held more than 28 days. Removed in
  #145, with `claude_patient`.
- Simulated fills from daily bars are approximate; the real account is the reference for execution quality.
- Since #123 the real account checks its stop-loss on the close too, and sells at the next open
  ([ADR 0015](0015-stop-loss-on-the-close.md)).
- #145 removed three portfolios. `claude_close_stop` had become a copy of the real account after #123. The
  backtest in #123 had already answered what `claude_time_exit` measured, and the real account sells after 10 days
  since #111. `claude_patient` held for weeks to months, against the one-to-two-week goal, and cost as much as the
  real account's LLM call. Their rows stay in the `shadow_*` tables; the reports no longer read them.
- `random` (#136) swaps each of the real account's buys for a random stock from the same ranked list, with
  the same size, stop and target, and sells by the same close-stop and stall rules. It shows whether the model's
  picks beat chance. Picks are seeded by date and cost no LLM call.
