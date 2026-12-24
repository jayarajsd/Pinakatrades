import { analyzeLiquidityMarkets, normalizeLiquidityOptions } from '../shared/liquidityEngine.ts';

/** Use the application's CRT history singleton, never a second FYERS client/cache. */
export function createLiquidityService(historyService, { now = Date.now, minuteHistory, minuteTimeoutMs = 6000 } = {}) {
  if (typeof historyService?.getHistory !== 'function') throw new TypeError('A shared history service with getHistory(session) is required.');

  async function get(session, options = {}) {
    const settings = normalizeLiquidityOptions(options);
    const started = performance.now();
    const history = await historyService.getHistory(session);
    let minute;
    if (minuteHistory) {
      // Optional diagnostics must leave room inside the client's 25s request budget.
      const budget = Math.max(0, Math.min(minuteTimeoutMs, 20000 - (performance.now() - started)));
      let timer;
      const outcome = await Promise.race([
        Promise.resolve().then(() => minuteHistory.getHistory(session, { reconcile: true }))
          .then(result => ({ result }), error => ({ error })),
        new Promise(resolve => { timer = setTimeout(() => resolve({}), budget); }),
      ]);
      clearTimeout(timer);
      if (outcome.error && ['auth', 'cleared'].includes(outcome.error.code)) throw outcome.error;
      minute = outcome.result;
    }
    const inputs = Object.fromEntries(Object.entries(history.markets).map(([symbol, market]) =>
      [symbol, { ...market, oneMinute: minute?.markets?.[symbol]?.oneMinute ?? [] }]));
    const analysis = analyzeLiquidityMarkets(inputs, now(), settings);
    for (const [symbol, market] of Object.entries(analysis.markets)) {
      const instrument = history.data.instruments[symbol];
      const available = ['ready', 'partial'].includes(instrument?.status) && !instrument.errors?.length;
      for (const row of market.equalLiquidity) {
        const small = ['5M', '3M', '1M'].includes(row.timeframe);
        const source = small ? minute?.data?.instruments?.[symbol] : instrument;
        const retrieved = source?.status === 'ready' && !source?.errors?.length;
        if (!retrieved) {
          row.available = false;
          row.reason = small ? 'Genuine FYERS 1M history is unavailable or stale; no smaller candles were invented.'
            : 'Higher-timeframe FYERS history is incomplete, unavailable or stale; observed pools are unverified context only.';
        }
      }
      for (const setup of market.setups) {
        setup.checklist.push({ key: 'history-available', label: 'FYERS history retrieval succeeded; no stale or unavailable history', passed: available });
        if (!available) {
          setup.eligible = false;
          if (!setup.blockers.includes('history-unavailable')) setup.blockers.push('history-unavailable');
        }
      }
      if (!available) {
        market.decision = { action: 'WAIT', setupId: null, reasons: ['history-unavailable'] };
      }

      const current = setup => ['waiting', 'confirmed'].includes(setup.status) && !setup.exitReasons.length;
      const keptSetups = new Set([
        ...market.setups.filter(current), ...market.setups.filter(setup => !current(setup)).slice(0, 100),
      ].map(setup => setup.id));
      const summary = { candles: { total: market.candles.length, returned: Math.min(200, market.candles.length) },
        setups: { total: market.setups.length, returned: keptSetups.size },
        levels: { total: market.levels.length, returned: 0 },
        frames: Object.fromEntries(market.frames.map(frame => [frame.timeframe, { total: frame.confirmedBars.length, returned: Math.min(200, frame.confirmedBars.length) }])),
        limitations: { total: market.limitations.length, returned: Math.min(50, market.limitations.length) } };
      market.setups = market.setups.filter(setup => keptSetups.has(setup.id));
      market.management = market.management.filter(item => keptSetups.has(item.setupId));
      const referenced = new Set(market.setups.flatMap(setup => [setup.levelId, ...setup.targets.map(target => target.levelId)]));
      for (const bias of [market.bias, ...market.setups.map(setup => setup.biasAtConfirmation)]) {
        if (!bias) continue;
        referenced.add(bias.sourceLevelId);
        referenced.add(bias.targetLevelId);
        for (const item of bias.contributors) { referenced.add(item.sourceLevelId); referenced.add(item.targetLevelId); }
      }
      const recentLevels = [...market.levels].filter(level => level.state !== 'RESTING')
        .sort((a, b) => (b.invalidatedAt ?? b.confirmedAt ?? b.sweptAt ?? b.registeredAt) - (a.invalidatedAt ?? a.confirmedAt ?? a.sweptAt ?? a.registeredAt)).slice(0, 100);
      for (const level of recentLevels) referenced.add(level.id);
      market.levels = market.levels.filter(level => level.state === 'RESTING' || referenced.has(level.id));
      summary.levels.returned = market.levels.length;
      for (const level of market.levels) {
        level.eventCount = level.events.length;
        level.pivotCount = level.pivotTimes.length;
        level.events = level.events.slice(-20);
        level.pivotTimes = level.pivotTimes.slice(-20);
      }
      const levelIds = new Set(market.levels.map(level => level.id));
      for (const frame of market.frames) {
        frame.confirmedBars = frame.confirmedBars.slice(-200);
        frame.levelIds = frame.levelIds.filter(id => levelIds.has(id));
      }
      market.candles = market.candles.slice(-200);
      market.limitations = market.limitations.slice(-50);
      market.historySummary = summary;
    }
    return { ...analysis, data: { ...history.data, source: 'FYERS', historyAsOf: history.asOf,
      analysisTimeframe: '15M', liveIntrabar: false,
      equalityMinuteFetchedAt: minute?.data?.fetchedAt ?? null,
      equalityMinuteInstruments: minute?.data?.instruments ?? {},
      label: 'Closed 15-minute historical liquidity analysis; live chart ticks do not confirm setups.' } };
  }

  return { get };
}
