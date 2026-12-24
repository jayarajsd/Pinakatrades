# Liquidity India: Sweep And Rejection

**Markets:** Nifty 50 and Nifty Bank (Bank Nifty) on NSE; S&P BSE SENSEX on BSE. **Style:** Intraday execution, multi-session setups. **Status:** v2 for replay and paper trading; not a validated edge.

**Trade thesis:** Mark a respected high or low that price previously moved away from. Wait for price to run that level, fail to continue, and reject it during the chosen session. Trade toward a separate, premarked liquidity level. A swing suggests where orders may cluster; it does not prove that resting orders exist. This is a standalone strategy; it does not require the [CRT playbook's](CRT-India-Playbook.md) daily bias, candle ranges or order block.

## Chart And Session

Use `Asia/Kolkata` (IST). **Market working hours: 9:15 AM to 3:30 PM IST (09:15-15:30).** Monitor the full regular session with no separate morning or afternoon entry window. Enter only while the market is open and before any earlier broker cutoff. Be flat by 15:30 or the earlier broker cutoff; begin closing in time to obtain a fill. A signal that first confirms at 15:30 cannot be traded that day. Exclude pre-open and auction prints, and check the exchange calendar for holidays or special sessions.

| Eligible chart | Regular-session bars or chart role |
| --- | --- |
| Monthly | Completed exchange-calendar month. Major swing highs and lows. |
| Weekly | Completed exchange-calendar week. Major swing highs and lows. |
| Daily | Completed trading session. Prior-session highs and lows and other confirmed swings. |
| 4H | 09:15-13:15. The remaining 135 minutes are not a full 4H bar. |
| 3H | 09:15-12:15, 12:15-15:15. |
| 2H | 09:15-11:15, 11:15-13:15, 13:15-15:15. |
| 1H | Six full bars from 09:15 through 15:15. |
| 15-minute | 25 full bars from 09:15 through 15:30. Eligible levels, rejection confirmation and trade management. |

Anchor intraday bars at 09:15 without stitching across overnight breaks. Exclude truncated bars from level formation and pivot confirmation on their labeled timeframe, but count their prices for sweeps, target touches, stops and daily OHLC. Levels may come from any listed timeframe; no Daily bias, mandatory timeframe alignment or CRT order block is required. The first completed 15-minute bar can confirm a sweep of an existing level. Its own opening-range edges can become levels only after a later visible move away.

## Map Two Different Levels

1. **Sweep level:** A respected high for a short or a respected low for a long, marked before the sweep. A swing high is strictly higher than both neighboring eligible bars on its own timeframe; a swing low is strictly lower. Mark it only after the right-side candle closes. A previous-session high/low or completed opening-range edge can also qualify after the required move away. Group nearly equal swings into a zone before the sweep, not in hindsight.
2. **Destination:** A separate untouched high or high zone for a long, or low or low zone for a short. Prefer a premarked level with a visible prior reaction. If several qualify, use the closest in the trade direction for the baseline. Use the first edge reached as the target. For an entry sweep through a zone, require price to breach its far edge and reject through its near edge, in the direction of the intended trade.

For consistent replay, use the 20-period 15-minute ATR through the last completed bar before registering a level, then freeze it for that mark. Require a move away of at least `1 x ATR` before registering a sweep level, and group highs or lows only when their full span is within `0.25 x ATR`. Use a later completed 15-minute bar to establish the move away; a bar that both sets the level and spans the required distance does not establish the order of events. These are replay defaults, not source rules. ATR normalizes distance, not direction.

**Carry valid levels and setups forward.** An untouched level may be reused as context on a later day, week or month until it is consumed: a sweep level is consumed by a breach, and a target is consumed by a touch or gap through it. A consumed sweep level may still anchor the setup created by that breach, but is not a fresh level for another trade unless new structure qualifies. A sweep awaiting rejection or a confirmed unfilled setup can span sessions under the rules below. Open positions do not carry overnight.

## Long And Short Rules

| Step | Long | Short |
| --- | --- | --- |
| Sweep | Price trades strictly below the selected low. | Price trades strictly above the selected high. |
| Rejection | The sweep bar or one of the next two regular-session 15-minute bars closes back above the level. | The sweep bar or one of the next two regular-session 15-minute bars closes back below the level. |
| Entry | First executable price after confirmation, while price is still back above the level. | First executable price after confirmation, while price is still back below the level. |
| Initial stop | Below the lowest price from first breach through confirmation, with a predefined buffer. | Above the highest price from first breach through confirmation, with a predefined buffer. |
| Profit exit | Exit at the first touch of the premarked opposing high or first edge of its zone. | Exit at the first touch of the premarked opposing low or first edge of its zone. |
| Defensive exit | Exit if price hits the stop below the sweep low, or an eligible trailed stop, or at the intraday cutoff. | Exit if price hits the stop above the sweep high, or an eligible trailed stop, or at the intraday cutoff. |

- **Gap rule:** An opening gap beyond a marked sweep level is not a qualified intraday sweep. Require price to return to the original side and then cross fresh during regular hours. If the gap crosses the intended target, retire the target; do not assume execution at the skipped price.
- **Carryover check:** Count the rejection allowance in regular-session bars, not elapsed hours. A confirmed setup that could not be filled before the cutoff stays eligible if the target remains untouched, the planned stop has not traded, and no subsequent 15-minute candle has closed back on the wrong side of the rejection level. Recheck the opening price before using it. Age alone does not cancel a valid setup.
- **Entry-side choice:** The source says "sell above the high" but shows a short after price rejected back below it. This version follows the worked trade and mirrors it for longs. The 15-minute close and two-bar allowance are adaptation choices. Use the first eligible executable price; a signal close is not a guaranteed fill. Cancel if the fill no longer qualifies or the nearest premarked target offers less than `1R` before costs.
- **No trade:** No premarked level or untouched target; no valid sweep and rejection; both sides swept in the same trigger bar with no reliable sequence; or spread and slippage make the trade unsuitable. Do not redraw levels to make a trade qualify.

## Stops And Partials

- Move a stop only after favorable movement and a newly confirmed 15-minute higher low for a long or lower high for a short. Use the same one-bar-on-each-side pivot convention as the map. Tighten only, placing the adjusted stop beyond that swing with the predefined buffer.
- **No breakeven or better stop before a partial.** A pre-partial structural trail is allowed only while the stop remains on the loss side of entry. After a partial, moving the stop still requires favorable structure. Entry-price breakeven may be a net loss after costs.
- **Replay baseline:** Exit fully at the first opposing liquidity target, the price stop (including an eligible structural trail), or the intraday cutoff. If testing partials, mark a nearer internal liquidity level and a farther objective in advance, choose a fraction the lot count can support, and test that exit policy separately. Do not take a partial just because price reached a particular `R` multiple.

## Market Notes

| Index | Adaptation |
| --- | --- |
| Nifty 50 | Start with prior-day extremes and clear swings on the listed timeframes. Treat an opening-range edge as eligible only after it has been respected and price has moved away. |
| Bank Nifty | Use Bank Nifty's own swing depths and ATR; do not transfer Nifty point thresholds or force the same stop width. Track RBI and major bank-event days separately. |
| SENSEX | Mark and trigger on the SENSEX series itself. If executing a BSE derivative, verify spread, depth and the applicable expiry rather than inferring tradability from an orderly index chart. |

**Illustrative Bank Nifty short (not historical):** A respected high at 52,400 and yesterday's untouched 1H swing low at 52,180 are already marked. A 15-minute bar trades to 52,432 and closes at 52,390 at 10:15. The modeled short at 52,385 has a stop at 52,435 and targets 52,180: 50 points of initial risk and 205 points of reward, or `4.10R` before costs. Had price failed to close back below 52,400 in time, there would have been no short.

**Illustrative Nifty long (not historical):** A prior-session 3H swing low at 24,600 is still eligible, with a separate, untouched 1H high at 24,740. A 15-minute bar sweeps to 24,578 and closes back above 24,600. The modeled long at 24,622 has a stop at 24,575 and targets 24,740: 47 points of risk and 118 points of reward, or `2.51R` before costs. An opening print below 24,600 alone would not qualify as the sweep.

## Validation And Execution

- Keep the signal series fixed per index. A spot index is not an executable instrument. If placing orders on futures or options, model the actual contract's fills and map signal-chart levels to executable exit rules. Include basis, roll, contract size, fees, taxes, spread and slippage as applicable; do not use option premium highs/lows interchangeably with index highs/lows.
- Use a predefined INR loss budget. Estimate one-lot loss from the executable stop distance and rupees per point per lot, with a cost/slippage allowance; round size down and skip if one lot exceeds the budget. Stops do not guarantee the estimated loss. Treat simultaneous positions across these indices as correlated exposure.
- Log the sweep and target timeframes, level registration time, session of origin, rejection delay, entry, stop, exit, net `R`, gap/news/expiry tags, and no-trade reasons. Compare same-session and carried setups by index and level type. Freeze thresholds for a replay sample and then test on unseen sessions before drawing conclusions. If stop and target order is ambiguous within a bar, use finer data or a preset conservative rule.

**Sources:** Supplied *Liquidity Playbook*, PDF pp. 2-7. Session and contract references: [NSE Market Timings & Holidays](https://www.nseindia.com/resources/exchange-communication-holidays) and [BSE notices](https://www.bseindia.com/markets/MarketInfo/NoticesCirculars.aspx).
