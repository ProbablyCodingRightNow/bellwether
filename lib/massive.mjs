import { datePattern, marketDate, parseContract } from '../web/market.mjs';
import { monthsBefore, snapshotPoint, stockSessionDate } from '../web/insights.mjs';
import { aggregateStart, intradayInterval } from '../web/chart-data.mjs';
import {
  easternTime, isEarlyClose, normalizeHistoricalQuote,
  previousTradingDate, quoteAvailability, quotePhase, quoteWindow,
} from '../web/option-sessions.mjs';
import { feedMessages, indexChartTime, readChartBar, readStockQuote } from './feed.mjs';

const restOrigin = 'https://api.massive.com';
const optionsPath = '/v3/reference/options/contracts';

export class RequestError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    Object.assign(this, { code, status });
  }
}

export const superseded = () => new RequestError('session', 'The discovery session changed. Retry this request.', 409);

export function createMassive(request, now) {
  const cache = new Map();
  const quoteCache = new Map();

  async function massive(session, path, params) {
    if (session.signal.aborted) throw superseded();
    if (!session.key) throw new RequestError('key', feedMessages.key, 401);
    const url = new URL(path, restOrigin);
    if (url.origin !== restOrigin) throw new RequestError('provider', 'Massive returned an invalid page link.', 502);
    url.searchParams.delete('apiKey');
    for (const [name, value] of Object.entries(params ?? {})) url.searchParams.set(name, value);
    let response;
    try {
      response = await request(url, {
        headers: { Authorization: 'Bearer ' + session.key },
        signal: AbortSignal.any([session.signal, AbortSignal.timeout(10_000)]), redirect: 'error',
      });
    } catch {
      if (session.signal.aborted) throw superseded();
      throw new RequestError('network', 'Massive REST unavailable. Check your connection and retry.', 502);
    }
    if ([401, 403].includes(response.status)) throw new RequestError('entitlement', feedMessages.entitlement, 403);
    if (!response.ok) throw new RequestError('provider', 'Massive REST returned an error. Try again.', 502);
    const data = await response.json();
    if (/auth|entitl|forbidden/i.test(data.status ?? '')) throw new RequestError('entitlement', feedMessages.entitlement, 403);
    if (data.status === 'ERROR') throw new RequestError('provider', 'Massive REST returned an error. Try again.', 502);
    return data;
  }

  function cached(id, ttl, load, entries = cache, limit = 80) {
    const hit = entries.get(id);
    if (hit?.expires > Date.now()) return hit.promise;
    if (entries.size >= limit) entries.delete(entries.keys().next().value);
    const promise = load().catch(error => {
      if (entries.get(id)?.promise === promise) entries.delete(id);
      throw error;
    });
    entries.set(id, { expires: Date.now() + ttl, promise });
    return promise;
  }

  async function discoverExpiries(session, ticker, after) {
    const dates = new Set();
    const today = marketDate();
    const base = { underlying_ticker: ticker, expired: 'false', sort: 'expiration_date', order: 'asc', limit: '1000' };
    let last = after;
    let more = false;
    for (let i = 0; i < 4 && dates.size < 12; i++) {
      const data = await massive(session, optionsPath, {
        ...base, [last ? 'expiration_date.gt' : 'expiration_date.gte']: last || today,
      });
      const page = [...new Set((data.results ?? [])
        .map(item => item.expiration_date ?? parseContract(item.ticker)?.expiry)
        .filter(date => datePattern.test(date) && date >= today && date > last))].sort();
      if (!page.length) {
        more = false;
        break;
      }
      page.forEach(date => dates.add(date));
      last = page.at(-1);
      more = Boolean(data.next_url);
      if (!more) break;
    }
    return { expiries: [...dates].slice(0, 16), more: more || dates.size > 16 };
  }

  async function discoverChain(session, ticker, expiry) {
    let data = await massive(session, optionsPath, {
      underlying_ticker: ticker, expiration_date: expiry, expired: 'false', limit: '1000',
    });
    const contracts = new Map();
    const pages = new Set();
    while (true) {
      for (const item of data.results ?? []) {
        const contract = parseContract(item.ticker);
        if (contract?.expiry === expiry) contracts.set(contract.ticker, contract);
      }
      if (!data.next_url) break;
      if (pages.has(data.next_url)) throw new RequestError('provider', 'Massive returned a repeated page.', 502);
      pages.add(data.next_url);
      data = await massive(session, data.next_url);
    }
    return [...contracts.values()];
  }

  async function underlying(session, ticker) {
    let price, nanos, feed;
    if (ticker === 'SPX') {
      const data = await massive(session, '/v3/snapshot/indices', { ticker: 'I:SPX' });
      const value = data.results?.find(row => row.ticker === 'I:SPX');
      price = value?.value;
      nanos = value?.last_updated;
      feed = 'Massive Indices' + (value?.timeframe === 'DELAYED' ? ' · Delayed' : '');
    } else {
      const { results } = await massive(session, '/v2/last/trade/' + ticker);
      price = results?.p;
      nanos = results?.t;
      feed = 'Massive Stocks · Last trade';
    }
    return Number.isFinite(price) && price > 0 && Number.isFinite(nanos) && nanos > 0
      ? { price, time: Math.floor(nanos / 1e6), feed } : null;
  }

  async function latestStockQuote(session, ticker) {
    if (ticker === 'SPX') return null;
    const { results } = await massive(session, '/v3/quotes/' + ticker, {
      sort: 'timestamp', order: 'desc', limit: '1',
    });
    const quote = results?.[0];
    return quote ? readStockQuote(ticker, Math.floor(quote.sip_timestamp / 1e6), quote.sequence_number,
      quote.bid_price, quote.bid_size, quote.ask_price, quote.ask_size) : null;
  }

  async function dailyCloses(session, ticker) {
    const index = ticker === 'SPX';
    const symbol = index ? 'I:SPX' : ticker;
    const today = marketDate();
    const data = await massive(session, `/v2/aggs/ticker/${symbol}/range/1/day/${monthsBefore(today, 13)}/${today}`, {
      sort: 'asc', limit: '5000', ...(index ? {} : { adjusted: 'true' }),
    });
    const closes = new Map();
    for (const bar of data.results ?? []) {
      if (!Number.isFinite(bar.t) || !Number.isFinite(bar.c) || bar.c <= 0) continue;
      const date = index ? marketDate(new Date(bar.t)) : stockSessionDate(bar.t);
      closes.set(date, { date, close: bar.c });
    }
    return [...closes.values()];
  }

  async function chartBars(session, ticker, interval, tail = false) {
    const index = ticker === 'SPX';
    const symbol = index ? 'I:SPX' : ticker;
    const requestedAt = now();
    const today = marketDate(new Date(requestedAt));
    const daily = interval === '1d';
    const tailStart = tail ? aggregateStart(requestedAt - 90 * 60_000, interval) : null;
    const start = daily ? monthsBefore(today, 13) : tail ? tailStart
      : new Date(Date.parse(today) - 14 * 86_400_000).toISOString().slice(0, 10);
    const end = tail ? requestedAt : (index || daily ? today : stockSessionDate(requestedAt));
    const unit = daily ? '1/day' : (interval === '5m' ? '5' : '15') + '/minute';
    const data = await massive(session, `/v2/aggs/ticker/${symbol}/range/${unit}/${start}/${end}`, {
      sort: 'asc', limit: '50000', ...(index ? {} : { adjusted: 'true' }),
    });
    const hours = new Map();
    const bars = new Map();
    for (const { t, o, h, l, c, v } of data.results ?? []) {
      const bar = readChartBar(t, o, h, l, c, v);
      if (!bar) continue;
      const date = daily && !index ? stockSessionDate(t) : marketDate(new Date(t));
      if (!daily && index && !indexChartTime(t, hours)) continue;
      const time = daily ? Date.parse(date + 'T12:00:00Z') : t;
      bars.set(time, { ...bar, time });
    }
    return { bars: [...bars.values()].filter(bar => !tail || bar.time >= tailStart).sort((a, b) => a.time - b.time),
      feed: index ? 'Massive Indices · Regular session' : daily ? 'Massive Stocks · Regular session' : 'Massive Stocks · All sessions',
      ...(!daily ? { completeBefore: aggregateStart(requestedAt - 60_000, interval) } : {}),
      ...(tail ? { start: tailStart } : {}) };
  }

  async function chartSeconds(session, ticker, interval) {
    const end = now();
    const start = aggregateStart(end, interval) - intradayInterval[interval];
    const index = ticker === 'SPX';
    const symbol = index ? 'I:SPX' : ticker;
    const data = await massive(session, `/v2/aggs/ticker/${symbol}/range/1/second/${start}/${end}`, {
      sort: 'asc', limit: '5000', ...(index ? {} : { adjusted: 'true' }),
    });
    const hours = new Map();
    const bars = (data.results ?? []).map(({ t, o, h, l, c, v }) => readChartBar(t, o, h, l, c, v))
      .filter(bar => bar && bar.time >= start && bar.time <= end && (!index || indexChartTime(bar.time, hours)));
    return { bars, start };
  }

  const coveredSessions = { includeCurb: true };

  async function historicalQuote(session, contract, date, time) {
    if (!date) return null;
    const window = quoteWindow(contract, date, coveredSessions);
    if (!window) return null;
    // Massive does not publish Cboe index GTH quotes. A returned quote inside
    // Curb is evidence of coverage for that contract and timestamp.
    const index = ['SPX', 'SPXW', 'SPXO'].includes(contract.root);
    for (const segment of [...window.segments].reverse()) {
      if ((index && segment.phase === 'gth') || segment.start > time) continue;
      const upper = (time < segment.end
        ? BigInt(time) * 1_000_000n + 999_999n
        : BigInt(segment.end) * 1_000_000n - 1n).toString();
      const found = await cached(`quote/${contract.ticker}/${date}/${segment.start}`,
        time >= segment.end ? 300_000 : 10_000, async () => {
          const seen = new Set();
          let data = await massive(session, '/v3/quotes/' + contract.ticker, {
            'timestamp.gte': (BigInt(segment.start) * 1_000_000n).toString(),
            'timestamp.lte': upper, sort: 'timestamp', order: 'desc', limit: '25',
          });
          while (true) {
            for (const row of data.results ?? []) {
              const quote = normalizeHistoricalQuote(contract.ticker, row);
              if (quote && quote.time <= time && quotePhase(window, quote.time) === segment.phase) {
                return { ...quote, sessionDate: date, phase: segment.phase };
              }
            }
            if (!data.next_url || seen.has(data.next_url)) return null;
            seen.add(data.next_url);
            data = await massive(session, data.next_url);
          }
        }, quoteCache, 550);
      if (found) return found;
    }
    return null;
  }

  async function quoteHistory(session, tickers) {
    const time = now();
    const contracts = tickers.map(parseContract);
    const quotes = [];
    const errors = [];
    // Bound simultaneous per-contract REST requests when a new chain becomes visible.
    for (let i = 0; i < contracts.length; i += 6) {
      if (session.signal.aborted) throw superseded();
      const results = await Promise.allSettled(contracts.slice(i, i + 6).map(async contract => {
        const { currentDate, previousDate } = quoteAvailability(contract, time);
        if (currentDate) {
          const last = await historicalQuote(session, contract, currentDate, time);
          if (last) return { ...last, previous: false };
        }
        const last = await historicalQuote(session, contract, previousDate, time);
        return last && { ...last, previous: true };
      }));
      for (const result of results) {
        if (result.status === 'rejected') errors.push(result.reason);
        else if (result.value) quotes.push(result.value);
      }
      if (errors.some(error => error.code === 'entitlement' || error.code === 'key')) throw errors[0];
    }
    if (!quotes.length && errors.length) throw errors[0];
    return { quotes, partial: errors.length > 0 };
  }

  async function precedingIV(session, ticker, expiries, date, time, chain) {
    const path = '/options/v1/analytics';
    const asOfLimit = time < easternTime(date, isEarlyClose(date) ? 12 : 15, 45)
      ? previousTradingDate(date) : date;
    const symbols = ticker === 'SPX' ? ['SPX', 'I:SPX'] : [ticker];
    let sample;
    let symbol;
    for (symbol of symbols) {
      const data = await cached(`iv-date/${symbol}/${asOfLimit}`, 60_000, () => massive(session, path, {
        underlying_ticker: symbol, 'date.lte': asOfLimit, sort: 'date.desc', limit: '1',
        fields: 'date,underlying_price',
      }));
      sample = data.results?.find(row => datePattern.test(row.date) && row.date <= asOfLimit);
      if (sample) break;
    }
    if (!sample) {
      throw new RequestError('unavailable', 'No published pre-close IV snapshot is available for this symbol.', 404);
    }
    const asOf = sample.date;
    const lists = await Promise.all(expiries.map(expiry => cached(`iv/${symbol}/${asOf}/${expiry}/${chain}`, 120_000, async () => {
      const points = new Map();
      const seen = new Set();
      let data = await massive(session, path, {
        underlying_ticker: symbol, date: asOf, expiration_date: expiry, limit: '50000',
        fields: 'date,ticker,underlying_price,implied_volatility,delta,gamma,theta,vega,rho,open_interest',
      });
      while (true) {
        for (const item of data.results ?? []) {
          if (item.date !== asOf) continue;
          const validSpot = Number.isFinite(item.underlying_price) && item.underlying_price > 0;
          if (!chain && !validSpot) continue;
          const point = snapshotPoint({
            details: { ticker: item.ticker }, implied_volatility: item.implied_volatility,
            open_interest: item.open_interest, greeks: item,
          });
          if (!point || point.expiry !== expiry) continue;
          const ratio = point.strike / item.underlying_price;
          if (chain || (ratio >= .8875 && ratio <= 1.1125)) points.set(point.ticker, { ...point, spot: validSpot ? item.underlying_price : null });
        }
        if (!data.next_url) break;
        if (seen.has(data.next_url)) throw new RequestError('provider', 'Massive returned a repeated page.', 502);
        seen.add(data.next_url);
        data = await massive(session, data.next_url);
      }
      return [...points.values()];
    })));
    const points = lists.flat();
    return {
      source: 'pre-close', asOf, sampleTime: easternTime(asOf, isEarlyClose(asOf) ? 12 : 15, 45),
      spot: points[0]?.spot ?? sample.underlying_price ?? null, points, retrieved: now(),
      missing: expiries.filter((_, i) => !lists[i].some(point => point.iv != null)),
    };
  }

  async function volatilityPage(session, ticker, expiry, min, max) {
    const symbol = ticker === 'SPX' ? 'I:SPX' : ticker;
    const points = new Map();
    const seen = new Set();
    let data = await massive(session, '/v3/snapshot/options/' + symbol, {
      expiration_date: expiry, ...(min != null && { 'strike_price.gte': min, 'strike_price.lte': max }), limit: '250',
    });
    while (true) {
      for (const item of data.results ?? []) {
        const point = snapshotPoint(item);
        if (point?.expiry === expiry && (min == null || (point.strike >= min && point.strike <= max))) points.set(point.ticker, point);
      }
      if (!data.next_url) break;
      if (seen.has(data.next_url)) throw new RequestError('provider', 'Massive returned a repeated page.', 502);
      seen.add(data.next_url);
      data = await massive(session, data.next_url);
    }
    return { points: [...points.values()], retrieved: Date.now() };
  }

  async function volatility(session, ticker, params) {
    const expiries = [...new Set(params.getAll('expiry'))];
    const spot = Number(params.get('spot'));
    const chain = params.get('scope') === 'chain';
    if (chain && expiries.length !== 1) throw new RequestError('input', 'Select one expiry for chain metrics.');
    if (!expiries.length || expiries.length > 8 || expiries.some(date => !datePattern.test(date))) {
      throw new RequestError('input', 'Invalid volatility expiries.');
    }
    const validSpot = Number.isFinite(spot) && spot > 0 && spot < 100_000;
    if (params.get('mode') === 'auto') {
      const time = now();
      const date = marketDate(new Date(time));
      const window = quoteWindow({ root: ticker }, date, coveredSessions);
      const phase = window && quotePhase(window, time);
      if ((!chain && !validSpot) || !['regular', 'curb'].includes(phase)) {
        return precedingIV(session, ticker, expiries, date, time, chain);
      }
    }
    if (!chain && !validSpot) throw new RequestError('input', 'Invalid volatility range.');
    const min = chain ? null : Math.floor(spot * .8875);
    const max = chain ? null : Math.ceil(spot * 1.1125);
    const results = await Promise.allSettled(expiries.map(expiry => cached(
      `${ticker}/vol/${expiry}/${min}/${max}`, chain ? 5000 : 25_000, () => volatilityPage(session, ticker, expiry, min, max),
    )));
    const pages = results.filter(item => item.status === 'fulfilled').map(item => item.value);
    if (!pages.length) throw results[0].reason;
    return {
      source: 'live', spot: validSpot ? spot : null, points: pages.flatMap(page => page.points),
      retrieved: Math.min(...pages.map(page => page.retrieved)),
      missing: expiries.filter((_, i) => results[i].status === 'rejected'),
    };
  }

  const chain = (session, ticker, expiry) =>
    cached(ticker + '/' + expiry, 120_000, () => discoverChain(session, ticker, expiry));

  const routes = new Map([
    ['/api/expiries', async (session, ticker, params) => {
      const after = params.get('after') ?? '';
      const include = params.get('include') ?? '';
      if ([after, include].some(date => date && !datePattern.test(date))) {
        throw new RequestError('input', 'Invalid expiry.');
      }
      const today = marketDate();
      const page = await cached(ticker + '/' + today + '/expiries/' + after, 60_000,
        () => discoverExpiries(session, ticker, after));
      if (include >= today && !page.expiries.includes(include) && (await chain(session, ticker, include)).length) {
        return { ...page, selected: include };
      }
      return page;
    }],
    ['/api/chain', async (session, ticker, params) => {
      const expiry = params.get('expiry') ?? '';
      if (!datePattern.test(expiry)) throw new RequestError('input', 'Invalid expiry.');
      return { contracts: await chain(session, ticker, expiry) };
    }],
    ['/api/history', async (session, ticker) => ({
      closes: await cached(ticker + '/daily/' + marketDate(), 120_000, () => dailyCloses(session, ticker)),
    })],
    ['/api/bars', (session, ticker, params) => {
      const interval = params.get('interval');
      const intraday = Object.hasOwn(intradayInterval, interval);
      if (!intraday && interval !== '1d') throw new RequestError('input', 'Invalid chart interval.');
      if (intraday && params.get('seconds') === '1') {
        return cached(`seconds/${ticker}/${interval}`, 1000, () => chartSeconds(session, ticker, interval));
      }
      const tail = intraday && params.get('tail') === '1';
      return cached(`bars/${ticker}/${interval}/${tail}`, tail ? 1000 : 20_000, () => chartBars(session, ticker, interval, tail));
    }],
    ['/api/stock-quote', async (session, ticker) => ({
      quote: await cached(ticker + '/nbbo', 5000, () => latestStockQuote(session, ticker)),
    })],
    ['/api/volatility', volatility],
    ['/api/underlying', async (session, ticker) => ({
      underlying: await cached(ticker + '/price', 10_000, () => underlying(session, ticker)),
    })],
  ]);

  function clearCache() {
    cache.clear();
    quoteCache.clear();
  }

  return { routes, quoteHistory, clearCache };
}
