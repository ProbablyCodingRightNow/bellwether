import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priceReturns, stockSessionDate, snapshotPoint, surfaceRows } from '../web/insights.mjs';

test('regular-session returns use actual SPY closes and the selected period baselines', () => {
  const closes = [
    ['2025-12-08', 683.63], ['2025-12-09', 683.04], ['2025-12-31', 681.92], ['2026-01-02', 683.17],
    ['2026-11-06', 735.29], ['2026-11-09', 752.69], ['2026-12-01', 739.05], ['2026-12-02', 738.86],
    ['2026-12-03', 739.18], ['2026-12-04', 728.08], ['2026-12-07', 721.14], ['2026-12-08', 724.36],
  ].map(([date, close]) => ({ date, close }));
  const values = priceReturns([...closes].reverse());
  assert.deepEqual(values.map(item => item.base?.date), [
    '2026-12-07', '2026-12-04', '2026-12-03', '2026-12-01', '2026-11-09', '2026-01-02', '2025-12-09',
  ]);
  assert.deepEqual(values.map(item => (item.value * 100).toFixed(2)), [
    '0.45', '-0.51', '-2.00', '-1.99', '-3.76', '6.03', '6.05',
  ]);
  assert.ok(values.every(item => item.latest?.close === 724.36));
  assert.ok(priceReturns(closes.slice(-1)).every(item => item.value === null));
  assert.ok(priceReturns([]).every(item => item.value === null));
});

test('stock timestamps follow the new overnight trade date without changing older bars', () => {
  const date = iso => stockSessionDate(Date.parse(iso));
  assert.equal(date('2026-12-07T02:00:00Z'), '2026-12-07');
  assert.equal(date('2026-12-08T01:00:00Z'), '2026-12-07');
  assert.equal(date('2026-12-04T05:00:00Z'), '2026-12-04');
});

test('IV surface selects actual strikes and separates root, expiry and side', () => {
  const snap = (ticker, iv) => snapshotPoint({ details: { ticker }, implied_volatility: iv, open_interest: 5 });
  const rows = surfaceRows([
    snap('O:SPX261218C06800000', .21), snap('O:SPXW261218C06800000', .25),
    snap('O:SPXW261218P06800000', .28), snap('O:SPXW261218C06630000', .32),
    snap('O:SPXW261221C06800000', null),
  ], 6800, 'C');
  assert.deepEqual(rows.map(row => [row.root, row.cells[4]?.iv]), [['SPX', .21], ['SPXW', .25], ['SPXW', undefined]]);
  assert.equal(rows[1].cells[3].strike, 6630);
  assert.equal(rows[1].cells[2], null);
  assert.ok(!('bid' in rows[1].cells[4]));
});

test('REST history and IV use the asset-specific ticker and never start a quote socket', async t => {
  const { createTerminal } = await import('../server.mjs');
  const { marketDate } = await import('../web/market.mjs');
  const expiry = marketDate();
  const tail = expiry.slice(2).replaceAll('-', '') + 'C06800000';
  const requests = [];
  const terminal = createTerminal({
    key: 'fixture',
    Socket: class { constructor() { assert.fail('REST started an options socket'); } },
    request: async (url, { headers }) => {
      requests.push(url);
      assert.equal(headers.Authorization, 'Bearer fixture');
      if (url.pathname.startsWith('/v2/aggs/')) {
        return Response.json({ results: [{ c: 6800, t: Date.parse('2026-12-07T05:00:00Z') }] });
      }
      if (url.searchParams.has('cursor')) {
        return Response.json({ results: [{ details: { ticker: 'O:SPXW' + tail }, implied_volatility: .21 }] });
      }
      assert.equal(url.pathname, '/v3/snapshot/options/I:SPX');
      assert.equal(url.searchParams.get('expiration_date'), expiry);
      assert.ok(+url.searchParams.get('strike_price.gte') < 6800);
      assert.ok(+url.searchParams.get('strike_price.lte') > 6800);
      return Response.json({
        results: [{ details: { ticker: 'O:SPX' + tail }, implied_volatility: .19, last_quote: { bid: 123 } }],
        next_url: 'https://api.massive.com/v3/snapshot/options/I:SPX?cursor=next',
      });
    },
  });
  t.after(() => terminal.close());
  await new Promise(resolve => terminal.listen(0, '127.0.0.1', resolve));
  const api = 'http://127.0.0.1:' + terminal.address().port + '/api/';
  const get = async path => {
    const response = await fetch(api + path);
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.deepEqual((await get('history?ticker=SPX')).closes, [{ date: '2026-12-07', close: 6800 }]);
  await get('history?ticker=SPY');
  assert.match(requests[0].pathname, /I:SPX\/range\/1\/day/);
  assert.equal(requests[0].searchParams.get('adjusted'), null);
  assert.equal(requests[1].searchParams.get('adjusted'), 'true');
  const surface = await get('volatility?ticker=SPX&expiry=' + expiry + '&spot=6800');
  assert.deepEqual(surface.points.map(point => [point.root, point.iv]), [['SPX', .19], ['SPXW', .21]]);
  assert.ok(!('last_quote' in surface.points[0]));
  assert.equal(surface.missing.length, 0);
});

test('out-of-the-money view uses puts below spot, calls above, and retains boundary strikes', () => {
  const point = (strikeCode, side) => snapshotPoint({
    details: { ticker: 'O:SPY261218' + side + strikeCode }, implied_volatility: .23,
  });
  const [row] = surfaceRows([
    point('00097500', 'P'), point('00100000', 'C'), point('00101250', 'C'), point('00102500', 'P'),
  ], 100, 'OTM');
  assert.equal(row.cells[3]?.side, 'P');
  assert.equal(row.cells[4]?.strike, 100);
  assert.equal(row.cells[5]?.strike, 101.25);
});

test('chain Greeks cover the full expiry and retain signed and missing values', async t => {
  const { createTerminal } = await import('../server.mjs');
  const { easternTime } = await import('../web/option-sessions.mjs');
  const expiry = '2026-12-18';
  const terminal = createTerminal({
    key: 'fixture',
    now: () => easternTime('2026-12-09', 11),
    request: async url => {
      assert.equal(url.pathname, '/v3/snapshot/options/I:SPX');
      assert.equal(url.searchParams.get('expiration_date'), expiry);
      assert.equal(url.searchParams.get('strike_price.gte'), null);
      return Response.json({ results: [
        { details: { ticker: 'O:SPX261218C06800000' }, implied_volatility: .20, greeks: { delta: .4, gamma: .0006, theta: -.8, vega: 2 }, open_interest: 0 },
        { details: { ticker: 'O:SPXW261218P06800000' }, implied_volatility: .21, greeks: { delta: -.4, gamma: 0, theta: -.75, vega: 2.5 }, open_interest: 70 },
      ] });
    },
  });
  await new Promise(resolve => terminal.listen(0, '127.0.0.1', resolve));
  t.after(() => terminal.shutdown());
  const response = await fetch('http://127.0.0.1:' + terminal.address().port + '/api/volatility?ticker=SPX&scope=chain&mode=auto&expiry=' + expiry);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.source, 'live');
  assert.deepEqual(result.points.map(({ ticker, delta, gamma, theta, vega, rho, iv, openInterest }) =>
    [ticker, delta, gamma, theta, vega, rho, iv, openInterest]), [
    ['O:SPX261218C06800000', .4, .0006, -.8, 2, null, .20, 0],
    ['O:SPXW261218P06800000', -.4, 0, -.75, 2.5, null, .21, 70],
  ]);
});
