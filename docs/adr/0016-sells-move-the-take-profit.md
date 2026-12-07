# 0016: Sells move the bracket's take-profit

Date: 2026-12-07

## Context

Every buy is a bracket, and its take-profit and stop-loss legs reserve the shares, so Alpaca refuses a second sell
order for them. Until now a sell cancelled both legs, waited for Alpaca to confirm, and then placed a day limit
order. Not one sell went through that way. From 25 November to 4 December every sell was refused: first the sell
went in before the cancels finished (#110), then the held stop-loss was never found (#119). On 7 December the cancels
for APPN and VIA were sent at 09:30 and the job gave up after 5 seconds. Alpaca finished them 6 to 30 seconds later:
the stop-losses, which sit at Alpaca, went quickly, and the take-profits, which rest at the exchange, were slow during
the opening auction. Both positions were left with no stop-loss and no sell.

Even when it worked, the sequence had a hole. From the cancel until the sell filled the position had no stop, and a
day sell that did not fill expired at the close and left the position with no stop at all.

## Decision

- A sell moves the take-profit of each bracket it covers to the sell's limit price (`PATCH /v2/orders/{id}`). The
  stop-loss stays until the take-profit fills, and Alpaca cancels it then. Nothing is cancelled first, so there is
  nothing to wait for, and a sell that fails leaves the position as it was.
- Shares outside any bracket (bought by hand, say) are sold first with a plain day limit order.
- A sell for part of a position moves only whole brackets. Shares that would split a bracket are kept and the
  orders message says so.
- The order record keeps the take-profit's own price. At the end of the day a moved take-profit that has not filled
  at all goes back to that price, so the sell does not carry over to days the evening job did not decide on. `/stop`
  does the same.
- A partly filled one is left working. Alpaca cancels the whole stop-loss on the first partial fill (tried on paper
  on 7 December, though its docs say the stop shrinks to the remaining shares), so moving the take-profit back up
  would leave those shares with nothing.

## Consequences

- The client order id of a moved take-profit is the proposal's, so a rerun after a crash finds it as before. A sell
  split over several brackets gets `-2`, `-3` on the later ids, and a rerun only finds the first.
- Shares left after a partial fill of a moved take-profit have no stop-loss until the rest sells. The evening close
  check still covers them.
- The end-of-day summary lists a moved take-profit that filled as a sell, not as a take-profit hit.
