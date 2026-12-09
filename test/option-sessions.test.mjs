import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  easternTime, isEarlyClose, latestCompletedTradingDate, normalizeHistoricalQuote,
  previousTradingDate, quotePhase, quoteSessionAt, quoteTradingDate, quoteWindow,
} from '../web/option-sessions.mjs';

const weekly = { root: 'SPXW', expiry: '2026-12-18' };
const monthly = { root: 'SPX', expiry: '2026-12-18' };
const equity = { root: 'AAPL', expiry: '2026-12-18' };
const utc = value => Date.parse(value);

test('Eastern session times remain fixed through the daylight-saving shift', () => {
  assert.equal(easternTime('2026-03-06', 9, 30), utc('2026-03-06T14:30:00Z'));
  assert.equal(easternTime('2026-03-09', 9, 30), utc('2026-03-09T13:30:00Z'));
});

test('a quiet regular open references the preceding completed equity session', () => {
  const monday = '2026-12-07';
  const when = easternTime(monday, 9, 31);
  assert.equal(quoteTradingDate(equity, when), monday);
  assert.equal(latestCompletedTradingDate(equity, when), '2026-12-04');
  assert.equal(quotePhase(quoteWindow(equity, monday), when), 'regular');
  assert.equal(quotePhase(quoteWindow(equity, monday), easternTime(monday, 16)), null);
});

test('Sunday SPX GTH rolls into Monday before midnight Eastern', () => {
  const sunday = '2026-12-06';
  const monday = '2026-12-07';
  const start = easternTime(sunday, 20, 15);
  const window = quoteWindow(weekly, monday);
  assert.equal(window.start, start);
  assert.equal(quoteTradingDate(weekly, start - 1), null);
  assert.equal(quoteTradingDate(weekly, start), monday);
  assert.equal(quoteTradingDate(weekly, easternTime(monday, 0)), monday);
  assert.equal(latestCompletedTradingDate(weekly, start), '2026-12-04');
  assert.equal(quotePhase(window, easternTime(monday, 9, 27)), null);
});

test('a holiday GTH segment clears under the following trade date', () => {
  const wednesday = '2026-11-25';
  const thursday = '2026-11-26';
  const friday = '2026-11-27';
  const holidayGth = easternTime(thursday, 11, 29);
  const window = quoteWindow(weekly, friday);
  assert.equal(quoteTradingDate(weekly, holidayGth), friday);
  assert.equal(previousTradingDate(friday), wednesday);
  assert.equal(quoteWindow(weekly, thursday), null);
  assert.equal(quotePhase(window, holidayGth), 'gth');
  assert.equal(quotePhase(window, easternTime(thursday, 11, 30)), null);
  assert.equal(quotePhase(window, easternTime(thursday, 20, 15)), 'gth');
});

test('Good Friday skips the holiday and the preceding Thursday evening', () => {
  const thursday = '2026-04-02';
  const monday = '2026-04-06';
  assert.equal(previousTradingDate(monday), thursday);
  assert.equal(quoteTradingDate(weekly, easternTime(thursday, 21)), thursday);
  assert.equal(quoteTradingDate(weekly, easternTime('2026-04-03', 8)), null);
  assert.equal(quoteWindow(weekly, monday).start, easternTime('2026-04-05', 20, 15));
});

test('early close and expiry cutoffs reflect the product rules', () => {
  const date = '2026-11-27';
  const options = { includeCurb: true };
  assert.equal(isEarlyClose(date), true);
  assert.equal(quoteWindow(weekly, date, options).end, easternTime(date, 13, 15));
  assert.equal(quoteWindow({ ...weekly, expiry: date }, date, options).end, easternTime(date, 13));
  assert.equal(quoteWindow(monthly, monthly.expiry, options), null);
  assert.equal(quoteWindow(monthly, '2026-12-17', options).end, easternTime('2026-12-17', 17));
  assert.equal(quoteWindow(weekly, weekly.expiry, options).end, easternTime(weekly.expiry, 16));
});

test('Curb is opt-in, permitted only on covered index dates', () => {
  const date = '2026-12-08';
  const curb = easternTime(date, 16, 30);
  assert.equal(quotePhase(quoteWindow(weekly, date), curb), null);
  assert.equal(quotePhase(quoteWindow(weekly, date, { includeCurb: true }), curb), 'curb');
  assert.equal(quotePhase(quoteWindow(equity, date, { includeCurb: true }), curb), null);
});

test('streaming quote sessions respect the individual contract expiry cutoff', () => {
  const date = weekly.expiry;
  const options = { includeCurb: true };
  const afterClose = easternTime(date, 16, 3);
  assert.equal(quoteSessionAt(weekly, afterClose, options), null);
  assert.deepEqual(quoteSessionAt({ ...weekly, expiry: '2026-12-21' }, afterClose, options), { date, phase: 'regular' });
  assert.deepEqual(quoteSessionAt({ ...weekly, expiry: '2026-12-21' }, easternTime(date, 16, 20), options), { date, phase: 'curb' });
  assert.deepEqual(quoteSessionAt(weekly, easternTime(date, 15, 59), options), { date, phase: 'regular' });
});

test('calendar overrides handle exceptional closures and schedule changes', () => {
  const date = '2026-12-08';
  const calendar = new Map([[date, { closed: true }], ['2026-12-09', { earlyClose: true }]]);
  assert.equal(previousTradingDate('2026-12-09', { calendar }), '2026-12-07');
  assert.equal(quoteWindow(weekly, date, { calendar }), null);
  assert.equal(quoteWindow(equity, '2026-12-09', { calendar }).end, easternTime('2026-12-09', 13));
});

test('historical quotes keep the reported side and timestamps without filling missing fields', () => {
  const ticker = 'O:SPXW261218C06800000';
  const quote = normalizeHistoricalQuote(ticker, {
    bid_price: 0, bid_size: 0, ask_price: 5.4, ask_size: 3,
    sip_timestamp: '1796769000123999998', sequence_number: 42,
  });
  assert.deepEqual(quote, {
    ticker, bid: null, ask: 5.4, bidSize: null, askSize: 3,
    time: 1796769000123, seq: 42, mid: null, spread: null,
  });
  assert.equal(normalizeHistoricalQuote(ticker, { bid_price: 0, ask_price: 0, sip_timestamp: 1796769000123000000 }), null);
  assert.equal(normalizeHistoricalQuote(ticker, { bid_price: 4 }), null);
  assert.equal(normalizeHistoricalQuote(ticker, {
    bid_price: 4, bid_size: 6, ask_price: 5, ask_size: 2, sip_timestamp: 1796769000123000000,
  }).mid, 4.5);
});
