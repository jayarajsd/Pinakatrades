// Keep full replay history in the engine; the dashboard needs current evidence, not every raw candle.
export function chartWindow(frame) {
  const bars = frame.confirmedBars;
  const recentStart = Math.max(0, bars.length - 120);
  let start = recentStart;
  const missingReferences = [];
  for (const range of frame.activeRanges) {
    const index = bars.findIndex(bar => bar.time === range.referenceTime);
    if (index < 0) { missingReferences.push(range.id); continue; }
    start = Math.min(start, Math.max(0, index - 2));
  }
  const candles = bars.slice(start).map(({ time, endTime, open, high, low, close }) => ({ time, endTime, open, high, low, close }));
  return { chartCandles: candles, chartCoverage: { total: bars.length, returned: candles.length,
    from: candles[0]?.time ?? null, to: candles.at(-1)?.endTime ?? null,
    extendedForActiveRange: start < recentStart, missingReferences, source: 'FYERS aggregated closed candles',
    label: 'Contiguous actual timeframe candles, extended to retain active CRT reference context. No invented or sampled candles.' } };
}

export function crtDashboardResponse(analysis) {
  const markets = Object.fromEntries(Object.entries(analysis.markets).map(([symbol, market]) => {
    const activeIds = new Set(market.activeRanges.map(range => range.id));
    const ranges = new Map([...market.activeRanges, ...market.retiredRanges].map(range => [range.id, range]));
    const recent = market.signals.filter(signal => !activeIds.has(signal.setupId))
      .sort((a, b) => (b.triggerTime ?? ranges.get(b.setupId)?.confirmedAt ?? 0) -
        (a.triggerTime ?? ranges.get(a.setupId)?.confirmedAt ?? 0)).slice(0, 50);
    const signals = [...market.signals.filter(signal => activeIds.has(signal.setupId)), ...recent];
    const retainedIds = new Set(signals.map(signal => signal.setupId));
    const latestRetired = values => [...values].sort((a, b) =>
      (b.retirementObservedAt ?? b.retiredAt ?? 0) - (a.retirementObservedAt ?? a.retiredAt ?? 0));
    const pairs = [...market.completeAndCreate].sort((a, b) => b.createdAt - a.createdAt);
    return [symbol, {
      ...market,
      timeframes: market.timeframes.map(frame => ({ ...frame,
        ...chartWindow(frame),
        confirmedBarCount: frame.confirmedBars.length, confirmedBars: frame.confirmedBars.slice(-2),
        retiredRangeCount: frame.retiredRanges.length, retiredRanges: latestRetired(frame.retiredRanges).slice(0, 5),
      })),
      retiredRanges: latestRetired(market.retiredRanges).slice(0, 50),
      signals, orderBlocks: market.orderBlocks.filter(block => retainedIds.has(block.setupId)),
      exits: market.exits.filter(exit => retainedIds.has(exit.setupId)),
      completeAndCreate: pairs.filter((pair, index) => activeIds.has(pair.createdRangeId) || index < 50),
      replaySummary: { totalSignals: market.signals.length, omittedSignals: market.signals.length - signals.length,
        totalRetiredRanges: market.retiredRanges.length, recentSignalLimit: 50,
        label: 'All active ranges retained. Charts include at least 120 recent candles when available and extend through active references; details retain two recent candles and five recent retirements per timeframe. Dashboard includes 50 recent non-active setup records. Full supplied history remains in engine calculations.' },
    }];
  }));
  return { ...analysis, markets };
}
