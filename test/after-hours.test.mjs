import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTerminal } from '../server.mjs';
import { easternTime, quoteAvailability } from '../web/option-sessions.mjs';
import { parseContract, quoteRefreshDue, readQuote } from '../web/market.mjs';

const date = '2026-12-08';
const earlier = '2026-12-07';
const pm = 'O:SPXW261209C06800000';
const dayExpiry = 'O:SPXW261208C06800000';
const quoteAt = (time, bid, ask) => ({
  sip_timestamp: (BigInt(time) * 1_000_000n).toString(),
  bid_price: bid, ask_price: ask, bid_size: 2, ask_size: 3,
});

async function listen(t, options) {
  const server = createTerminal({ key: 'test-only', ...options });
  t.after(() => server.shutdown());
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  return 'http://127.0.0.1:' + server.address().port;
}

function fixture(t, now, request) {
  return listen(t, { now, request });
}

async function socketFixture(t) {
  const sockets = new Map();
  class RecordedSocket extends EventTarget {
    readyState = 1;
    sent = [];
    constructor(url) { super(); sockets.set(url.split('/').at(-1), this); }
    send(raw) { this.sent.push(JSON.parse(raw)); }
    message(rows) {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(rows) }));
    }
    close() {
      this.readyState = 3;
      this.dispatchEvent(new Event('close'));
    }
  }
  const origin = await listen(t, { Socket: RecordedSocket });
  const send = body => fetch(origin + '/api/tape', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body),
  }).then(response => response.json());
  const authenticate = () => {
    for (const socket of sockets.values()) {
      socket.dispatchEvent(new Event('open'));
      socket.message([{ ev: 'status', status: 'auth_success' }]);
    }
  };
  return { origin, sockets, send, authenticate };
}

test('the fallback keeps a whole quote and changes the trade date at GTH open', async t => {
  const curb = easternTime(date, 16, 45);
  const expireClose = easternTime(date, 15, 59);
  const postExpiry = easternTime(date, 16, 3);
  const rows = new Map([
    [pm, [quoteAt(curb, 3.15, undefined), quoteAt(curb - 5000, 3.10, 3.20)]],
    [dayExpiry, [quoteAt(postExpiry, 9, 10), quoteAt(expireClose, 1.1, 1.2)]],
  ]);
  let time = easternTime(date, 16, 50);
  const host = await fixture(t, () => time, async url => {
    assert.match(url.pathname, /^\/v3\/quotes\//);
    const ticker = url.pathname.split('/').at(-1);
    const lower = BigInt(url.searchParams.get('timestamp.gte'));
    const upper = BigInt(url.searchParams.get('timestamp.lte'));
    assert.equal(url.searchParams.get('order'), 'desc');
    return Response.json({ results: rows.get(ticker).filter(row =>
      BigInt(row.sip_timestamp) >= lower && BigInt(row.sip_timestamp) <= upper) });
  });
  const askHistory = () => fetch(host + '/api/quote-history', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: host },
    body: JSON.stringify({ tickers: [pm, dayExpiry] }),
  }).then(async response => {
    assert.equal(response.status, 200);
    return (await response.json()).quotes;
  });
  const liveCurb = await askHistory();
  assert.deepEqual(liveCurb.map(({ ticker, bid, ask, phase, previous }) => [ticker, bid, ask, phase, previous]), [
    [pm, 3.15, null, 'curb', false], [dayExpiry, 1.1, 1.2, 'regular', true],
  ]);
  time = easternTime(date, 20, 20);
  const later = await askHistory();
  assert.equal(later[0].previous, true);
  assert.equal(later[0].sessionDate, date);
  assert.equal(later[0].time, curb);
  assert.equal(quoteAvailability(parseContract(pm), time).currentDate, '2026-12-09');
  assert.equal(readQuote({ ev: 'Q', sym: pm, bp: 0, ap: 3.4, t: curb }).bid, null);
});

