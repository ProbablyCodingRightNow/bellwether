import { marketDate, parseContract, readQuote } from './market.mjs';
import { easternTime, isEarlyClose } from './option-sessions.mjs';

const centers = { SPY: 680.24, QQQ: 614.73, SPX: 6812.51 };

export function demoExpiries() {
  const start = new Date(marketDate() + 'T12:00:00Z');
  const dates = [];
  let monthly;
  for (let i = 0; i < 40; i++, start.setUTCDate(start.getUTCDate() + 1)) {
    const weekday = start.getUTCDay();
    const iso = start.toISOString().slice(0, 10);
    if (weekday === 5 && start.getUTCDate() >= 15 && start.getUTCDate() <= 21) monthly ??= iso;
    if (weekday > 0 && weekday < 6 && dates.length < 8) dates.push(iso);
  }
  return [...new Set([...dates, monthly])].filter(Boolean).sort();
}

export function demoUnderlying(ticker) {
  return { price: centers[ticker] ?? 125.38, time: Date.now(), feed: 'Demo · Synthetic underlying' };
}

export function demoChain(ticker, expiry) {
  const step = ticker === 'SPX' ? 5 : 1;
  const center = Math.round(demoUnderlying(ticker).price / step) * step;
  const day = new Date(expiry + 'T12:00:00Z');
  const monthly = day.getUTCDay() === 5 && day.getUTCDate() >= 15 && day.getUTCDate() <= 21;
  const roots = ticker === 'SPX' ? monthly ? ['SPX', 'SPXW'] : ['SPXW'] : [ticker];
  const date = expiry.slice(2).replaceAll('-', '');
  return roots.flatMap(root => Array.from({ length: 73 }, (_, i) => {
    const strike = String((center + (i - 36) * step) * 1000).padStart(8, '0');
    return ['C', 'P'].map(side => parseContract('O:' + root + date + side + strike));
  }).flat());
}

export function demoQuote(contract, time) {
  const ticker = contract.root === 'SPXW' ? 'SPX' : contract.root;
  const spot = centers[ticker] ?? 125.38;
  const index = ticker === 'SPX';
  const distance = (spot - contract.strike) * (contract.side === 'C' ? 1 : -1);
  const step = Math.floor(time / 600);
  const seed = contract.strike * 11 + (contract.root === 'SPXW' ? 4 : 0) + (contract.side === 'C' ? 3 : 0);
  const fair = Math.max(0, distance) + (index ? 14 : 2.8) * Math.exp(-Math.abs(distance) / (index ? 55 : 9));
  const width = (index ? 10 : 4) + Math.abs(seed % 7);
  const bid = Math.max(1, Math.round(fair * 100 + Math.sin(step / 3 + seed) * width) - width);
  return readQuote({
    ev: 'Q', sym: contract.ticker, bp: bid / 100, ap: (bid + width * 2) / 100,
    bs: 2 + Math.abs(seed + step) % 44, as: 3 + Math.abs(seed - step) % 38, t: step * 600,
  });
}

export function demoCloses(ticker) {
  const spot = demoUnderlying(ticker).price;
  const day = new Date(marketDate() + 'T12:00:00Z');
  const days = [];
  for (let i = 0; i < 405; i++, day.setUTCDate(day.getUTCDate() - 1)) {
    const weekday = day.getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const swing = (Math.sin(i / 9) + Math.cos(i / 23) - 1) * .013;
    days.push({ date: day.toISOString().slice(0, 10), close: spot * (1 - .00029 * i + swing) });
  }
  return days.reverse();
}

export function demoVolatility(ticker, expiries, spot) {
  const step = ticker === 'SPX' ? 5 : 1;
  const today = Date.parse(marketDate());
  const first = Math.ceil(spot * .886 / step) * step;
  const last = Math.floor(spot * 1.114 / step) * step;
  return expiries.flatMap(expiry => {
    const roots = new Set(demoChain(ticker, expiry).map(contract => contract.root));
    const date = expiry.slice(2).replaceAll('-', '');
    const days = Math.max(0, (Date.parse(expiry) - today) / 86_400_000);
    const chain = [];
    for (const root of roots) {
      for (let strike = first; strike <= last; strike += step) {
        const strikeCode = String(strike * 1000).padStart(8, '0');
        const offset = strike / spot - 1;
        for (const side of ['C', 'P']) {
          const skew = -offset * (side === 'P' ? .42 : .26);
          const iv = (ticker === 'SPX' ? .15 : ticker === 'QQQ' ? .23 : .18) + .011 * Math.sqrt(days)
            + 5 * offset ** 2 + skew + (root === 'SPXW' ? .008 : 0);
          const callDelta = .5 / (1 + 8 * offset) ** 2;
          chain.push({
            ...parseContract('O:' + root + date + side + strikeCode), iv,
            openInterest: Math.round((635 + strike % 413) * Math.exp(-18 * Math.abs(offset))),
            delta: Math.max(-1, Math.min(1, side === 'C' ? callDelta : callDelta - 1)),
            gamma: Math.exp(-10 * Math.abs(offset)) / (spot * .12),
            theta: -spot * .0004 * Math.exp(-13 * Math.abs(offset)) / Math.sqrt(days + 1),
            vega: spot * .003 * Math.sqrt((days + 1) / 30) * Math.exp(-12 * Math.abs(offset)),
            rho: (side === 'C' ? 1 : -1) * spot * .0003 * (days + 1) / 30,
          });
        }
      }
    }
    return chain;
  });
}

// These candles are synthetic and share exchange-aligned timestamps for comparison.
export function demoBars(ticker, interval) {
  const offset = [...ticker].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  const daily = demoCloses(ticker);
  const bars = [];
  for (const [i, day] of (interval === '1d' ? daily : daily.slice(-10)).entries()) {
    const step = interval === '5m' ? 5 : 15;
    const count = interval === '1d' ? 1 : (isEarlyClose(day.date) ? 210 : 390) / step;
    const start = interval === '1d' ? Date.parse(day.date + 'T12:00:00Z') : easternTime(day.date, 9, 30);
    const at = j => day.close * (1 + Math.sin((i * 9 + j * 3 + offset) / 14) * .012
      + Math.cos((i * 5 + j * 4 + offset) / 7) * .004);
    for (let j = 0; j < count; j++) {
      const open = at(j - 1);
      const close = at(j);
      bars.push({ time: start + j * step * 60_000, open, close, high: Math.max(open, close) * 1.002,
        low: Math.min(open, close) * .998, volume: null });
    }
  }
  return { bars, feed: 'DEMO · Synthetic bars' };
}
