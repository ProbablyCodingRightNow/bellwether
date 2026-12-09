import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseContract, buildSeries, preferredSeries, readQuote, keepQuote } from '../web/market.mjs';
import { createTerminal } from '../server.mjs';

const am = 'O:SPX261218C06800000';
const pm = 'O:SPXW261218C06800000';
const event = (sym, bp, t, q = 1) => ({ ev: 'Q', sym, bp, ap: bp + 1, bs: 2, as: 4, t, q });

test('same expiry, strike and side in SPX and SPXW have independent series and quotes', () => {
  const series = buildSeries([am, pm].map(value => parseContract(value)));
  assert.deepEqual(series.map(({ label, rows }) => [label, rows[0].call.ticker]), [
    ['SPX · AM', am], ['SPXW · PM', pm],
  ]);
  const quotes = new Map();
  keepQuote(quotes, readQuote(event(am, 10, 1000)));
  keepQuote(quotes, readQuote(event(pm, 20, 1000)));
  keepQuote(quotes, readQuote(event(am, 2, 999)));
  keepQuote(quotes, readQuote(event(am, 2, 1000, 0)));
  assert.deepEqual([...quotes].map(([ticker, quote]) => [ticker, quote.bid]), [[am, 10], [pm, 20]]);
  assert.equal(parseContract('O:SPX260230C06800000'), null);
  assert.equal(readQuote({ ...event(am, 10, 1000), ap: 2 }).mid, null);
});

test('SPXW is the default on shared expiries and an exact series choice is restored', () => {
  const series = buildSeries([am, pm].map(value => parseContract(value)));
  assert.equal(preferredSeries(series)?.root, 'SPXW');
  assert.equal(preferredSeries(series, '2026-12-17/SPX')?.root, 'SPXW');
  assert.equal(preferredSeries(series, '2026-12-18/SPX')?.root, 'SPX');
  assert.equal(preferredSeries(series.slice(0, 1))?.root, 'SPX');
});

test('offline demo, upstream entitlement refusal, batching, and explicit mode isolation', async t => {
  let socket;
  let connections = 0;
  let upstreamRequests = 0;
  class FakeSocket extends EventTarget {
    readyState = 1;
    sent = [];
    constructor(url) {
      super();
      assert.equal(url, 'wss://socket.massive.com/options');
      socket = this;
      connections++;
    }
    send(data) { this.sent.push(JSON.parse(data)); }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
    message(...rows) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(rows) })); }
  }
  const terminal = createTerminal({
    key: 'session-test',
    Socket: FakeSocket,
    connectionReleaseMs: 0,
    request: async (url, options) => {
      upstreamRequests++;
      assert.equal(url.searchParams.get('underlying_ticker'), 'SPX');
      assert.equal(options.headers.Authorization, 'Bearer session-test');
      assert.equal(url.searchParams.has('apiKey'), false);
      return Response.json({ results: [{ ticker: am }, { ticker: pm }] });
    },
  });
  t.after(() => terminal.close());
  await new Promise(resolve => terminal.listen(0, '127.0.0.1', resolve));
  const host = 'http://127.0.0.1:' + terminal.address().port;
  const post = (path, body) => fetch(host + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: host }, body: JSON.stringify(body),
  }).then(r => r.json());
  const tape = (mode, tickers = [am, pm]) => post('/api/tape', { mode, tickers });
  assert.equal((await tape('demo')).state, 'demo');
  assert.equal(connections, 0);
  assert.equal(upstreamRequests, 0);
  const chain = await fetch(host + '/api/chain?ticker=SPX&expiry=2026-12-18').then(r => r.json());
  assert.deepEqual(chain.contracts.map(c => c.ticker), [am, pm]);
  assert.equal(upstreamRequests, 1);
  assert.equal((await tape('live')).state, 'connecting');
  socket.dispatchEvent(new Event('open'));
  socket.message({ ev: 'status', status: 'auth_success' });
  assert.equal((await tape('live')).state, 'waiting');
  assert.deepEqual(socket.sent.at(-1), { action: 'subscribe', params: 'Q.' + am + ',Q.' + pm });
  socket.message(event(am, 8, Date.now()), event(pm, 12, Date.now()));
  assert.deepEqual((await tape('live')).quotes.map(q => q.bid), [8, 12]);
  socket.message({ ev: 'status', status: 'not_authorized' });
  assert.equal((await tape('live')).state, 'entitlement');
  assert.equal((await tape('live')).mode, 'live');
  assert.equal(connections, 1);
  assert.deepEqual((await tape('demo')).quotes, []);
  assert.equal((await tape('live')).state, 'connecting');
  assert.deepEqual((await tape('live')).quotes, []);
  socket.message({ ev: 'status', status: 'max_connections' });
  assert.equal((await tape('live')).state, 'limit');
  assert.equal(connections, 2);
  await post('/api/retry', {});
  assert.equal((await tape('live')).state, 'connecting');
  assert.equal(connections, 3);
  assert.equal((await tape('delayed')).code, 'mode');
  assert.equal((await fetch(host + '/api/config').then(r => r.text())).includes('session-test'), false);
});

test('switching to Demo cancels an in-flight Massive discovery', async t => {
  let signal;
  let requestStarted;
  const started = new Promise(resolve => { requestStarted = resolve; });
  const terminal = createTerminal({
    key: 'session-test',
    request: async (_url, options) => {
      signal = options.signal;
      requestStarted();
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  });
  t.after(() => terminal.close());
  await new Promise(resolve => terminal.listen(0, '127.0.0.1', resolve));
  const host = 'http://127.0.0.1:' + terminal.address().port;
  const discovery = fetch(host + '/api/expiries?ticker=SPX');
  await started;
  const demo = await fetch(host + '/api/tape', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: host },
    body: JSON.stringify({ mode: 'demo', tickers: [] }),
  });
  assert.equal((await demo.json()).mode, 'demo');
  assert.equal(signal.aborted, true);
  assert.equal((await discovery).status, 409);
});
