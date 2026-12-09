import { marketDate, parseContract } from './market.mjs';

export const returnPeriods = ['1D', '2D', '3D', '5D', '1M', 'YTD', '1Y'];
export const surfaceOffsets = [-10, -7.5, -5, -2.5, 0, 2.5, 5, 7.5, 10];
const marketHour = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23',
});

export function stockSessionDate(time) {
  const date = marketDate(new Date(time));
  if (date >= '2026-12-06' && Number(marketHour.format(time)) >= 21) {
    return new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
  }
  return date;
}

export function monthsBefore(date, months) {
  const current = new Date(date);
  const target = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() - months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(current.getUTCDate(), lastDay));
  return target.toISOString().slice(0, 10);
}

export function priceReturns(closes) {
  const ordered = closes.filter(bar => Number.isFinite(bar.close) && bar.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  const latest = ordered.at(-1);
  if (!latest) return returnPeriods.map(label => ({ label, value: null }));

  const { date, close } = latest;
  const earlier = ordered.slice(0, -1);
  const firstAfter = cutoff => earlier.find(bar => bar.date > cutoff);
  const yearEnd = (Number(date.slice(0, 4)) - 1) + '-12-31';
  const bases = [earlier.at(-1), earlier.at(-2), earlier.at(-3), earlier.at(-5),
    firstAfter(monthsBefore(date, 1)), firstAfter(yearEnd), firstAfter(monthsBefore(date, 12))];

  return returnPeriods.map((label, index) => {
    const base = bases[index];
    return { label, base, latest, value: base ? close / base.close - 1 : null };
  });
}

export function snapshotPoint(item) {
  const contract = parseContract(item.details?.ticker);
  if (!contract) return null;
  return {
    ...contract,
    iv: Number.isFinite(item.implied_volatility) && item.implied_volatility > 0 ? item.implied_volatility : null,
    openInterest: Number.isFinite(item.open_interest) ? item.open_interest : null,
    ...Object.fromEntries(['delta', 'gamma', 'theta', 'vega', 'rho'].map(field => [
      field, Number.isFinite(item.greeks?.[field]) ? item.greeks[field] : null,
    ])),
  };
}

export function surfaceRows(points, spot, side) {
  if (!Number.isFinite(spot) || spot <= 0) return [];
  const groups = new Map();
  for (const point of points) {
    if (!point || (side !== 'OTM' && point.side !== side)) continue;
    const key = point.expiry + '/' + point.root;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(point);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([, contracts]) => {
    const { root, expiry } = contracts[0];
    const cells = surfaceOffsets.map(offset => {
      const strike = spot + spot * offset / 100;
      const lower = spot + spot * (offset - 1.25) / 100;
      const upper = spot + spot * (offset + 1.25) / 100;
      let closest = null;
      let distance = Infinity;
      for (const contract of contracts) {
        if (contract.strike < lower || contract.strike >= upper) continue;
        if (side === 'OTM' && offset !== 0 && contract.side !== (offset < 0 ? 'P' : 'C')) continue;
        const gap = Math.abs(contract.strike - strike);
        const preferredSide = contract.strike < spot ? 'P' : 'C';
        const betterTie = gap === distance && contract.iv != null &&
          (closest.iv == null || contract.side === preferredSide && closest.side !== preferredSide);
        if (gap < distance || betterTie) {
          closest = contract;
          distance = gap;
        }
      }
      return closest?.iv == null ? null : closest;
    });
    return { root, expiry, cells };
  });
}
