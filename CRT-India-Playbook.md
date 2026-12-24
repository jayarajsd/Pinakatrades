# CRT India: Candle Range Trading

**Markets:** Nifty 50 and Nifty Bank (Bank Nifty) on NSE; S&P BSE SENSEX on BSE. **Style:** Intraday execution, multi-session setups. **Status:** v2 for replay and paper trading; not a validated edge.

**Trade thesis:** A sweep and close back inside a reference candle creates an objective at its opposite extreme. Trade toward an unfinished objective using a valid CRT setup and 15-minute entry confirmation. This is a standalone strategy, not a filter for the [Liquidity playbook](Liquidity-India-Playbook.md).

## Chart And Session

Use `Asia/Kolkata` (IST). **Market working hours: 9:15 AM to 3:30 PM IST (09:15-15:30).** Monitor the full regular session, with no separate morning or afternoon entry window. Enter only while the market is open and before any earlier broker cutoff. Be flat by 15:30 or the earlier broker cutoff; begin closing in time to obtain a fill. A signal that first confirms at 15:30 cannot be traded that day. Exclude pre-open and auction prints, and check the exchange calendar for holidays or special sessions.

| Eligible CRT | Regular-session bars or chart role |
| --- | --- |
| Monthly CRT | Completed exchange-calendar month. Broad context and objectives. |
| Weekly CRT | Completed exchange-calendar week. Broad context and objectives. |
| Daily CRT | Completed trading session. Directional context and objectives. |
| 4H CRT | 09:15-13:15. The remaining 135 minutes are not a full 4H bar. |
| 3H CRT | 09:15-12:15, 12:15-15:15. |
| 2H CRT | 09:15-11:15, 11:15-13:15, 13:15-15:15. |
| 1H CRT | Six full bars from 09:15 through 15:15. |
| 15-minute CRT | 25 full bars from 09:15 through 15:30. Standard execution chart. |

Anchor intraday bars at 09:15 without stitching bars across overnight breaks. In this playbook, a truncated bar is not a reference or formation candle on that timeframe; its prices still count toward target touches, stops, and daily OHLC. Use the previous full same-timeframe bar, even if it is from a previous session. If charts label shortened bars as full bars, use a consistent full-bar chart or rebuild the bars for replay. For intraday formation, an opening gap beyond the swept boundary is not itself a sweep; require price to return to the range side and then breach it again before the close. Tag higher-timeframe gap patterns separately.

**Setup carryover is not position carryover.** A confirmed CRT on any listed timeframe remains active across session, week and month boundaries until its target trades or a candle on its own timeframe closes through the swept boundary. Do not discard it just because a new session opens. Recheck both the range and any pending entry against the opening price; never assume a fill at a level skipped by a gap.

## Range Rules

Use the immediately preceding eligible candle on the same timeframe as the reference. Record its high and low, the sweep extreme, the confirmation time and the target. The reference boundary, stop extreme and target are distinct levels.

| Event | Bullish range | Bearish range |
| --- | --- | --- |
| Formation | Trade strictly below the reference low; close strictly inside its high-low range. | Trade strictly above the reference high; close strictly inside its high-low range. |
| Target / completion | First touch or trade through the reference high. | First touch or trade through the reference low. |
| Invalidation | A close strictly below the reference low on the range's own timeframe. | A close strictly above the reference high on the range's own timeframe. |

A close exactly on the swept boundary does not invalidate an *existing* range. It also does not qualify as a new strictly inside close in this version. To remove ambiguity, skip formation candles that take or touch both boundaries, since the proposed target has already traded. Retire a completed or invalidated objective; a wick across the invalidation boundary alone does not retire it. A protective stop is a separate price-triggered order and does not wait for a close. An opening price already through an existing target retires that target; it does not prove a fill at the target price.

## Long And Short Rules

1. **Choose a direction and objective.** Map active CRTs from Monthly down to 15-minute. Select a direction with a clear unfinished objective and an active setup CRT in the same direction; one range can serve both roles. A Daily or 2H CRT is not mandatory, and not every chart must agree. Skip when unresolved opposing objectives make the plan unclear. Tag **Complete and Create** when an opposing objective is reached before a fresh aligned CRT is confirmed. A new range does not itself retire the old one.
2. **Confirm on the 15-minute chart.** For a setup from 1H or above, mark the last opposite-colored 15-minute candle within its formation bar whose nonzero range has a body at least half as large as its full span. If none qualifies, there is no order-block trigger for that setup. Wait for a subsequent 15-minute close beyond that candle as specified below, no earlier than setup confirmation. If trading a 15-minute CRT directly, its own sweep-and-return close is the trigger. A touch or wick alone is not confirmation. No retest required.
3. **Check the fill and risk.** Enter at the first eligible executable price after confirmation. An unfilled confirmed trigger can carry into a later session if both the setup and target are still valid and the trigger level and planned stop still hold. If price has since closed back through the entry threshold (the order-block boundary, or the swept reference boundary for a direct 15-minute CRT) or hit the planned stop, discard that trigger, not necessarily the underlying CRT. Pick the nearest aligned unfinished objective in the trade direction. Skip if already reached, if the fill is back on the wrong side of the trigger, or if reward to the first target is below `1R` before costs. Do not skip a nearer target to make the ratio work. `1R` is the initial planned risk.

