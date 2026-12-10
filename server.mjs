import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { parseContract, tickerPattern } from './web/market.mjs';
import { Tape, indexChartTime } from './lib/feed.mjs';
import { createMassive, RequestError, superseded } from './lib/massive.mjs';

const staticFiles = new Map([['/', ['index.html', 'text/html']]]);
for (const [extension, type, names] of [
  ['css', 'text/css', ['style', 'chart', 'surface']],
  ['mjs', 'text/javascript', [
    'app', 'market', 'demo', 'insights', 'insight-view', 'option-sessions',
    'chart-view', 'chart-data', 'surface-3d',
  ]],
]) {
  for (const name of names) {
    const file = name + '.' + extension;
    staticFiles.set('/' + file, [file, type]);
  }
}

async function readBody(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 48_000) throw new RequestError('input', 'Request is too large.', 413);
  }
  try { return JSON.parse(body); }
  catch { throw new RequestError('input', 'Invalid request.'); }
}

export function createTerminal({
  key: initialKey = '', Socket = WebSocket, request = fetch, connectionReleaseMs = 15_000, now = Date.now,
} = {}) {
  let key = initialKey.trim();
  let discovery = new AbortController();
  let idle;
  let quoteOwner;
  let closing = false;
  const quoteClients = new Set();
  const pendingQuotes = new Map();
  let scheduledPush;
  let resetQueued = false;
  const pendingStocks = new Set();
  let stockResetQueued = false;
  let secondsBackfill = false;
  const pendingSeconds = new Map();
  const indexHours = new Map();
  const tape = new Tape(Socket, connectionReleaseMs, 'options', queueQuote);
  const stocks = new Tape(Socket, connectionReleaseMs, 'stocks', (_quote, ticker) => {
    if (ticker) pendingStocks.add(ticker);
    else stockResetQueued = true;
    schedulePush();
  }, queueSecond);
  const indices = new Tape(Socket, connectionReleaseMs, 'indices', undefined, queueSecond);
  const feeds = [tape, stocks, indices];
  const massive = createMassive(request, now);

  function streamEvent(data, name) {
    const event = name ? 'event: ' + name + '\n' : '';
    return event + 'data: ' + JSON.stringify(data) + '\n\n';
  }

  function stockEvent(ticker) {
    return streamEvent({
      ticker, trade: stocks.quotes.get(ticker) ?? null, nbbo: stocks.nbbo.get(ticker) ?? null,
    }, 'stock');
  }

  function stockSnapshot() {
    return stocks.nbboTickers.size ? [...stocks.nbboTickers].map(stockEvent).join('') : stockEvent(null);
  }

  function streamSnapshot() {
    return streamEvent({ quotes: [...tape.quotes.values()], reset: true }) + stockSnapshot();
  }

  function queueSecond(symbol, bar) {
    if (!quoteClients.size) return;
    if (!bar) secondsBackfill = true;
    else if (symbol !== 'I:SPX' || indexChartTime(bar.time, indexHours)) {
      const ticker = symbol === 'I:SPX' ? 'SPX' : symbol;
      pendingSeconds.set(ticker + '/' + bar.time, { ticker, ...bar });
    }
    schedulePush();
  }

  function queueQuote(quote) {
    if (!quoteClients.size) return;
    if (quote) pendingQuotes.set(quote.ticker, quote);
    else {
      pendingQuotes.clear();
      resetQueued = true;
    }
    schedulePush();
  }

  function schedulePush() {
    if (scheduledPush || !quoteClients.size) return;
    scheduledPush = setImmediate(() => {
      scheduledPush = undefined;
      const quotes = pendingQuotes.size || resetQueued
        ? streamEvent({ quotes: [...pendingQuotes.values()], reset: resetQueued }) : '';
      const bars = [...pendingSeconds.values()].filter(bar => bar.ticker === 'SPX'
        ? indices.secondSymbols.has('I:SPX') : stocks.secondSymbols.has(bar.ticker));
      const candles = bars.length || secondsBackfill ? streamEvent({ bars, backfill: secondsBackfill }, 'seconds') : '';
      const stockUpdates = stockResetQueued ? stockSnapshot()
        : [...pendingStocks].filter(ticker => stocks.nbboTickers.has(ticker)).map(stockEvent).join('');
      const data = quotes + stockUpdates + candles;
      pendingQuotes.clear();
      resetQueued = false;
      stockResetQueued = false;
      pendingStocks.clear();
      secondsBackfill = false;
      pendingSeconds.clear();
      if (data) for (const response of quoteClients) sendQuoteEvent(response, data);
    });
  }

  function sendQuoteEvent(response, data) {
    if (response.destroyed || response.writableEnded || response.writableNeedDrain) return;
    if (!response.write(data)) {
      // Discard intermediate deltas for a slow tab and seed it from current state.
      response.once('drain', () => sendQuoteEvent(response, streamSnapshot() + streamEvent({ bars: [], backfill: true }, 'seconds')));
    }
  }

  function openQuoteStream(response) {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    quoteClients.add(response);
    sendQuoteEvent(response, streamSnapshot());
    const heartbeat = setInterval(() => sendQuoteEvent(response, ': keepalive\n\n'), 15_000).unref();
    response.once('close', () => {
      clearInterval(heartbeat);
      quoteClients.delete(response);
    });
  }

  function cancelDiscovery() {
    discovery.abort();
    discovery = new AbortController();
    massive.clearCache();
  }

  function pauseTape() {
    quoteOwner = undefined;
    for (const feed of feeds) feed.reset('demo', key);
    cancelDiscovery();
  }

  const server = createServer(async (req, res) => {
    const host = '127.0.0.1:' + server.address()?.port;
    const origin = 'http://' + host;
    const reply = (status, data, type = 'application/json') => {
      res.writeHead(status, {
        'Content-Type': type + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      });
      res.end(type === 'application/json' ? JSON.stringify(data) : data);
    };
    try {
      if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin) ||
          req.headers['sec-fetch-site'] === 'cross-site') return reply(403, { message: 'Local requests only.' });
      if (closing) return reply(503, { message: 'Bellwether is shutting down.' });
      const url = new URL(req.url, origin);
      const path = url.pathname;
      const asset = staticFiles.get(path);
      if (req.method === 'GET' && asset) {
        return reply(200, readFileSync(new URL('./web/' + asset[0], import.meta.url)), asset[1]);
      }
      if (req.method === 'GET' && path === '/api/config') return reply(200, { hasKey: !!key });
      if (req.method === 'GET' && path === '/api/quote-stream') {
        openQuoteStream(res);
        return;
      }
      if (req.method === 'POST' && path.startsWith('/api/')) {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') {
          return reply(403, { message: 'Use the local terminal to make changes.' });
        }
        const body = await readBody(req);
        if (!body || typeof body !== 'object') throw new RequestError('input', 'Invalid request.');
        if (path === '/api/key' || path === '/api/retry') {
          if (path === '/api/key') {
            if (typeof body.key !== 'string' || body.key.length > 512 || /[^\x21-\x7E]/.test(body.key.trim())) {
              throw new RequestError('input', 'Enter a valid Massive key.');
            }
            key = body.key.trim();
            cancelDiscovery();
          }
          for (const feed of feeds) feed.reset(feed.mode, key);
          return reply(200, path === '/api/key' ? { hasKey: !!key } : {});
        }
        if (path === '/api/release') {
          if (typeof body.client === 'string' && body.client === quoteOwner) {
            clearTimeout(idle);
            idle = setTimeout(pauseTape, 1500).unref();
          }
          return reply(200, {});
        }
        if (path === '/api/quote-history') {
          if (!Array.isArray(body.tickers) || body.tickers.length > 48 || body.tickers.some(ticker => !parseContract(ticker))) {
            throw new RequestError('input', 'Invalid historical quote tickers.');
          }
          const session = { signal: discovery.signal, key };
          const data = await massive.quoteHistory(session, [...new Set(body.tickers)]);
          if (session.signal.aborted) throw superseded();
          return reply(200, data);
        }
        if (path === '/api/tape') {
          if (!['demo', 'live'].includes(body.mode)) throw new RequestError('mode', 'That quote mode is unavailable.');
          if (!Array.isArray(body.tickers) || body.tickers.length > 1000) throw new RequestError('input', 'Invalid subscriptions.');
          const tickers = body.mode === 'live' ? [...new Set(body.tickers.filter(parseContract))] : [];
          const stockTickers = body.stockTickers ?? [];
          if (!Array.isArray(stockTickers) || stockTickers.length > 10 ||
              stockTickers.some(ticker => typeof ticker !== 'string' || !tickerPattern.test(ticker))) {
            throw new RequestError('input', 'Invalid stock subscriptions.');
          }
          const nbboTickers = body.nbboTickers ?? (body.nbboTicker == null ? [] : [body.nbboTicker]);
          if (!Array.isArray(nbboTickers) || nbboTickers.length > 4 ||
              nbboTickers.some(ticker => ticker === 'SPX' || !stockTickers.includes(ticker))) {
            throw new RequestError('input', 'Invalid stock quote subscription.');
          }
          const chartTickers = body.chartTickers ?? [];
          if (!Array.isArray(chartTickers) || chartTickers.length > 5 ||
              chartTickers.some(ticker => typeof ticker !== 'string' || !tickerPattern.test(ticker) ||
                (ticker !== 'SPX' && !stockTickers.includes(ticker)))) {
            throw new RequestError('input', 'Invalid chart subscriptions.');
          }
          clearTimeout(idle);
          if (body.mode === 'live') {
            quoteOwner = typeof body.client === 'string' ? body.client : undefined;
            idle = setTimeout(pauseTape, 30_000).unref();
          } else {
            quoteOwner = undefined;
            cancelDiscovery();
          }
          const data = tape.update(body.mode, key, tickers);
          const liveStocks = body.mode === 'live';
          const stockData = stocks.update(body.mode, key, liveStocks ? stockTickers.filter(ticker => ticker !== 'SPX') : [],
            liveStocks ? [...new Set(nbboTickers)] : [], liveStocks ? chartTickers.filter(ticker => ticker !== 'SPX') : []);
          if (liveStocks && chartTickers.includes('SPX')) indices.update('live', key, ['I:SPX'], [], ['I:SPX']);
          else if (indices.mode === 'live') indices.reset('demo', key);
          return reply(200, { ...data, stocks: stockData });
        }
      }
      const load = req.method === 'GET' && massive.routes.get(path);
      if (load) {
        const ticker = url.searchParams.get('ticker') ?? '';
        if (!tickerPattern.test(ticker)) throw new RequestError('input', 'Invalid ticker.');
        const session = { signal: discovery.signal, key };
        const data = await load(session, ticker, url.searchParams);
        if (session.signal.aborted) throw superseded();
        return reply(200, data);
      }
      reply(404, { message: 'Not found.' });
    } catch (error) {
      if (error instanceof RequestError) reply(error.status, { code: error.code, message: error.message });
      else reply(502, { code: 'provider', message: 'The request could not be completed. Try again.' });
    }
  });
  function stopFeeds() {
    for (const response of quoteClients) response.end();
    quoteClients.clear();
    clearImmediate(scheduledPush);
    clearTimeout(idle);
    discovery.abort();
    for (const feed of feeds) feed.reset('demo', '');
  }
  server.shutdown = () => {
    closing = true;
    stopFeeds();
    server.close();
  };
  server.on('close', stopFeeds);
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.BELLWETHER_PORT ?? 4177);
  const terminal = createTerminal({ key: process.env.MASSIVE_API_KEY || process.env.POLYGON_API_KEY || '' });
  process.once('SIGINT', terminal.shutdown);
  process.once('SIGTERM', terminal.shutdown);
  terminal.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? 'Bellwether port is already in use.' : 'Could not start Bellwether.');
    process.exitCode = 1;
  });
  terminal.listen(port, '127.0.0.1', () => {
    const url = 'http://127.0.0.1:' + terminal.address().port;
    console.log('Bellwether is running at ' + url + ' · Ctrl-C to stop');
    if (process.argv.includes('--open')) spawn('/usr/bin/open', [url], { stdio: 'ignore' }).unref();
  });
}