test('pre-close IV uses one published date and each returned sample spot', async t => {
  const expiry = '2026-12-09';
  const second = '2026-12-11';
  const host = await fixture(t, () => easternTime(date, 21), async url => {
    assert.equal(url.pathname, '/options/v1/analytics');
    if (url.searchParams.has('date.lte')) {
      assert.equal(url.searchParams.get('date.lte'), date);
      return Response.json({ results: [{ date: earlier, underlying_price: 6814 }] });
    }
    assert.equal(url.searchParams.get('date'), earlier);
    const requested = url.searchParams.get('expiration_date');
    return Response.json({ results: requested === expiry ? [
      { date, ticker: pm, underlying_price: 6900, implied_volatility: .8 },
      { date: earlier, ticker: pm, underlying_price: 6814, implied_volatility: .21 },
    ] : [] });
  });
  const response = await fetch(host + '/api/volatility?ticker=SPX&mode=auto&expiry=' + expiry + '&expiry=' + second);
  assert.equal(response.status, 200);
  const sample = await response.json();
  assert.equal(sample.source, 'pre-close');
  assert.equal(sample.asOf, earlier);
  assert.equal(sample.sampleTime, easternTime(earlier, 15, 45));
  assert.deepEqual(sample.missing, [second]);
  assert.deepEqual(sample.points.map(({ ticker, spot, iv }) => [ticker, spot, iv]), [[pm, 6814, .21]]);
});

test('stock intraday bars include overnight and extended trading timestamps', async t => {
  const times = [easternTime(date, 8), easternTime(date, 9, 30), easternTime(date, 16), easternTime(date, 21)];
  const bar = t => ({ t, o: 10, h: 12, l: 9, c: 11, v: 150 });
  const host = await fixture(t, () => easternTime(date, 21, 10), async url => {
    assert.match(url.pathname, /SPY\/range\/15\/minute/);
    assert.ok(url.searchParams.has('adjusted'));
    if (url.pathname.includes('/2026-')) assert.ok(url.pathname.endsWith('/2026-12-09'));
    return Response.json({ results: times.map(bar) });
  });
  const response = await fetch(host + '/api/bars?ticker=SPY&interval=15m');
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).bars.map(item => item.time), times);
  const tail = await fetch(host + '/api/bars?ticker=SPY&interval=15m&tail=1').then(r => r.json());
  assert.equal(tail.start, easternTime(date, 19, 30));
  assert.deepEqual(tail.bars.map(item => item.time), times.slice(-1));
});

test('Massive stock trades and minute signals arrive on a separate authenticated socket', async t => {
  const { sockets, send, authenticate } = await socketFixture(t);
  const live = { mode: 'live', stockTickers: ['QQQ', 'SPX'], nbboTicker: 'QQQ', tickers: [pm] };
  await send(live);
  assert.deepEqual([...sockets.keys()], ['options', 'stocks']);
  authenticate();
  const stock = sockets.get('stocks');
  assert.deepEqual(stock.sent.slice(-2), [
    { action: 'subscribe', params: 'T.QQQ,AM.QQQ' }, { action: 'subscribe', params: 'Q.QQQ' },
  ]);
  assert.equal(sockets.get('options').sent.at(-1).params, 'Q.' + pm);
  const time = easternTime(date, 21, 10);
  stock.message([
    { ev: 'T', sym: 'QQQ', p: 650, t: time, q: 12 },
    { ev: 'T', sym: 'QQQ', p: 649, t: time - 5000, q: 11 },
    { ev: 'AM', sym: 'QQQ', s: time },
    { ev: 'Q', sym: 'QQQ', bp: 650, bs: 301, ap: 650.05, as: 200, t: time, q: 41 },
    { ev: 'Q', sym: 'QQQ', bp: 650.01, bs: 17, t: time, q: 42 },
    { ev: 'Q', sym: 'QQQ', ap: 650.06, as: 500, t: time, q: 40 },
  ]);
  const data = await send(live);
  assert.equal(data.stocks.state, 'streaming');
  assert.deepEqual(data.stocks.trades.map(({ ticker, price, time }) => [ticker, price, time]), [['QQQ', 650, time]]);
  assert.equal(data.stocks.minutes.QQQ, 1);
  assert.deepEqual(data.stocks.nbbo, { ticker: 'QQQ', bid: 650.01, bidSize: 17, ask: null, askSize: null, time, seq: 42 });
  assert.equal((await send({ ...live, nbboTicker: null })).stocks.nbbo, null);
  assert.deepEqual(stock.sent.at(-1), { action: 'unsubscribe', params: 'Q.QQQ' });
  assert.deepEqual((await send({ mode: 'demo', tickers: [], stockTickers: ['QQQ'] })).stocks.trades, []);
  assert.equal(stock.readyState, 3);
});

test('the visible chain rechecks quiet or previous-session quotes at fifteen seconds', () => {
  const now = 45_000;
  assert.equal(quoteRefreshDue(null, 0, now), true);
  assert.equal(quoteRefreshDue({ time: 30_001 }, 0, now), false);
  assert.equal(quoteRefreshDue({ time: 30_000 }, 0, now), true);
  assert.equal(quoteRefreshDue({ time: 44_999, previous: true }, 0, now), true);
  assert.equal(quoteRefreshDue(null, now + 1, now), false);
});

