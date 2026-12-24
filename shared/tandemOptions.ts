export type TandemContract = { symbol: string; optionType: string; strike: number; expiry: number; lotSize: number; tickSize: number; lastUpdate: string };
type ChainRow = { symbol: string; option_type?: string; strike_price?: number; bid?: number; ask?: number; ltp?: number; oi?: number; oich?: number; prev_oi?: number; greeks?: { delta?: number; iv?: number; gamma?: number } };
export type TandemOptionsEnvelope = { status: string; source?: string; receivedAt?: number | null; quoteTimestamp?: number | null; freshnessKnown?: boolean; providerData?: { optionsChain: ChainRow[]; expiryData?: { date: string; expiry: string }[] }; errors?: { message: string }[] };

export function summarizeTandemOptions(input: {
  envelope?: TandemOptionsEnvelope; metadata?: { status: string; source: string; fetchedAt: number; contracts: TandemContract[] };
  spot: number | null; direction?: 'bullish' | 'bearish' | null; asOf: number; spreadWidth?: number;
}) {
  const { envelope, metadata, spot, asOf } = input;
  const rows = (envelope?.providerData?.optionsChain ?? []).filter(row => /^BSE:SENSEX[A-Z0-9]+(?:CE|PE)$/.test(row.symbol) && ['CE', 'PE'].includes(row.option_type ?? '') && Number.isFinite(row.strike_price) && row.strike_price! > 0);
  const currentMaster = metadata?.status === 'available' && asOf >= metadata.fetchedAt && asOf - metadata.fetchedAt < 24 * 3600000;
  const bySymbol = new Map((currentMaster ? metadata.contracts : []).map(contract => [contract.symbol, contract]));
  const joined = rows.flatMap(row => {
    const contract = bySymbol.get(row.symbol);
    if (!contract || !Number.isFinite(contract.expiry) || contract.expiry <= asOf || contract.strike !== row.strike_price || contract.optionType !== row.option_type ||
        !Number.isInteger(contract.lotSize) || contract.lotSize <= 0 || !Number.isFinite(contract.tickSize) || contract.tickSize <= 0) return [];
    const delta = row.greeks?.delta;
    const validDelta = typeof delta === 'number' && Number.isFinite(delta) && (contract.optionType === 'CE' ? delta >= 0 && delta <= 1 : delta >= -1 && delta <= 0);
    const bidAsk = typeof row.bid === 'number' && typeof row.ask === 'number' && Number.isFinite(row.bid) && Number.isFinite(row.ask) && row.bid > 0 && row.ask >= row.bid;
    return [{ ...contract, bid: bidAsk ? row.bid! : null, ask: bidAsk ? row.ask! : null,
      spread: bidAsk ? row.ask! - row.bid! : null, delta: validDelta ? delta! : null,
      deltaBand: validDelta ? Math.abs(delta!) >= .5 && Math.abs(delta!) <= .65 : false,
      oi: Number.isFinite(row.oi) && row.oi! >= 0 ? row.oi! : null,
      baselineOiChange: Number.isFinite(row.oich) ? row.oich! : null }];
  });
  const expiries = [...new Set(joined.map(contract => contract.expiry))].sort((a, b) => a - b);
  const expiry = expiries[0] ?? null;
  const eligible = joined.filter(contract => contract.expiry === expiry);
  const snapshotRecent = typeof envelope?.receivedAt === 'number' && asOf >= envelope.receivedAt && asOf - envelope.receivedAt <= 60000 && !['stale', 'unavailable', 'disabled'].includes(envelope.status);
  const quoteFresh = snapshotRecent && envelope?.freshnessKnown === true && typeof envelope.quoteTimestamp === 'number' && envelope.quoteTimestamp <= asOf + 5000 && asOf - envelope.quoteTimestamp <= 30000;
  function candidates(optionType: 'CE' | 'PE') {
    if (spot == null || !Number.isFinite(spot) || spot <= 0) return [];
    const contracts = eligible.filter(contract => contract.optionType === optionType).sort((a, b) => a.strike - b.strike);
    const atm = [...contracts].sort((a, b) => Math.abs(a.strike - spot!) - Math.abs(b.strike - spot!) || a.strike - b.strike)[0];
    if (!atm) return [];
    const itm = contracts.filter(contract => optionType === 'CE' ? contract.strike < atm.strike : contract.strike > atm.strike).sort((a, b) => Math.abs(a.strike - atm.strike) - Math.abs(b.strike - atm.strike)).slice(0, 2);
    return [atm, ...itm].map((contract, index) => ({ ...contract, moneyness: index ? `ITM ${index}` : 'ATM',
      premiumAtAskPerLot: contract.ask == null ? null : contract.ask * contract.lotSize,
      executionReady: quoteFresh && contract.ask !== null,
      reason: quoteFresh ? 'Verify executable limit price and fees manually.' : 'Reference contract only: exchange quote freshness is unverified.' }));
  }
  const calls = candidates('CE'), puts = candidates('PE');
  const selected = input.direction === 'bullish' ? calls[0] : input.direction === 'bearish' ? puts[0] : undefined;
  const desiredWidth = input.spreadWidth ?? 400;
  let spread = null;
  if (selected && selected.ask != null && Number.isFinite(desiredWidth) && desiredWidth >= 300 && desiredWidth <= 500) {
    const short = eligible.filter(contract => contract.optionType === selected.optionType && contract.expiry === selected.expiry && contract.lotSize === selected.lotSize && contract.bid != null &&
      (selected.optionType === 'CE' ? contract.strike > selected.strike : contract.strike < selected.strike) && Math.abs(contract.strike - selected.strike) >= 300 && Math.abs(contract.strike - selected.strike) <= 500)
      .sort((a, b) => Math.abs(Math.abs(a.strike - selected.strike) - desiredWidth) - Math.abs(Math.abs(b.strike - selected.strike) - desiredWidth))[0];
    if (short) {
      const width = Math.abs(short.strike - selected.strike), debit = selected.ask - short.bid!;
      if (debit > 0 && debit < width) spread = { type: selected.optionType === 'CE' ? 'Bull call spread' : 'Bear put spread',
        buySymbol: selected.symbol, sellSymbol: short.symbol, expiry: selected.expiry, lotSize: selected.lotSize, width,
        indicativeDebit: debit, indicativeMaxLossPerLot: debit * selected.lotSize, indicativeMaxProfitPerLot: (width - debit) * selected.lotSize,
        breakEven: selected.strike + (selected.optionType === 'CE' ? debit : -debit), executionReady: quoteFresh,
        note: 'Conservative ask-minus-bid snapshot illustration, not a simultaneous fill. Fees, slippage and legging risk excluded.' };
    }
  }
  const walls = (type: string) => rows.filter(row => row.option_type === type && Number.isFinite(row.oi) && row.oi! > 0 && (expiry === null || bySymbol.get(row.symbol)?.expiry === expiry))
    .sort((a, b) => b.oi! - a.oi!).slice(0, 3).map(row => ({ symbol: row.symbol, strike: row.strike_price!, oi: row.oi!, baselineOiChange: Number.isFinite(row.oich) ? row.oich! : null,
      expiryVerified: bySymbol.get(row.symbol)?.expiry === expiry }));
  return { status: !rows.length ? 'unavailable' : !currentMaster || !joined.length ? 'metadata-unavailable' : quoteFresh ? 'verified-snapshot' : 'reference-only',
    asOf, receivedAt: envelope?.receivedAt ?? null, quoteTimestamp: envelope?.quoteTimestamp ?? null,
    metadataSource: metadata?.source ?? null, metadataFetchedAt: metadata?.fetchedAt ?? null,
    expiry, calls, puts, spread, oi: { calls: walls('CE'), puts: walls('PE'), gammaSqueeze: 'UNVERIFIED',
      explanation: 'Reported OI/baseline changes are context, not proof of short covering, dealer gamma or writer positioning. No historical OI replay is available.' },
    limitations: ['No Thursday expiry or fixed lot-size assumption: join the exact symbol to the current FYERS contract master.',
      'Index price ratios are not leverage or return multipliers. Index volume is not a tradable-contract volume.',
      'A spot stop or target cannot be converted into an option premium stop/target without actual contract pricing.',
      'Positive PE deltas are rejected rather than silently sign-corrected. Missing Greeks remain unavailable.',
      'Options are manual-verification references only; this application does not place orders.'] };
}
export type TandemOptionSummary = ReturnType<typeof summarizeTandemOptions>;
