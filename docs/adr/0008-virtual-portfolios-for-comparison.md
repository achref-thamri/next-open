# 0008: Virtual portfolios to compare strategies

Date: 2026-10-30

## Context

Beating a benchmark on paper shows the account made money, not that the LLM was the reason. A simple rule might do as
well for less cost and complexity.

## Decision

Next to the real paper account, virtual portfolios start with the same capital and see the same evening data:

- `momentum`: a rule-based weekly rebalance with no LLM.
- VT buy-and-hold as the benchmark.

`core/simulation.ts` fills their orders from the next day's daily bars (open vs limit, stop before target within a
day, gaps), and they go through the same risk checks. Daily and weekly reports compare all of them after fees and
estimated tax.

## Consequences

- The paper period answers both "does it make money" and "does the LLM add anything".
- Simulated fills from daily bars are approximate; the real account is the reference for execution quality.
- `random` (#136) swaps each of the real account's buys for a random stock from the same ranked list, with
  the same size, stop and target, and sells by the same close-stop and stall rules. It shows whether the model's
  picks beat chance. Picks are seeded by date and cost no LLM call. A pick whose one share would break the
  risk-per-trade rule is drawn again, so it buys as often as the real account.
