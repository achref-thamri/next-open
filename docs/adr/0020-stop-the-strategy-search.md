# 0020: Stop searching for a strategy that beats VT

Date: 2026-12-14

## Context

Five approaches have lost to VT on this account: the LLM's picks (worse than random picks from its own list), trend
rules (ADR 0014, 0017), the momentum rule, the opening-range breakout (ADR 0018) and drift after a jump (ADR 0019).
They lose the same way: on $2,900, costs and noise eat small edges, and the obvious ones are already taken.

Each further test raises the chance that one passes by luck, so a pass after many failures would prove little. The
best remaining candidate, a monthly rotation between stock and bond funds, at best matches VT's return with smaller
drawdowns, which isn't the goal.

## Decision

- No new contestants. The ADRs stay as the record; the backtest code was removed in #158.
- The paper account runs unchanged until mid-February 2027, so the LLM and random-pick portfolios get about three
  months of data. Then the trading jobs are switched off.
- No real money goes into Next Open.

## Consequences

The go-live gate is not used. A strategy idea with a new kind of edge, not a variant of the five above, can reopen
this with its own pass bar.