test('option quotes, stock quotes, and live chart seconds are pushed without a second tape poll', async t => {
  const { origin, sockets, send, authenticate } = await socketFixture(t);
  await send({ mode: 'live', tickers: [pm], stockTickers: ['QQQ'], nbboTicker: 'QQQ', chartTickers: ['QQQ', 'SPX'] });
  authenticate();
  const stream = await fetch(origin + '/api/quote-stream', { signal: AbortSignal.timeout(3000) });
  assert.match(stream.headers.get('content-type'), /^text\/event-stream/);
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  async function event() {
    while (!buffer.includes('\n\n')) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      buffer += decoder.decode(value, { stream: true });
    }
    const end = buffer.indexOf('\n\n');
    const data = buffer.slice(0, end).split('\n').find(line => line.startsWith('data: '));
    const value = JSON.parse(data.slice(6));
    buffer = buffer.slice(end + 2);
    return value;
  }
  assert.deepEqual(await event(), { quotes: [], reset: true });
  assert.deepEqual(await event(), { ticker: 'QQQ', trade: null, nbbo: null });
  const time = easternTime(date, 10);
  sockets.get('options').message([
    { ev: 'Q', sym: pm, bp: 2.1, ap: 2.25, bs: 3, as: 4, t: time, q: 1 },
    { ev: 'Q', sym: pm, bp: 2.2, ap: 2.25, bs: 3, as: 4, t: time, q: 2 },
  ]);
  sockets.get('stocks').message([
    { ev: 'T', sym: 'QQQ', p: 650.01, t: time, q: 2 },
    { ev: 'Q', sym: 'QQQ', bp: 650, ap: 650.02, bs: 301, as: 100, t: time, q: 5 },
    { ev: 'A', sym: 'QQQ', s: time, o: 650, h: 650.04, l: 650, c: 650.03, v: 50 },
  ]);
  sockets.get('indices').message([{ ev: 'A', sym: 'I:SPX', s: time, o: 6900, h: 6901, l: 6900, c: 6901 }]);
  const delta = await event();
  assert.equal(delta.reset, false);
  assert.deepEqual(delta.quotes.map(item => [item.ticker, item.bid, item.time]), [[pm, 2.2, time]]);
  const stock = await event();
  assert.equal(stock.trade.price, 650.01);
  assert.equal(stock.nbbo.bidSize, 301);
  const seconds = await event();
  assert.deepEqual(seconds.bars.map(bar => [bar.ticker, bar.time, bar.close, bar.volume]), [
    ['QQQ', time, 650.03, 50], ['SPX', time, 6901, null],
  ]);
  await reader.cancel();
});

test('comparison NBBO subscriptions stay independent and are released by ticker', async t => {
  const { sockets, send, authenticate } = await socketFixture(t);
  const live = { mode: 'live', tickers: [], stockTickers: ['QQQ', 'ASTS', 'NVDA', 'SPY'], nbboTickers: ['QQQ', 'ASTS'] };
  await send(live);
  authenticate();
  const stocks = sockets.get('stocks');
  assert.deepEqual(stocks.sent.at(-1), { action: 'subscribe', params: 'Q.QQQ,Q.ASTS' });
  const time = easternTime(date, 10);
  stocks.message([
    { ev: 'Q', sym: 'QQQ', bp: 650, ap: 650.05, bs: 100, as: 250, t: time },
    { ev: 'Q', sym: 'ASTS', bp: 80.5, ap: 80.55, bs: 600, as: 700, t: time },
    { ev: 'Q', sym: 'NVDA', bp: 133, ap: 133.05, bs: 400, as: 200, t: time },
  ]);
  assert.deepEqual((await send(live)).stocks.nbboQuotes.map(quote => [quote.ticker, quote.bid]), [['QQQ', 650], ['ASTS', 80.5]]);
  assert.deepEqual((await send({ ...live, nbboTickers: ['QQQ'] })).stocks.nbboQuotes.map(quote => quote.ticker), ['QQQ']);
  assert.deepEqual(stocks.sent.at(-1), { action: 'unsubscribe', params: 'Q.ASTS' });
  assert.equal((await send({ ...live, nbboTickers: ['QQQ', 'ASTS', 'NVDA', 'SPY', 'AAPL'] })).code, 'input');
});