| Step | Long | Short |
| --- | --- | --- |
| Setup | Active bullish CRT: sweep below its reference low and close inside. | Active bearish CRT: sweep above its reference high and close inside. |
| Entry | Close above the qualifying bearish 15-minute candle's high, or use a confirmed bullish 15-minute CRT directly. Buy after confirmation. | Close below the qualifying bullish 15-minute candle's low, or use a confirmed bearish 15-minute CRT directly. Sell after confirmation. |
| Initial stop | Below the selected setup's actual sweep low, with a predefined buffer. | Above the selected setup's actual sweep high, with a predefined buffer. |
| Profit exit | Exit at the first touch of the selected unfinished reference high above entry. | Exit at the first touch of the selected unfinished reference low below entry. |
| Defensive exit | Exit if the price stop triggers or if the setup or selected target range closes below its own reference low before completion. | Exit if the price stop triggers or if the setup or selected target range closes above its own reference high before completion. |

## Stops And Exits

- Do not widen the initial stop. Reassess the thesis if a supporting range invalidates, even if the entry range itself remains valid. Close-based invalidation is evaluated on each range's own timeframe.
- **Replay baseline:** Exit the entire position at the first selected objective, the initial stop, a rule-based invalidation exit, or the intraday cutoff, whichever comes first. A signal-level touch is not necessarily an executable fill in a different instrument.
- **Test separately:** Taking a partial at the nearer objective, moving to breakeven after a smaller aligned range completes, and using the original prior-candle-extreme exit. None is an automatic adjustment at a fixed profit. If re-entering after a target is reached, require a fresh setup and 15-minute confirmation for an unfinished objective; target completion alone is neither a continuation nor a reversal signal.

## Market Notes

| Index | Adaptation |
| --- | --- |
| Nifty 50 | Use its own higher-timeframe and intraday levels. SENSEX can be logged as optional cross-index context, but agreement is not an entry filter. |
| Bank Nifty | Use its own range widths, sweep extremes and stop distances. Do not copy Nifty point settings. Tag RBI decisions and major bank news for separate review. |
| SENSEX | Use BSE SENSEX levels, not an NSE proxy for the signal. Verify the actual BSE contract, lot size, spread and broker cutoff before evaluating execution. |

**Illustrative Nifty long (not historical):** Active daily target at 24,900. A bearish 2-hour objective is hit, then a bullish 2-hour range confirms at 11:15 with the nearest unfinished objective at 24,780. A later 1-hour bar sweeps to 24,638 and closes back inside, with its own objective at 24,810. The 15-minute trigger closes above the qualifying bearish candle's high. With a modeled entry at 24,695 and a stop at 24,635, risk is 60 points and reward to 24,780 is 85 points, or about `1.42R` before costs. A fill at 24,710 would offer only `0.93R`; skip rather than assume the earlier fill.

**Illustrative SENSEX short (not historical):** Yesterday's confirmed bearish 4H CRT remains active with the nearest unfinished target at 81,820. Today a bearish 15-minute CRT confirms after sweeping to 82,080, with its own objective at 81,800. A modeled short at 82,000 with a stop at 82,085 risks 85 points for 180 points to the 4H target, about `2.12R` before costs. Exit at the target, on the stop or rule-based invalidation, or by the intraday cutoff, whichever comes first. If the opening gap already crossed 81,820, the old 4H target is complete and cannot support that trade.

## Validation And Execution

- Pick one signal series per index, such as the spot index or one consistent futures series; keep it fixed. A cash index itself is not executable. If using a futures or options contract for orders, model actual tradable fills and an explicit stop/exit mapping. Do not apply index-point risk directly to option premiums. Log futures basis and roll treatment if relevant.
- In simulation, size using estimated one-lot loss in INR: executable stop distance times the contract's rupees per point per lot, plus costs and a slippage allowance. Divide the trade risk budget by that estimate and round down; skip if one lot exceeds the budget. Stops can fill worse than planned. Cap total risk across correlated index positions rather than treating three signals as independent.
- Start with the same rule set across all three indices. Journal the setup and target timeframes, their original session timestamps, the trigger, stop, target, gross/net `R`, and gap/news/expiry tags. Compare same-session and carried setups, and track Complete and Create separately. Freeze rules for a replay sample and evaluate again on unseen sessions with spread, slippage, fees and taxes. If stop and target both occur in one bar with unknown order, use finer data or a preset conservative convention.

**Sources:** Supplied *Candle Range Trading Strategy*, pp. 2-12 and 17-28. Session and contract references: [NSE Market Timings & Holidays](https://www.nseindia.com/resources/exchange-communication-holidays) and [BSE notices](https://www.bseindia.com/markets/MarketInfo/NoticesCirculars.aspx).
