import { parseContract } from './market.mjs';

const eastern = 'America/New_York';
const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: eastern });
const easternOffset = new Intl.DateTimeFormat('en', { timeZone: eastern, timeZoneName: 'shortOffset' });
const extendedEtfs = new Set(['SPY', 'QQQ', 'DIA', 'IWM']);
const indexRoots = new Set(['SPX', 'SPXW', 'SPXO']);
const calendars = new Map();

function dayShift(date, days) {
  const shifted = new Date(date + 'T00:00:00Z');
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

function weekday(date) {
  return new Date(date + 'T00:00:00Z').getUTCDay();
}

export function easternTime(date, hours, minutes = 0) {
  const [year, month, day] = date.split('-').map(Number);
  const wallTime = Date.UTC(year, month - 1, day, hours, minutes);
  if (!Number.isFinite(wallTime)) return NaN;
  const offsetAt = time => Number(easternOffset.formatToParts(time)
    .find(part => part.type === 'timeZoneName').value.slice(3)) * 3_600_000;
  const approximate = wallTime - offsetAt(wallTime);
  return wallTime - offsetAt(approximate);
}

function monthDay(year, month, day) {
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
}

function weekdayOfMonth(year, month, dayOfWeek, occurrence) {
  const first = monthDay(year, month, 1);
  return dayShift(first, (dayOfWeek - weekday(first) + 7) % 7 + (occurrence - 1) * 7);
}

function observed(date, friday = true) {
  if (weekday(date) === 6 && friday) return dayShift(date, -1);
  if (weekday(date) === 0) return dayShift(date, 1);
  return date;
}

function goodFriday(year) {
  // Gregorian computus for Easter Sunday.
  const golden = year % 19;
  const century = Math.floor(year / 100);
  const yearOfCentury = year % 100;
  const lunarCorrection = Math.floor((century - Math.floor((century + 8) / 25) + 1) / 3);
  const epact = (19 * golden + century - Math.floor(century / 4) - lunarCorrection + 15) % 30;
  const weekdayCorrection = (32 + 2 * (century % 4) + 2 * Math.floor(yearOfCentury / 4) - epact - yearOfCentury % 4) % 7;
  const adjustment = Math.floor((golden + 11 * epact + 22 * weekdayCorrection) / 451);
  const easter = epact + weekdayCorrection - 7 * adjustment + 114;
  return dayShift(monthDay(year, Math.floor(easter / 31), easter % 31 + 1), -2);
}

function holidayCalendar(year) {
  if (calendars.has(year)) return calendars.get(year);
  const days = new Map();
  const close = (date, holidayGth = false) => days.set(date, { closed: true, holidayGth });
  const may31 = monthDay(year, 5, 31);
  const thanksgiving = weekdayOfMonth(year, 11, 4, 4);
  close(observed(monthDay(year, 1, 1), false));
  close(weekdayOfMonth(year, 1, 1, 3), true);
  close(weekdayOfMonth(year, 2, 1, 3), true);
  close(goodFriday(year));
  close(dayShift(may31, -((weekday(may31) + 6) % 7)), true);
  if (year >= 2022) close(observed(monthDay(year, 6, 19)), true);
  close(observed(monthDay(year, 7, 4)), true);
  close(weekdayOfMonth(year, 9, 1, 1), true);
  close(thanksgiving, true);
  close(observed(monthDay(year, 12, 25)));
  if (year === 2025) close('2025-01-09'); // National day of mourning.

  for (const date of [monthDay(year, 7, 3), dayShift(thanksgiving, 1), monthDay(year, 12, 24)]) {
    if (weekday(date) > 0 && weekday(date) < 6 && !days.has(date)) days.set(date, { earlyClose: true });
  }
  calendars.set(year, days);
  return days;
}

function schedule(date, options) {
  return {
    ...holidayCalendar(Number(date.slice(0, 4))).get(date),
    ...options?.calendar?.get(date),
  };
}

function isTradingDate(date, options) {
  const day = weekday(date);
  return day > 0 && day < 6 && !schedule(date, options).closed;
}

export function isEarlyClose(date, options) {
  return isTradingDate(date, options) && Boolean(options?.earlyClose ?? schedule(date, options).earlyClose);
}

function nearbyTradingDate(date, step, options) {
  let candidate = dayShift(date, step);
  while (!isTradingDate(candidate, options)) candidate = dayShift(candidate, step);
  return candidate;
}

export function previousTradingDate(date, options) {
  return nearbyTradingDate(date, -1, options);
}

function lastTradingDate(contract, options) {
  if (!contract.expiry) return null;
  if (contract.root === 'SPX' || contract.root === 'SPXO' || !isTradingDate(contract.expiry, options)) {
    return previousTradingDate(contract.expiry, options);
  }
  return contract.expiry;
}

export function quoteWindow(contract, date, options) {
  if (!contract?.root || !date || !isTradingDate(date, options)) return null;
  const last = lastTradingDate(contract, options);
  if (last && date > last) return null;

  const segments = [];
  const index = indexRoots.has(contract.root);
  const early = isEarlyClose(date, options);
  const expiresPm = contract.root === 'SPXW' && last === date;
  const lateClose = (index && !expiresPm) || extendedEtfs.has(contract.root);
  const regularStart = easternTime(date, 9, 30);
  const regularEnd = easternTime(date, early ? 13 : 16, lateClose ? 15 : 0);
  if (index) {
    // A US-only holiday can add an overnight segment to the next exchange trade date.
    const previous = previousTradingDate(date, options);
    for (let holiday = dayShift(previous, 1); holiday < date; holiday = dayShift(holiday, 1)) {
      if (weekday(holiday) === 0 || weekday(holiday) === 6 || !schedule(holiday, options).holidayGth) continue;
      segments.push({ start: easternTime(dayShift(holiday, -1), 20, 15), end: easternTime(holiday, 11, 30), phase: 'gth' });
    }
    segments.push({ start: easternTime(dayShift(date, -1), 20, 15), end: easternTime(date, 9, 25), phase: 'gth' });
  }
  segments.push({ start: regularStart, end: regularEnd, phase: 'regular' });
  if (index && options?.includeCurb && !early && !expiresPm) {
    segments.push({ start: regularEnd, end: easternTime(date, 17), phase: 'curb' });
  }
  return { start: segments[0].start, end: segments.at(-1).end, segments };
}

export function quotePhase(window, time) {
  return window?.segments.find(segment => time >= segment.start && time < segment.end)?.phase ?? null;
}

export function quoteTradingDate(contract, time, options) {
  const instant = +time;
  if (!contract?.root || !Number.isFinite(instant)) return null;
  const date = dateFormat.format(instant);
  const root = { root: contract.root };
  if (indexRoots.has(contract.root)) {
    const tomorrow = nearbyTradingDate(date, 1, options);
    if (instant >= quoteWindow(root, tomorrow, options).start) return tomorrow;
  }
  const today = quoteWindow(root, date, options);
  return today && instant >= today.start ? date : null;
}

export function latestCompletedTradingDate(contract, time, options) {
  const instant = +time;
  if (!contract?.root || !Number.isFinite(instant)) return null;
  const date = dateFormat.format(instant);
  const last = lastTradingDate(contract, options);
  if (last && last < date) return last;
  const today = quoteWindow(contract, date, options);
  return today && instant >= today.end ? date : previousTradingDate(date, options);
}

export function quoteAvailability(contract, time) {
  const options = { includeCurb: true };
  const date = quoteTradingDate(contract, time, options);
  const window = date && quoteWindow(contract, date, options);
  const active = quotePhase(window, time);
  let previousDate = latestCompletedTradingDate(contract, time, options);
  if (active && previousDate === date) previousDate = previousTradingDate(date, options);
  return { currentDate: active ? date : null, previousDate };
}

export function normalizeHistoricalQuote(ticker, row) {
  if (!parseContract(ticker) || !row) return null;
  const nanos = row.sip_timestamp;
  const time = typeof nanos === 'string' && /^\d{1,20}$/.test(nanos)
    ? Number(BigInt(nanos) / 1_000_000n)
    : Number.isFinite(nanos) ? Math.floor(nanos / 1_000_000) : null;
  const price = value => Number.isFinite(value) && value >= 0 ? value : null;
  const size = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const bid = price(row.bid_price);
  const ask = price(row.ask_price);
  if (!(time > 0) || !(bid > 0 || ask > 0)) return null;

  const bidSize = size(row.bid_size);
  const askSize = size(row.ask_size);
  const valid = bid > 0 && ask >= bid && bidSize > 0 && askSize > 0;
  return {
    ticker, bid, ask, bidSize, askSize, time,
    seq: Number.isSafeInteger(row.sequence_number) ? row.sequence_number : null,
    mid: valid ? (bid + ask) / 2 : null,
    spread: valid ? ask - bid : null,
  };
}
