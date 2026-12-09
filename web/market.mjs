export const tickerPattern = /^[A-Z][A-Z0-9.]{0,9}$/;
export const datePattern = /^20\d{2}-\d{2}-\d{2}$/;
export const quickTickers = ['SPY', 'QQQ', 'SPX'];
export const staleAfter = 30_000;
export const quoteRefreshInterval = 15_000;

export function quoteRefreshDue(quote, nextCheck, now) {
  return now >= nextCheck && (!quote || quote.previous || now - quote.time >= quoteRefreshInterval);
}

export function marketDate(date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' }).format(date);
}

export function parseContract(ticker) {
  if (typeof ticker !== 'string') return null;
  const parts = /^O:([A-Z][A-Z0-9.]{0,9})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/.exec(ticker);
  if (!parts) return null;
  const [, root, year, month, day, side, value] = parts;
  const expiry = `20${year}-${month}-${day}`;
  const date = new Date(expiry);
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== expiry) return null;
  return { ticker, root, expiry, side, strike: Number(value) / 1000 };
}

export function seriesLabel(root) {
  if (root === 'SPX') return 'SPX · AM';
  if (root === 'SPXW') return 'SPXW · PM';
  return root;
}

export function buildSeries(contracts) {
  const series = new Map();
  for (const contract of contracts) {
    const { root, expiry, strike, side } = contract;
    const id = expiry + '/' + root;
    if (!series.has(id)) series.set(id, { id, root, label: seriesLabel(root), strikes: new Map() });
    const { strikes } = series.get(id);
    if (!strikes.has(strike)) strikes.set(strike, { strike });
    strikes.get(strike)[side === 'C' ? 'call' : 'put'] = contract;
  }
  return [...series.values()].sort((a, b) => a.id.localeCompare(b.id)).map(({ strikes, ...group }) => ({
    ...group, rows: [...strikes.values()].sort((a, b) => a.strike - b.strike),
  }));
}

export function preferredSeries(groups, selectedId) {
  return groups.find(group => group.id === selectedId)
    ?? groups.find(group => group.root === 'SPXW')
    ?? groups[0];
}

export function readQuote(row) {
  const { sym: ticker, bp, ap, bs, as, t: time, q: seq } = row;
  if (row.ev !== 'Q' || !parseContract(ticker) || !Number.isFinite(time) || time <= 0) return null;
  const bid = Number.isFinite(bp) && bp > 0 ? bp : null;
  const ask = Number.isFinite(ap) && ap > 0 ? ap : null;
  const bidSize = bid !== null && Number.isSafeInteger(bs) && bs > 0 ? bs : null;
  const askSize = ask !== null && Number.isSafeInteger(as) && as > 0 ? as : null;
  const valid = bid !== null && ask !== null && ask >= bid && bidSize !== null && askSize !== null;
  return {
    ticker, bid, ask, bidSize, askSize, time, seq: Number.isSafeInteger(seq) ? seq : null,
    mid: valid ? (bid + ask) / 2 : null, spread: valid ? ask - bid : null,
  };
}

export function keepQuote(quotes, quote) {
  if (!quote) return false;
  const old = quotes.get(quote.ticker);
  if (old && (old.time > quote.time ||
    (old.time === quote.time && old.seq !== null && quote.seq !== null && old.seq >= quote.seq))) return false;
  quotes.set(quote.ticker, quote);
  return true;
}
