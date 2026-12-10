import { buildSeries, datePattern, keepQuote, parseContract, preferredSeries, quickTickers, quoteRefreshDue, quoteRefreshInterval, seriesLabel, staleAfter, tickerPattern } from './market.mjs';
import { demoBars, demoChain, demoCloses, demoExpiries, demoQuote, demoUnderlying, demoVolatility } from './demo.mjs';

import { openVolatility, paintReturns } from './insight-view.mjs';
import { createChartView } from './chart-view.mjs';
import { quoteAvailability, quoteSessionAt } from './option-sessions.mjs';

const client = crypto.randomUUID();
const $ = id => document.getElementById(id);
const table = $('chain-table');
const scroll = $('chain-scroll');
const narrow = matchMedia('(max-width: 880px)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const names = { SPY: 'SPDR S&P 500 ETF Trust', QQQ: 'Invesco QQQ Trust', SPX: 'S&P 500 Index' };
const fields = { bid: 'Bid', ask: 'Ask', mid: 'Mid', spread: 'Spread', size: 'Size', age: 'Age' };
const greeks = {
  delta: ['Δ', 'Delta'], gamma: ['Γ', 'Gamma'], theta: ['Θ', 'Theta'], vega: ['ν', 'Vega'],
  rho: ['ρ', 'Rho'], iv: ['IV', 'Implied volatility'], openInterest: ['OI', 'Open interest'],
};
const quoteFields = Object.keys(fields);
const priceFields = quoteFields.filter(field => field !== 'age');
const flashingFields = new Set(['bid', 'ask', 'mid']);
const sharedQuoteFields = ['bid', 'ask', 'mid', 'age'];
const metricFields = Object.keys(greeks);
const putFields = [...quoteFields, ...metricFields];
const callFields = [...putFields].reverse();
const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const greekNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4, minimumFractionDigits: 2 });
const ivNumber = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1, minimumFractionDigits: 1 });
const numbers = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const stockNumbers = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const strikes = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
const dates = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const sourceTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: '2-digit',
  minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
});
const shortQuoteTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const stockTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const maxPins = 100;
const charts = createChartView($('chart-panel'), {
  onSymbolsChange: syncChartQuotes,
  loadBars(ticker, interval, { signal, demo, tail, seconds }) {
    if (demo) return Promise.resolve(demoBars(ticker, interval));
    return api('bars?' + new URLSearchParams({ ticker, interval, ...(tail ? { tail: '1' } : {}),
      ...(seconds ? { seconds: '1' } : {}) }), { signal });
  },
});
const dash = '—';

function loadPreferences() {
  try { return JSON.parse(localStorage.getItem('bellwether.v1')) ?? {}; }
  catch { return {}; }
}

const saved = loadPreferences();
let mode = ['live', 'demo'].includes(saved.mode) ? saved.mode : null;
let hasKey = false;
const views = Object.fromEntries(['live', 'demo'].map(name => {
  const view = saved.views?.[name] ?? {};
  return [name, {
    ticker: tickerPattern.test(view.ticker ?? '') ? view.ticker : 'SPY',
    expiry: datePattern.test(view.expiry ?? '') ? view.expiry : '',
    series: typeof view.series === 'string' ? view.series : '',
    side: view.side === 'put' ? 'put' : 'call',
    pins: Array.isArray(view.pins) ? [...new Set(view.pins.filter(parseContract))].slice(0, maxPins) : [],
  }];
}));
let view;
let expiries = [];
let moreExpiries = false;
let expiryCursor = '';
let loadingExpiries = false;
let groups = [];
let chainRows = [];
let atmIndex = -1;
let initialCenter = false;
let underlying = null;
let closes = null;
let historyState = '';
let historyRequested = 0;
let quotes = new Map();
let polledQuotes = new Map();
let quoteStream;
let streamReady = false;
const streamedQuotes = new Map();
const changedQuotes = new Set();
let historyQuotes = new Map();
let historyController;
let historyCandidates = new Map();
let historyStatus = '';
let activePanel = 'options';
const stockNbbo = new Map();
let stockState = '';
const comparisonPrices = new Map();
const stockQuoteErrors = new Map();
const stockQuoteRequests = new Map();
const comparisonPriceRequests = new Map();
let stockPaintFrame = 0;
let metrics = new Map();
let metricController;
let metricsRequested = 0;
let metricsSource = '';
let detailMetrics;
let chainLayout = saved.chainLayout === 'quotes' ? 'quotes' : 'greeks';
let rowNodes = [];
let bindings = new Map();
let quoteWatches = new Map();
let detailQuote = new Map();
let watchReturns = new Map();
let currentContract = null;
let drawerOrigin = null;
let drawerName = null;
let booted = false;
let viewRevision = 0;
let chainRevision = 0;
let tapeRevision = 0;
let loadController;
let chainController;
let tapeState = { state: 'connecting', message: '' };
let discoveryError = null;
let selectionAnchor = 0;
let lastUnderlyingRequest = 0;
let currentScroll = 0;
let polling = false;
let tapeQueued = false;
let tapeChangedWhilePolling = false;

function persist() {
  try { localStorage.setItem('bellwether.v1', JSON.stringify({ mode, views, chainLayout })); }
  catch { /* The terminal works without browser storage. */ }
}

function node(tag, value, className) {
  const el = document.createElement(tag);
  if (value !== undefined) el.textContent = value;
  if (className) el.className = className;
  return el;
}

function button(value, handler, className) {
  const el = node('button', value, className);
  el.type = 'button';
  el.addEventListener('click', handler);
  return el;
}

async function api(path, { body, signal } = {}) {
  const res = await fetch('/api/' + path, body === undefined ? { signal } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.message), { code: data.code });
  return data;
}

function money(value) { return value == null ? dash : numbers.format(value); }
function timestamp(time) { return time ? sourceTime.format(time) : dash; }
function expiryText(expiry) { return dates.format(new Date(expiry + 'T12:00:00Z')); }

function showEmpty(message, action) {
  const empty = $('empty');
  table.hidden = Boolean(message);
  empty.hidden = !message;
  empty.replaceChildren();
  if (message) empty.append(node('span', message));
  if (action) empty.append(button(action.label, action.run, 'utility'));
}

function displayFeed() {
  const current = discoveryError ?? tapeState;
  const tracked = visibleContracts();
  const visibleQuotes = tracked.map(ticker => quotes.get(ticker)).filter(Boolean);
  const allStale = visibleQuotes.length && visibleQuotes.every(quote => Date.now() - quote.time > staleAfter);
  const state = current.state === 'streaming' && allStale ? 'stale' : current.state;
  const showingPrior = visibleQuotes.some(quote => quote.previous);
  const labels = {
    demo: 'Demo quotes', key: 'Key needed', connecting: 'Connecting', waiting: 'Waiting for quotes',
    streaming: 'Receiving quotes', stale: 'Stale quotes', disconnected: 'Disconnected',
    entitlement: 'Entitlement error', limit: 'Connection limit', cooldown: 'Waiting to reconnect', subscription: 'Subscription error',
    discovery: 'Discovery unavailable',
  };
  $('feed').dataset.state = state;
  setText($('feed-state'), labels[state]);
  const detail = state === 'stale' ? 'Latest visible quotes are over 30s old.' : current.message;
  setText($('feed-detail'), [detail, historyStatus || (showingPrior ? 'Previous session quotes shown where available.' : '')]
    .filter(Boolean).join(' '));
  $('retry-inline').hidden = !['limit', 'subscription'].includes(state);
}

function setText(el, text) {
  if (el.textContent === text) return false;
  el.textContent = text;
  return true;
}

function displayUnderlying() {
  $('ticker').textContent = view.ticker;
  $('instrument-name').textContent = names[view.ticker] ?? 'Options';
  $('underlying-price').textContent = underlying ? money(underlying.price) : '';
  $('underlying-source').textContent = underlying
    ? underlying.feed + ' · ' + timestamp(underlying.time)
    : mode === 'live' && !hasKey ? '' : 'Underlying price unavailable';
  $('quick').querySelectorAll('button').forEach(el => el.setAttribute('aria-pressed', el.dataset.ticker === view.ticker));
  setATM();
  queueStockPaint();
}

function queueStockPaint() {
  if (activePanel !== 'charts' || stockPaintFrame) return;
  stockPaintFrame = requestAnimationFrame(() => {
    stockPaintFrame = 0;
    paintStock();
  });
}

function paintStock(onlyTicker) {
  const panels = charts.quotePanels();
  if (!panels || !view) return;
  const demo = mode === 'demo';
  const now = Date.now();
  const format = value => value == null ? dash : stockNumbers.format(value);
  const asOf = value => stockTime.format(value.time) + ' ET · Age ' + quoteAge(value, now);
  const size = value => value == null ? '' : integer.format(value) + ' shares';
  const status = demo ? 'Synthetic trades and quotes'
    : !hasKey ? 'Add your Massive key in Settings'
      : ![...panels.keys()].some(ticker => ticker !== 'SPX') ? 'Index value · Stock NBBO unavailable'
        : ({
          waiting: 'Connected to Massive Stocks',
          streaming: 'Connected to Massive Stocks',
          disconnected: 'Stocks feed reconnecting',
          cooldown: 'Stocks feed reconnecting',
          entitlement: 'Real-time stocks access unavailable',
          limit: 'Stocks connection limit',
          subscription: 'Stocks subscription unavailable',
        })[stockState] ?? 'Connecting to Massive Stocks…';
  setText($('stock-status'), status);
  for (const [ticker, { fields }] of panels) {
    if (onlyTicker && ticker !== onlyTicker) continue;
    const index = ticker === 'SPX';
    const price = ticker === view.ticker ? underlying : comparisonPrices.get(ticker);
    const nbbo = demo && price && !index
      ? { bid: price.price - .01, ask: price.price + .01, bidSize: 300, askSize: 400, time: price.time }
      : stockNbbo.get(ticker);
    setText(fields['price-label'], index ? 'Index value' : 'Last trade');
    setText(fields['book-label'], index ? 'Stock NBBO unavailable' : 'L1 NBBO');
    setText(fields.price, format(price?.price));
    const priceSource = fields['price-source'];
    setText(priceSource, price ? (index ? 'Index ' : 'Trade ') + asOf(price) : 'Waiting for price');
    const priceTitle = price ? price.feed + ' · ' + timestamp(price.time) : '';
    if (priceSource.title !== priceTitle) priceSource.title = priceTitle;
    if (fields.book.hidden !== index) fields.book.hidden = index;
    fields['quote-source'].hidden = index;
    if (index) continue;
    setText(fields.bid, format(nbbo?.bid));
    setText(fields.ask, format(nbbo?.ask));
    setText(fields.spread, nbbo?.bid != null && nbbo.ask != null ? format(nbbo.ask - nbbo.bid) : dash);
    setText(fields['bid-size'], size(nbbo?.bidSize));
    setText(fields['ask-size'], size(nbbo?.askSize));
    const quoteSource = fields['quote-source'];
    setText(quoteSource, nbbo ? 'NBBO ' + asOf(nbbo) : stockQuoteErrors.get(ticker) || 'Waiting for NBBO');
    const quoteTitle = nbbo ? (demo ? 'Demo' : 'Massive Stocks · SIP') + ' · ' + timestamp(nbbo.time)
      + ' · Age is time since this quote’s source timestamp.' : '';
    if (quoteSource.title !== quoteTitle) quoteSource.title = quoteTitle;
  }
}

function resetStock() {
  for (const data of [stockNbbo, comparisonPrices, stockQuoteErrors, stockQuoteRequests, comparisonPriceRequests]) data.clear();
  stockState = '';
  cancelAnimationFrame(stockPaintFrame);
  stockPaintFrame = 0;
}

function acceptStock(ticker, trade, nbbo, immediate = false) {
  const primary = ticker === view.ticker;
  if (!primary && !charts.quotePanels()?.has(ticker)) return;
  const newQuote = nbbo?.ticker === ticker && keepQuote(stockNbbo, nbbo);
  const previous = primary ? underlying : comparisonPrices.get(ticker);
  const newTrade = trade?.ticker === ticker && (!previous || trade.time > previous.time ||
    (trade.time === previous.time && (previous.seq != null && trade.seq != null
      ? trade.seq > previous.seq : trade.price !== previous.price || trade.seq !== previous.seq)));
  if (newTrade) {
    const price = { ...trade, feed: 'Massive Stocks · Live trade' };
    if (primary) underlying = price;
    else comparisonPrices.set(ticker, price);
  }
  if (activePanel === 'charts' && (newQuote || newTrade)) {
    if (immediate) paintStock(ticker);
    else queueStockPaint();
  } else if (newTrade && primary) displayUnderlying();
}

function syncChartQuotes() {
  const panels = charts.quotePanels();
  if (!panels) return;
  for (const data of [stockNbbo, comparisonPrices, stockQuoteErrors, stockQuoteRequests, comparisonPriceRequests]) {
    for (const ticker of data.keys()) if (!panels.has(ticker)) data.delete(ticker);
  }
  if (mode === 'demo') {
    for (const ticker of panels.keys()) {
      if (ticker !== view.ticker && !comparisonPrices.has(ticker)) comparisonPrices.set(ticker, demoUnderlying(ticker));
    }
  }
  queueTape();
  paintStock();
  refreshChartQuotes();
}

function refreshChartQuotes(streamedQuotes = stockNbbo, streamedTrades = comparisonPrices) {
  const panels = charts.quotePanels();
  if (!panels || mode !== 'live' || !hasKey) return;
  const now = Date.now();
  for (const ticker of panels.keys()) {
    if (ticker !== 'SPX' && !streamedQuotes.has(ticker) && now >= (stockQuoteRequests.get(ticker) ?? 0)) {
      void refreshChartSnapshot(ticker, 'stock-quote', stockQuoteRequests);
    }
    if (ticker !== view.ticker && (ticker === 'SPX' || !streamedTrades.has(ticker)) &&
        now >= (comparisonPriceRequests.get(ticker) ?? 0)) {
      void refreshChartSnapshot(ticker, 'underlying', comparisonPriceRequests);
    }
  }
}

async function refreshChartSnapshot(ticker, endpoint, requests) {
  const revision = tapeRevision;
  const signal = loadController?.signal;
  const retry = Date.now() + 15_000;
  requests.set(ticker, retry);
  const stillSelected = () => revision === tapeRevision && !signal?.aborted &&
    requests.get(ticker) === retry && charts.quotePanels()?.has(ticker);
  try {
    const data = await api(endpoint + '?' + new URLSearchParams({ ticker }), { signal });
    if (!stillSelected()) return;
    if (endpoint === 'stock-quote') {
      stockQuoteErrors.set(ticker, data.quote ? '' : 'No NBBO reported');
      acceptStock(ticker, null, data.quote);
    } else if (data.underlying && data.underlying.time > (comparisonPrices.get(ticker)?.time ?? 0)) {
      comparisonPrices.set(ticker, data.underlying);
    }
  } catch (error) {
    if (!stillSelected() || endpoint !== 'stock-quote') return;
    stockQuoteErrors.set(ticker, error.code === 'entitlement' ? 'NBBO access unavailable' : 'Latest NBBO unavailable');
  }
  if (stillSelected()) paintStock(ticker);
}

function displayReturns() {
  paintReturns({ ticker: view.ticker, closes, historyState, demo: mode === 'demo' });
}

async function refreshHistory(revision = viewRevision, signal = loadController?.signal) {
  historyRequested = Date.now();
  const { ticker } = view;
  historyState = closes ? '' : 'loading';
  displayReturns();
  try {
    const data = mode === 'demo' ? demoCloses(ticker)
      : (await api('history?' + new URLSearchParams({ ticker }), { signal })).closes;
    if (revision !== viewRevision || signal?.aborted) return;
    closes = data;
    historyState = data.length ? '' : 'error';
  } catch {
    if (revision !== viewRevision || signal?.aborted) return;
    if (!closes) historyState = 'error';
  }
  displayReturns();
}

function setATM() {
  let closest = -1;
  if (underlying) {
    let best = Infinity;
    chainRows.forEach(({ strike }, i) => {
      const distance = Math.abs(strike - underlying.price);
      if (distance < best) {
        best = distance;
        closest = i;
      }
    });
  }
  if (closest !== atmIndex) {
    rowNodes[atmIndex]?.classList.remove('atm');
    atmIndex = closest;
    $('center').disabled = atmIndex < 0;
    rowNodes[atmIndex]?.classList.add('atm');
  }
  if (initialCenter && atmIndex !== -1) {
    centerStrike(atmIndex);
    initialCenter = false;
  }
}

function centerStrike(index) {
  const row = rowNodes[index];
  if (!row || table.hidden) return;
  const headerHeight = $('columns').offsetHeight;
  scroll.scrollTop = row.offsetTop - headerHeight - (scroll.clientHeight - headerHeight - row.offsetHeight) / 2;
  currentScroll = scroll.scrollTop;
  chooseRoving(index, view.side);
}

function updateChips(container, choices, selected, handler) {
  const focused = document.activeElement;
  const previousValue = container.contains(focused) ? focused.dataset.choice : undefined;
  container.replaceChildren(...choices.map(({ value, label, title }) => {
    const chip = button(label, () => handler(value));
    chip.setAttribute('aria-pressed', value === selected);
    chip.dataset.choice = value;
    if (title) chip.title = title;
    return chip;
  }));
  const active = [...container.children].find(el => el.dataset.choice === selected);
  if (active) {
    const left = active.offsetLeft - container.firstElementChild.offsetLeft;
    if (left < container.scrollLeft || left + active.offsetWidth > container.scrollLeft + container.clientWidth) {
      container.scrollLeft = Math.max(0, left - 4);
    }
  }
  if (previousValue !== undefined) {
    [...container.children].find(el => el.dataset.choice === previousValue)?.focus({ preventScroll: true });
  }
}

function displayExpiries() {
  const choices = expiries.map(value => ({ value, label: expiryText(value), title: value }));
  updateChips($('expiries'), choices, view.expiry, selectExpiry);
  const more = $('more-expiries');
  more.hidden = !moreExpiries;
  more.disabled = loadingExpiries;
}

async function loadMoreExpiries() {
  const revision = viewRevision;
  loadingExpiries = true;
  const more = $('more-expiries');
  more.disabled = true;
  setText(more, 'Later dates');
  try {
    const data = await api('expiries?' + new URLSearchParams({ ticker: view.ticker, after: expiryCursor }), {
      signal: loadController.signal,
    });
    if (revision !== viewRevision) return;
    expiryCursor = data.expiries.at(-1) ?? expiryCursor;
    const firstNew = data.expiries.find(expiry => !expiries.includes(expiry));
    expiries = [...new Set([...expiries, ...data.expiries])].sort();
    moreExpiries = data.more;
    displayExpiries();
    const next = [...$('expiries').children].find(el => el.dataset.choice === firstNew);
    next?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    next?.focus({ preventScroll: true });
  } catch {
    if (revision === viewRevision) setText(more, 'Retry later dates');
  } finally {
    if (revision === viewRevision) {
      loadingExpiries = false;
      more.disabled = false;
    }
  }
}

function displaySeries() {
  $('series-tools').hidden = groups.length < 2 && !groups.some(group => ['SPX', 'SPXW'].includes(group.root));
  updateChips($('series'), groups.map(group => ({ value: group.id, label: group.label })), view.series, selectSeries);
}

async function refreshUnderlying(revision = viewRevision, signal = loadController?.signal) {
  const { ticker } = view;
  lastUnderlyingRequest = Date.now();
  try {
    const value = mode === 'demo' ? demoUnderlying(ticker)
      : (await api('underlying?' + new URLSearchParams({ ticker }), { signal })).underlying;
    if (revision !== viewRevision) return;
    if (value && (!underlying || value.time > underlying.time)) {
      underlying = value;
      displayUnderlying();
    }
  } catch {
    if (revision === viewRevision && !signal?.aborted && !underlying) displayUnderlying();
  }
}

function reportDiscovery(error) {
  const state = ['key', 'entitlement'].includes(error.code) ? error.code : 'discovery';
  discoveryError = { state, message: error.message };
  displayFeed();
  const settings = ['key', 'entitlement'].includes(state);
  showEmpty(error.message, settings ? { label: 'Open settings', run: openSettings }
    : { label: 'Retry discovery', run: loadView });
}

async function loadView() {
  loadController?.abort();
  chainController?.abort();
  const controller = new AbortController();
  loadController = controller;
  const revision = ++viewRevision;
  expiries = [];
  moreExpiries = loadingExpiries = false;
  $('more-expiries').textContent = 'Later dates';
  groups = [];
  underlying = null;
  resetStock();
  closes = null;
  historyState = '';
  discoveryError = null;
  displayExpiries();
  displaySeries();
  resetRows();
  queueTape();
  displayUnderlying();
  displayReturns();
  displayFeed();
  if (activePanel === 'charts') {
    charts.show(view.ticker, { demo: mode === 'demo' });
    paintStock();
    refreshChartQuotes();
  }
  if (mode === 'live' && !hasKey) {
    showEmpty('Add a Massive key to discover live contracts.', { label: 'Open settings', run: openSettings });
    return;
  }
  showEmpty('Loading expiries…');
  void refreshUnderlying(revision, controller.signal);
  void refreshHistory(revision, controller.signal);
  try {
    const data = mode === 'demo' ? { expiries: demoExpiries(), more: false }
      : await api('expiries?' + new URLSearchParams({ ticker: view.ticker, include: view.expiry }), {
        signal: controller.signal,
      });
    if (revision !== viewRevision) return;
    expiryCursor = data.expiries.at(-1) ?? '';
    expiries = data.selected ? [...data.expiries, data.selected].sort() : data.expiries;
    moreExpiries = data.more;
    const expiry = expiries.includes(view.expiry) ? view.expiry : expiries[0];
    if (expiry) await selectExpiry(expiry);
    else {
      displayExpiries();
      showEmpty('No listed expiries found for ' + view.ticker + '.');
    }
  } catch (error) {
    if (revision === viewRevision && !controller.signal.aborted) reportDiscovery(error);
  }
}

async function selectExpiry(expiry) {
  chainController?.abort();
  const controller = new AbortController();
  chainController = controller;
  const revision = ++chainRevision;
  view.expiry = expiry;
  discoveryError = null;
  displayExpiries();
  groups = [];
  displaySeries();
  resetRows();
  queueTape();
  showEmpty('Loading contracts…');
  try {
    const { ticker } = view;
    const contracts = mode === 'demo' ? demoChain(ticker, expiry)
      : (await api('chain?' + new URLSearchParams({ ticker, expiry }), { signal: controller.signal })).contracts;
    if (revision !== chainRevision || controller.signal.aborted) return;
    groups = buildSeries(contracts);
    const selected = preferredSeries(groups, view.series);
    if (selected) selectSeries(selected.id);
    else showEmpty('No listed contracts for this expiry.');
  } catch (error) {
    if (revision === chainRevision && !controller.signal.aborted) reportDiscovery(error);
  }
}

function selectSeries(id) {
  const group = groups.find(item => item.id === id);
  if (!group) return;
  view.series = id;
  persist();
  displaySeries();
  chainRows = group.rows;
  $('chain-count').textContent = chainRows.length + ' strikes' + (groups.length > 1 ? ' · ' + group.label : '');
  renderRows();
  showEmpty('');
  initialCenter = true;
  scroll.scrollTop = currentScroll = 0;
  selectionAnchor = 0;
  setATM();
  queueTape();
  if (atmIndex < 0) chooseRoving(0, view.side);
  paintMetrics();
  void refreshMetrics();
  paintTape();
}

function metricText(field, value) {
  if (!Number.isFinite(value)) return dash;
  if (field === 'iv') return ivNumber.format(value);
  if (field === 'openInterest') return integer.format(value);
  return greekNumber.format(value);
}

function metricsLabel(sample) {
  if (sample?.source === 'demo') return 'Demo Greeks · Synthetic';
  if (sample?.source === 'pre-close') return 'Pre-close Greeks · ' + timestamp(sample.sampleTime ?? Date.parse(sample.asOf));
  if (sample?.source === 'live') return 'Massive Greeks · Snapshot ' + shortQuoteTime.format(sample.retrieved) + ' ET';
  return '';
}

function paintMetrics() {
  for (const [ticker, cells] of bindings) {
    const point = metrics.get(ticker);
    for (const field of metricFields) setText(cells[field], metricText(field, point?.[field]));
  }
  setText($('metrics-source'), metricsSource || 'Greeks and implied volatility');
}

function resetMetrics() {
  metricController?.abort();
  metricController = null;
  metrics = new Map();
  metricsRequested = 0;
  metricsSource = '';
  detailMetrics = null;
  paintMetrics();
}

function loadMetrics(ticker, expiry, signal) {
  if (mode === 'demo') {
    const spot = demoUnderlying(ticker).price;
    return Promise.resolve({ points: demoVolatility(ticker, [expiry], spot), source: 'demo' });
  }
  const query = new URLSearchParams({ ticker, expiry, mode: 'auto', scope: 'chain' });
  return api('volatility?' + query, { signal });
}

async function refreshMetrics() {
  if (!view?.expiry || !chainRows.length || activePanel !== 'options' || metricController ||
      (mode === 'live' && !hasKey)) return;
  const controller = new AbortController();
  metricController = controller;
  metricsRequested = Date.now();
  if (!metrics.size) {
    metricsSource = 'Loading Greeks…';
    paintMetrics();
  }
  try {
    const sample = await loadMetrics(view.ticker, view.expiry, controller.signal);
    if (controller.signal.aborted) return;
    metrics = new Map(sample.points.map(point => [point.ticker, point]));
    metricsSource = metricsLabel(sample);
    paintMetrics();
  } catch {
    if (controller.signal.aborted) return;
    metricsSource = metrics.size ? metricsSource + (metricsSource.endsWith(' · Refresh unavailable') ? '' : ' · Refresh unavailable')
      : 'Greeks unavailable from Massive';
    paintMetrics();
  } finally {
    if (metricController === controller) metricController = null;
  }
}

async function loadDetailMetrics(contract) {
  const modeAtStart = mode;
  const ticker = ['SPX', 'SPXW', 'SPXO'].includes(contract.root) ? 'SPX' : contract.root;
  try {
    const sample = await loadMetrics(ticker, contract.expiry, loadController?.signal);
    if (mode === modeAtStart && currentContract?.ticker === contract.ticker) {
      detailMetrics = { sample, point: sample.points.find(point => point.ticker === contract.ticker) };
      paintTape();
    }
  } catch {
    if (mode === modeAtStart && currentContract?.ticker === contract.ticker) {
      detailMetrics = { label: 'Greeks unavailable from Massive' };
      paintTape();
    }
  }
}

$('chain-layout').addEventListener('click', event => {
  const layout = event.target.dataset.layout;
  if (!layout || layout === chainLayout) return;
  chainLayout = layout;
  applyChainLayout();
  persist();
});

function resetRows() {
  resetMetrics();
  chainRows = [];
  rowNodes = [];
  bindings = new Map();
  atmIndex = -1;
  initialCenter = false;
  $('rows').replaceChildren();
  $('chain-count').textContent = '';
  $('center').disabled = true;
}

function headings() {
  const cols = node('colgroup');
  const top = node('tr');
  const bottom = node('tr');
  for (const [side, list] of [['call', callFields], ['strike', []], ['put', putFields]]) {
    const name = side === 'strike' ? 'Strike' : side === 'call' ? 'Calls' : 'Puts';
    const title = node('th', name, side === 'strike' ? side : side + ' group');
    if (side === 'strike') {
      title.rowSpan = 2;
      title.scope = 'col';
      cols.append(node('col', undefined, side));
    } else {
      title.scope = 'colgroup';
      title.colSpan = list.length;
      for (const field of list) {
        const col = node('col', undefined, side + ' ' + field + columnClass(field));
        cols.append(col);
        const head = node('th', fields[field] ?? greeks[field][0], side + columnClass(field));
        head.scope = 'col';
        if (greeks[field]) {
          head.title = greeks[field][1];
          head.setAttribute('aria-label', greeks[field][1]);
        }
        if (field === 'size') head.title = 'Bid size / ask size in contracts';
        if (field === 'age') head.title = 'Age since the exchange quote timestamp';
        bottom.append(head);
      }
    }
    top.append(title);
  }
  table.prepend(cols);
  $('columns').replaceChildren(top, bottom);
  applyChainLayout();
}

function columnClass(field) {
  if (greeks[field]) return ' metric-column';
  return sharedQuoteFields.includes(field) ? '' : ' quote-extra';
}

function applyChainLayout() {
  table.dataset.layout = chainLayout;
  const showGreeks = chainLayout === 'greeks';
  $('metrics-source').hidden = !showGreeks;
  $('footer-info').hidden = showGreeks;
  for (const button of $('chain-layout').children) button.setAttribute('aria-pressed', button.dataset.layout === chainLayout);
  const visibleColumns = showGreeks ? metricFields.length + sharedQuoteFields.length : quoteFields.length;
  for (const group of $('columns').querySelectorAll('th.group')) group.colSpan = visibleColumns;
}


function renderRows() {
  bindings = new Map();
  atmIndex = -1;
  $('center').disabled = true;
  const fragment = document.createDocumentFragment();
  rowNodes = chainRows.map(({ strike, call, put }, index) => {
    const row = node('tr');
    row.dataset.strike = strike;
    appendMarket(row, call, 'call', callFields, index);
    const strikeCell = node('th', strikes.format(strike), 'strike');
    strikeCell.scope = 'row';
    row.append(strikeCell);
    appendMarket(row, put, 'put', putFields, index);
    fragment.append(row);
    return row;
  });
  $('rows').replaceChildren(fragment);
  updateActiveContract();
}

function contractName(contract) {
  return [seriesLabel(contract.root), strikes.format(contract.strike), contract.side === 'C' ? 'Call' : 'Put'].join(' ');
}

function appendMarket(row, contract, side, list, index) {
  const cells = {};
  for (const field of list) {
    const clickable = Boolean(contract && ((side === 'call' && field === 'ask') || (side === 'put' && field === 'bid')));
    const cell = node('td', clickable ? undefined : dash, side + columnClass(field) + (clickable ? ' contract-cell' : ''));
    cell.dataset.field = field;
    if (field === 'age') {
      cell.replaceChildren(node('span', dash, 'quote-seconds'), node('span', 'Closed', 'contract-closed'));
    }
    if (clickable) {
      const open = button(dash, () => openDetail(contract, open), 'contract');
      open.tabIndex = -1;
      open.dataset.ticker = contract.ticker;
      open.dataset.side = side;
      open.dataset.index = index;
      open.setAttribute('aria-label', contractName(contract) + ' details');
      cell.append(open);
      cells.button = open;
    }
    row.append(cell);
    cells[field] = cell;
  }
  if (contract) {
    cells.contract = contract;
    bindings.set(contract.ticker, cells);
  }
}

function quoteAge(quote, time) {
  if (!quote) return dash;
  const age = Math.max(0, Math.floor((time - quote.time) / 1000));
  return age + 's';
}

function quoteSource(quote, time) {
  if (!quote) return 'Waiting for quotes';
  if (quote.previous) return 'Previous session · ' + timestamp(quote.time) + (quote.phase === 'curb' ? ' · Curb' : '');
  return 'Last quote · ' + quoteAge(quote, time) + (quote.phase === 'curb' ? ' · Curb' : '');
}

function quoteValues(quote, time) {
  return {
    bid: money(quote?.bid), ask: money(quote?.ask), mid: money(quote?.mid), spread: money(quote?.spread),
    size: quote ? (quote.bidSize ?? dash) + ' / ' + (quote.askSize ?? dash) : dash,
    age: quoteAge(quote, time),
  };
}

function quoteIsStale(quote, time) {
  return Boolean(quote && (quote.previous || tapeState.state === 'disconnected' || time - quote.time > staleAfter));
}

function showQuote(cells, quote, time) {
  const closed = mode === 'live' && !sessionFor(cells.contract, time).currentDate;
  const age = cells.age;
  const session = closed ? 'closed' : 'open';
  if (age.dataset.session !== session) age.dataset.session = session;
  const seconds = quoteAge(quote, time);
  const stampSecond = quote ? Math.floor(quote.time / 1000) : null;
  if (cells.stampSecond !== stampSecond) {
    cells.stampSecond = stampSecond;
    cells.stamp = timestamp(quote?.time);
  }
  const curb = quote?.phase === 'curb' ? ' · Curb' : '';
  const ageTitle = quote?.previous ? 'Previous session · ' + cells.stamp + curb
    : quote ? 'Last quote · ' + seconds + curb + ' · ' + cells.stamp : 'Waiting for quotes';
  const title = closed ? 'Market closed · ' + (quote ? ageTitle : 'No quote available') : ageTitle;
  if (age.title !== title) age.title = title;
  if (!quote && !cells.quoted) return;
  const stale = quoteIsStale(quote, time);
  const source = quote?.previous ? 'previous' : '';
  setText(age.firstElementChild, seconds);
  if (age.dataset.source !== source) age.dataset.source = source;
  const prior = cells.lastPaintedQuote;
  const changedQuote = Boolean(prior) !== Boolean(quote) ||
    prior?.bid !== quote?.bid || prior?.ask !== quote?.ask || prior?.mid !== quote?.mid ||
    prior?.spread !== quote?.spread || prior?.bidSize !== quote?.bidSize || prior?.askSize !== quote?.askSize;
  cells.lastPaintedQuote = quote;
  if (!changedQuote && cells.lastPaintedStale === stale) return;
  const values = changedQuote ? quoteValues(quote, time) : null;
  const flash = cells.quoted && !!quote && !stale && !reducedMotion.matches;
  age.classList.toggle('stale', stale);
  age.classList.toggle('missing', !quote);
  for (const field of priceFields) {
    const cell = cells[field];
    const target = cell.firstElementChild ?? cell;
    const changed = changedQuote && setText(target, values[field]);
    cell.classList.toggle('stale', stale);
    cell.classList.toggle('missing', !quote);
    if (changed && flash && flashingFields.has(field) && values[field] !== dash) {
      cells[field + 'Animation']?.cancel();
      cells[field + 'Animation'] = cell.animate(
        [{ backgroundColor: '#cbe5d2' }, { backgroundColor: 'transparent' }],
        { duration: 420, easing: 'ease-out' },
      );
    }
  }
  cells.quoted = Boolean(quote);
  cells.lastPaintedStale = stale;
}

function visibleContracts() {
  if (!view || activePanel !== 'options' || !chainRows.length || table.hidden) return [];
  const height = rowNodes[0]?.offsetHeight || 31;
  const first = Math.floor(currentScroll / height);
  const count = Math.ceil(scroll.clientHeight / height) + 2;
  return chainRows.slice(Math.max(0, first - 1), first + count).flatMap(row => {
    const sides = narrow.matches ? [row[view.side]] : [row.call, row.put];
    return sides.filter(Boolean).map(contract => contract.ticker);
  });
}

function wantedContracts() {
  return [...new Set([...visibleContracts(), ...view.pins, currentContract?.ticker].filter(Boolean))];
}

function paintTape(only) {
  const time = Date.now();
  if (only) {
    for (const ticker of only) {
      const cells = bindings.get(ticker);
      if (cells) showQuote(cells, quotes.get(ticker), time);
    }
  } else {
    for (const [ticker, cells] of bindings) showQuote(cells, quotes.get(ticker), time);
  }
  for (const [ticker, el] of quoteWatches) {
    if (only && !only.has(ticker)) continue;
    const quote = quotes.get(ticker);
    setText(el, quote ? money(quote.bid) + ' / ' + money(quote.ask) : dash);
    el.title = quoteSource(quote, time);
  }
  if (currentContract && !($('detail').hidden) && (!only || only.has(currentContract.ticker))) {
    const quote = quotes.get(currentContract.ticker);
    const values = quoteValues(quote, time);
    for (const [field, el] of detailQuote) {
      const value = field === 'time' ? timestamp(quote?.time)
        : field === 'status' ? (mode === 'live' && !sessionFor(currentContract, time).currentDate ? 'Market closed · ' : '')
          + (mode === 'live' && !quote && !sessionFor(currentContract, time).currentDate ? 'No quote available' : quoteSource(quote, time))
        : field === 'analytics' ? detailMetrics?.label || metricsLabel(detailMetrics?.sample)
          || (bindings.has(currentContract.ticker) ? metricsSource : '') || dash
        : greeks[field] ? metricText(field, (detailMetrics?.point ?? metrics.get(currentContract.ticker))?.[field])
        : values[field];
      setText(el, value);
    }
  }
  if (!only) displayFeed();
}

function chooseRoving(index, side) {
  const row = chainRows[index];
  if (!row) return;
  const contract = row[side] ?? (!narrow.matches ? row[side === 'call' ? 'put' : 'call'] : null);
  const target = contract && bindings.get(contract.ticker)?.button;
  if (!target) return;
  table.querySelector('.contract[tabindex="0"]')?.setAttribute('tabindex', '-1');
  target.tabIndex = 0;
  selectionAnchor = index;
  return target;
}

function setSide(side) {
  view.side = side;
  table.dataset.side = side;
  for (const button of $('sides').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', button.dataset.side === side);
  }
  chooseRoving(selectionAnchor, side);
  persist();
  queueTape();
}

function selectTicker(ticker) {
  if (!tickerPattern.test(ticker) || ticker === view.ticker) return;
  closeDrawer(false);
  view.ticker = ticker;
  view.expiry = view.series = '';
  persist();
  void loadView();
}

function updateActiveContract() {
  for (const [ticker, cells] of bindings) {
    if (ticker === currentContract?.ticker) cells.button.setAttribute('aria-current', 'true');
    else cells.button.removeAttribute('aria-current');
  }
}

function closeDrawer(restore = true) {
  if (!drawerName) return;
  $(drawerName).hidden = true;
  $('watch-button').setAttribute('aria-expanded', 'false');
  drawerName = null;
  currentContract = null;
  updateActiveContract();
  if (restore) (drawerOrigin?.isConnected ? drawerOrigin : $('watch-button')).focus({ preventScroll: true });
  drawerOrigin = null;
  queueTape();
}

function showDrawer(name, origin) {
  closeDrawer(false);
  drawerName = name;
  drawerOrigin = origin;
  $(name).hidden = false;
  $(name).querySelector('.close').focus({ preventScroll: true });
}

function openDetail(contract, origin) {
  const returnToWatch = watchReturns.get(contract.ticker) === origin;
  showDrawer('detail', returnToWatch ? $('watch-button') : origin);
  currentContract = contract;
  queueTape();
  detailMetrics = null;
  updateActiveContract();
  $('detail-name').textContent = contractName(contract) + ' · ' + expiryText(contract.expiry);
  $('detail-ticker').textContent = contract.ticker;
  detailQuote = new Map();
  $('detail-quotes').replaceChildren(...Object.entries({
    ...fields, time: 'Source timestamp', status: 'Quote status',
    ...Object.fromEntries(metricFields.map(field => [field, greeks[field].join(' · ')])), analytics: 'Analytics source',
  }).map(([field, label]) => {
    const row = node('div');
    const value = node('dd', dash);
    row.append(node('dt', label), value);
    detailQuote.set(field, value);
    return row;
  }));
  updatePinButton();
  paintTape();
  if (!bindings.has(contract.ticker)) void loadDetailMetrics(contract);
}

function updatePinButton() {
  const pinned = view.pins.includes(currentContract?.ticker);
  $('pin').textContent = pinned ? 'Unpin contract' : 'Pin contract';
  $('pin').setAttribute('aria-pressed', pinned);
  $('pin').disabled = !pinned && view.pins.length >= maxPins;
  $('pin').title = $('pin').disabled ? 'Watchlist limit reached' : '';
}

function updateWatch() {
  $('pin-count').textContent = view.pins.length;
  quoteWatches = new Map();
  watchReturns = new Map();
  const list = $('watch-list');
  list.replaceChildren();
  if (!view.pins.length) {
    list.append(node('p', 'Open a contract from the chain to pin it here.', 'watch-info'));
    return;
  }
  for (const ticker of view.pins) {
    const contract = parseContract(ticker);
    const item = node('div', undefined, 'watch-item');
    const open = button(contractName(contract), () => openDetail(contract, open), 'utility');
    watchReturns.set(ticker, open);
    open.append(node('small', ticker));
    const prices = node('span', dash, 'watch-values');
    quoteWatches.set(ticker, prices);
    const remove = button('×', () => {
      const index = view.pins.indexOf(ticker);
      togglePin(ticker);
      (list.children[Math.min(index, view.pins.length - 1)]?.querySelector('button') ?? $('watch').querySelector('.close'))
        .focus({ preventScroll: true });
    }, 'close');
    remove.setAttribute('aria-label', 'Unpin ' + ticker);
    item.append(open, prices, remove);
    list.append(item);
  }
  paintTape();
}

function togglePin(ticker) {
  const index = view.pins.indexOf(ticker);
  if (index >= 0) view.pins.splice(index, 1);
  else if (view.pins.length < maxPins) view.pins.push(ticker);
  persist();
  updatePinButton();
  updateWatch();
  queueTape();
}

function clearTape() {
  tapeRevision++;
  resetStock();
  closeQuoteStream();
  quotes = new Map();
  polledQuotes = new Map();
  historyQuotes = new Map();
  historyCandidates = new Map();
  historyStatus = '';
  resetMetrics();
  historyController?.abort();
  historyController = null;
  for (const cells of bindings.values()) {
    for (const field of ['bid', 'ask', 'mid']) cells[field + 'Animation']?.cancel();
  }
  tapeState = mode === 'demo' ? { state: 'demo', message: 'Synthetic quotes' }
    : hasKey ? { state: 'connecting', message: 'Opening Massive options feed.' }
      : { state: 'key', message: 'Add your Massive key in Settings.' };
}

function switchMode(next) {
  closeDrawer(false);
  mode = next;
  view = views[mode];
  $('mode').textContent = mode === 'demo' ? 'DEMO' : 'REAL-TIME';
  $('mode').dataset.mode = mode;
  setSide(view.side);
  clearTape();
  $('footer-info').textContent = mode === 'live' ? 'Live quotes · 15s fallback refresh' : 'Prices per share · Sizes in contracts';
  updateWatch();
  paintTape();
  void loadView();
}

function queueTape() {
  if (!booted || tapeQueued) return;
  tapeQueued = true;
  queueMicrotask(() => {
    tapeQueued = false;
    if (polling) tapeChangedWhilePolling = true;
    else void tick();
  });
}

async function tick() {
  if (!booted || polling) return;
  polling = true;
  const revision = tapeRevision;
  const requestMode = mode;
  const tickers = wantedContracts();
  try {
    if (mode === 'demo') {
      const previous = quotes;
      const time = Date.now();
      const changed = new Set(previous.keys());
      quotes = new Map(tickers.map(ticker => {
        const quote = previous.get(ticker);
        if (quote?.time === Math.floor(time / 600) * 600) {
          changed.delete(ticker);
          return [ticker, quote];
        }
        changed.add(ticker);
        return [ticker, demoQuote(parseContract(ticker), time)];
      }));
      paintTape(changed);
      if (demoRevision !== revision) {
        demoRevision = revision;
        paintTape();
        await api('tape', { body: { mode, tickers: [] }, signal: AbortSignal.timeout(3000) });
      }
    } else {
      if (hasKey && !quoteStream) openQuoteStream();
      const stockTickers = [...new Set([view.ticker, ...charts.symbols()])].filter(ticker => ticker !== 'SPX');
      const nbboTickers = charts.symbols().filter(ticker => ticker !== 'SPX');
      const chartTickers = charts.liveSymbols();
      const data = await api('tape', { body: { mode, tickers, stockTickers, nbboTickers, chartTickers, client }, signal: AbortSignal.timeout(3000) });
      if (revision !== tapeRevision || data.mode !== mode) return;
      const priorState = tapeState.state;
      const priorMessage = tapeState.message;
      tapeState = data;
      if (data.stocks) {
        if (stockState !== data.stocks.state) {
          stockState = data.stocks.state;
          queueStockPaint();
        }
        const { trades } = data.stocks;
        const nbboQuotes = data.stocks.nbboQuotes ?? [data.stocks.nbbo].filter(Boolean);
        for (const trade of trades) acceptStock(trade.ticker, trade, null);
        for (const quote of nbboQuotes) acceptStock(quote.ticker, null, quote);
        if (nbboTickers.length || charts.quotePanels()?.has('SPX')) {
          const connected = ['waiting', 'streaming'].includes(stockState);
          refreshChartQuotes(new Set(connected ? nbboQuotes.map(quote => quote.ticker) : []),
            new Set(connected ? trades.map(trade => trade.ticker) : []));
        }
        if (hasKey) charts.updateStocks(data.stocks);
      }
      const wanted = new Set(tickers);
      for (const ticker of streamedQuotes.keys()) {
        if (!wanted.has(ticker)) streamedQuotes.delete(ticker);
      }
      if (!streamReady) polledQuotes = new Map(data.quotes.map(quote => [quote.ticker, quote]));
      applyLiveQuotes(tickers, streamReady ? streamedQuotes : polledQuotes);
      if ((priorState === 'disconnected') !== (data.state === 'disconnected')) paintTape();
      else if (priorState !== data.state || priorMessage !== data.message) displayFeed();
      if (hasKey) void refreshQuoteHistory(tickers, revision);
      const metricsInterval = metricsSource.startsWith('Pre-close') ? 60_000 : 5000;
      if (hasKey && Date.now() - metricsRequested >= metricsInterval) void refreshMetrics();
      if (hasKey && Date.now() - lastUnderlyingRequest > 15_000) void refreshUnderlying();
      if (hasKey && Date.now() - historyRequested > 120_000) void refreshHistory();
    }
  } catch {
    if (revision === tapeRevision && requestMode === 'live') {
      const changed = tapeState.state !== 'disconnected';
      tapeState = { state: 'disconnected', message: 'Lost connection to the local server.' };
      stockState = 'disconnected';
      queueStockPaint();
      if (changed) paintTape();
    }
  } finally {
    polling = false;
    if (revision !== tapeRevision || tapeChangedWhilePolling) {
      tapeChangedWhilePolling = false;
      queueTape();
    }
  }
}

const quoteSessionOptions = { includeCurb: true };
let lastContextSecond = -1;
const quoteContext = new Map();
const quoteSessions = new Map();

function sessionFor(contract, now) {
  const second = Math.floor(now / 1000);
  if (second !== lastContextSecond) {
    quoteContext.clear();
    lastContextSecond = second;
  }
  const id = contract.root + '/' + contract.expiry;
  if (!quoteContext.has(id)) quoteContext.set(id, quoteAvailability(contract, now));
  return quoteContext.get(id);
}

function sessionAtQuote(contract, quote) {
  if (!quote) return null;
  if (quote.sessionDate) return { date: quote.sessionDate, phase: quote.phase };
  const id = contract.root + '/' + contract.expiry + '/' + Math.floor(quote.time / 1000);
  if (!quoteSessions.has(id)) {
    if (quoteSessions.size >= 256) quoteSessions.delete(quoteSessions.keys().next().value);
    quoteSessions.set(id, quoteSessionAt(contract, quote.time, quoteSessionOptions));
  }
  return quoteSessions.get(id);
}

function setLiveQuote(target, ticker, live, now) {
  const stored = historyQuotes.get(ticker);
  if (!live && !stored) return target.delete(ticker);
  const contract = bindings.get(ticker)?.contract ?? parseContract(ticker);
  const { currentDate, previousDate } = sessionFor(contract, now);
  let liveSession = sessionAtQuote(contract, live);
  if (live && !liveSession) {
    live = target.get(ticker)?.raw;
    liveSession = sessionAtQuote(contract, live);
  }
  const storedSession = sessionAtQuote(contract, stored);
  const latestFor = date => {
    if (!date) return null;
    if (liveSession?.date === date && (storedSession?.date !== date || live.time >= stored.time)) return live;
    return storedSession?.date === date ? stored : null;
  };
  const current = latestFor(currentDate);
  const previous = !current && latestFor(previousDate);
  const selected = current || previous;
  if (!selected) return target.delete(ticker);
  const old = target.get(ticker);
  const previousSession = Boolean(previous);
  if (old?.raw === selected && old.previous === previousSession) return false;
  target.set(ticker, { ...selected, raw: selected, previous: previousSession,
    phase: (selected === live ? liveSession : storedSession)?.phase,
    sessionDate: previousSession ? previousDate : currentDate });
  return true;
}

function applyLiveQuotes(tickers, incoming) {
  const now = Date.now();
  const wanted = new Set(tickers);
  const changed = new Set();
  for (const ticker of quotes.keys()) {
    if (!wanted.has(ticker) && quotes.delete(ticker)) changed.add(ticker);
  }
  for (const ticker of tickers) {
    if (setLiveQuote(quotes, ticker, incoming.get(ticker), now)) changed.add(ticker);
  }
  if (changed.size) paintTape(changed);
}

function closeQuoteStream() {
  quoteStream?.close();
  quoteStream = undefined;
  streamReady = false;
  streamedQuotes.clear();
  changedQuotes.clear();
}

function paintStreamedOptions() {
  const now = Date.now();
  for (const ticker of changedQuotes) {
    if (!setLiveQuote(quotes, ticker, streamedQuotes.get(ticker), now)) changedQuotes.delete(ticker);
  }
  if (changedQuotes.size) paintTape(changedQuotes);
  changedQuotes.clear();
}

function openQuoteStream() {
  if (!globalThis.EventSource) return;
  const source = new EventSource('/api/quote-stream');
  quoteStream = source;
  source.addEventListener('error', () => { streamReady = false; });
  source.addEventListener('open', () => {
    if (quoteStream === source && mode === 'live') charts.backfillSeconds();
  });
  source.addEventListener('seconds', event => {
    if (quoteStream !== source || mode !== 'live') return;
    const { bars, backfill } = JSON.parse(event.data);
    charts.acceptSeconds(bars);
    if (backfill) charts.backfillSeconds();
  });
  source.addEventListener('stock', event => {
    if (quoteStream !== source || mode !== 'live' || activePanel !== 'charts') return;
    const update = JSON.parse(event.data);
    if (!charts.quotePanels()?.has(update.ticker)) return;
    acceptStock(update.ticker, update.trade, update.nbbo, true);
  });
  source.addEventListener('message', event => {
    if (quoteStream !== source || mode !== 'live') return;
    const batch = JSON.parse(event.data);
    streamReady = true;
    if (batch.reset) {
      for (const ticker of streamedQuotes.keys()) changedQuotes.add(ticker);
      streamedQuotes.clear();
    }
    for (const quote of batch.quotes) {
      const contract = bindings.get(quote.ticker)?.contract ?? parseContract(quote.ticker);
      if (contract && sessionAtQuote(contract, quote) && keepQuote(streamedQuotes, quote)) changedQuotes.add(quote.ticker);
    }
    if (changedQuotes.size) paintStreamedOptions();
  });
}

async function refreshQuoteHistory(tickers, revision) {
  if (historyController || activePanel !== 'options') return;
  const now = Date.now();
  const visible = new Set(visibleContracts());
  const needed = tickers.filter(ticker => {
    const quote = quotes.get(ticker);
    const nextCheck = historyCandidates.get(ticker) ?? 0;
    return visible.has(ticker) ? quoteRefreshDue(quote, nextCheck, now)
      : (!quote || quote.previous) && nextCheck <= now;
  }).slice(0, 48);
  if (!needed.length) return;
  const controller = new AbortController();
  historyController = controller;
  for (const ticker of needed) {
    historyCandidates.set(ticker, now + (visible.has(ticker) ? quoteRefreshInterval : 25_000));
  }
  try {
    const data = await api('quote-history', { body: { tickers: needed }, signal: controller.signal });
    if (revision !== tapeRevision || controller.signal.aborted) return;
    const found = new Map(data.quotes.map(quote => [quote.ticker, quote]));
    for (const ticker of needed) {
      if (found.has(ticker)) historyQuotes.set(ticker, found.get(ticker));
      else if (!data.partial) historyQuotes.delete(ticker);
    }
    historyStatus = data.partial ? 'Some historical quotes are unavailable.' : '';
    for (const [ticker, expiry] of historyCandidates) {
      if (expiry <= now && !tickers.includes(ticker)) {
        historyCandidates.delete(ticker);
        historyQuotes.delete(ticker);
      }
    }
    applyLiveQuotes(wantedContracts(), streamReady ? streamedQuotes : polledQuotes);
    displayFeed();
  } catch (error) {
    if (revision === tapeRevision && !controller.signal.aborted) {
      historyStatus = error.code === 'entitlement' ? 'Historical bid/ask access unavailable.'
        : 'Historical bid/ask unavailable. Retrying.';
    }
  } finally {
    if (historyController === controller) historyController = null;
  }
}

function selectPanel(panel) {
  if (activePanel === panel) return;
  activePanel = panel;
  const charting = panel === 'charts';
  $('options-panel').hidden = charting;
  $('options-tab').setAttribute('aria-pressed', !charting);
  $('charts-tab').setAttribute('aria-pressed', charting);
  if (charting) {
    closeDrawer(false);
    if (view) charts.show(view.ticker, { demo: mode === 'demo' });
    paintStock();
    refreshChartQuotes();
  } else {
    charts.hide();
    displayUnderlying();
    void refreshMetrics();
  }
  queueTape();
}

$('options-tab').addEventListener('click', () => selectPanel('options'));
$('charts-tab').addEventListener('click', () => selectPanel('charts'));

let demoRevision = -1;
function openSettings() {
  $('settings-status').textContent = '';
  $('settings').querySelector('input[value="' + mode + '"]').checked = true;
  $('key-state').textContent = hasKey ? 'A key is loaded for this server session.' : 'No key loaded. You can also set MASSIVE_API_KEY before launch.';
  $('clear-key').disabled = !hasKey;
  $('settings').showModal();
}

async function changeKey(key) {
  try {
    await updateSettings('key', { key });
    $('settings-status').textContent = hasKey ? 'Session key saved.' : 'Session key cleared.';
  } finally {
    $('key').value = '';
  }
}

async function updateSettings(path, body) {
  $('settings-status').textContent = 'Updating…';
  const controls = [...$('settings').querySelectorAll('.form-actions button')];
  controls.forEach(el => { el.disabled = true; });
  try {
    const data = await api(path, { body });
    if (path === 'key') hasKey = data.hasKey;
    $('key-state').textContent = hasKey ? 'A key is loaded for this server session.' : 'No key loaded.';
    $('settings-status').textContent = path === 'retry' ? 'Feed retry requested.' : '';
    clearTape();
    paintTape();
    if (path === 'key') void loadView();
  } catch (error) {
    $('settings-status').textContent = error.message || 'The local server is unavailable.';
    throw error;
  } finally {
    controls.forEach(el => { el.disabled = false; });
    $('clear-key').disabled = !hasKey;
  }
}

const search = $('search');
const suggestions = $('suggestions');
let searchItems = [];
let searchIndex = -1;

function selectSearch(index) {
  const ticker = searchItems[index];
  if (!ticker) return;
  selectTicker(ticker);
  search.value = '';
  hideSearch();
}

function hideSearch() {
  suggestions.hidden = true;
  search.setAttribute('aria-expanded', 'false');
  search.removeAttribute('aria-activedescendant');
}

function paintSearch() {
  suggestions.hidden = !searchItems.length;
  search.setAttribute('aria-expanded', Boolean(searchItems.length));
  suggestions.replaceChildren(...searchItems.map((ticker, i) => {
    const option = node('li', ticker);
    option.id = 'search-' + i;
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', i === searchIndex);
    option.addEventListener('mousedown', event => event.preventDefault());
    option.addEventListener('click', () => selectSearch(i));
    return option;
  }));
  if (searchIndex >= 0) search.setAttribute('aria-activedescendant', 'search-' + searchIndex);
  else search.removeAttribute('aria-activedescendant');
}

function updateSearch() {
  const query = search.value.trim().toUpperCase();
  searchItems = [...new Set([
    ...quickTickers.filter(ticker => ticker.startsWith(query)),
    ...(tickerPattern.test(query) ? [query] : []),
  ])];
  searchIndex = query && searchItems[0] === query ? 0 : -1;
  paintSearch();
}

search.addEventListener('focus', updateSearch);
search.addEventListener('input', updateSearch);
search.addEventListener('blur', hideSearch);
search.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !suggestions.hidden) {
    event.stopPropagation();
    hideSearch();
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (suggestions.hidden) updateSearch();
    if (!searchItems.length) return;
    const step = event.key === 'ArrowDown' ? 1 : -1;
    searchIndex = searchIndex < 0 ? step > 0 ? 0 : searchItems.length - 1
      : (searchIndex + step + searchItems.length) % searchItems.length;
    paintSearch();
  } else if (event.key === 'Enter' && !suggestions.hidden) {
    event.preventDefault();
    selectSearch(Math.max(0, searchIndex));
  }
});

$('quick').addEventListener('click', event => {
  if (view && event.target.dataset.ticker) selectTicker(event.target.dataset.ticker);
});
$('sides').addEventListener('click', event => {
  if (view && event.target.dataset.side) setSide(event.target.dataset.side);
});
$('retry-inline').addEventListener('click', async () => {
  const button = $('retry-inline');
  button.disabled = true;
  try {
    await updateSettings('retry', {});
  } catch (error) {
    tapeState = { state: 'disconnected', message: error.message || 'Could not reach the local server.' };
    displayFeed();
  } finally {
    button.disabled = false;
  }
});

$('volatility-button').addEventListener('click', () => {
  if (!view) return;
  openVolatility(() => {
    const selected = view.expiry;
    const dates = expiries.slice(0, selected && !expiries.slice(0, 8).includes(selected) ? 7 : 8);
    if (selected && !dates.includes(selected)) dates.push(selected);
    return { ticker: view.ticker, demo: mode === 'demo', spot: underlying?.price, expiries: dates,
      root: groups.find(group => group.id === view.series)?.root };
  }, ({ ticker, demo, spot, expiries }) => {
    if (demo) return { source: 'demo', points: demoVolatility(ticker, expiries, spot), retrieved: Date.now(), missing: [] };
    const query = new URLSearchParams({ ticker, mode: 'auto' });
    if (spot) query.set('spot', spot);
    expiries.forEach(expiry => query.append('expiry', expiry));
    return api('volatility?' + query, { signal: loadController.signal });
  });
});

$('more-expiries').addEventListener('click', loadMoreExpiries);
$('center').addEventListener('click', () => centerStrike(atmIndex));
scroll.addEventListener('scroll', () => {
  currentScroll = scroll.scrollTop;
  queueTape();
}, { passive: true });
scroll.addEventListener('focusin', event => {
  const { index, side } = event.target.dataset;
  if (index !== undefined) chooseRoving(Number(index), side);
});
scroll.addEventListener('keydown', event => {
  const target = event.target;
  if (!target.matches('.contract') && target !== scroll) return;
  if (event.key === 'Enter' && target.matches('.contract')) {
    event.preventDefault();
    target.click();
    return;
  }
  const steps = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity };
  if (event.key in steps) {
    event.preventDefault();
    const step = steps[event.key];
    const start = target === scroll ? selectionAnchor : Number(target.dataset.index) + step;
    const side = target.dataset.side ?? view.side;
    for (let i = Math.min(Math.max(start, 0), chainRows.length - 1); i >= 0 && i < chainRows.length; i += Math.sign(step)) {
      if (!chainRows[i][side]) continue;
      const next = chooseRoving(i, side);
      next?.focus();
      if (rowNodes[i].offsetTop < scroll.scrollTop + $('columns').offsetHeight) {
        scroll.scrollTop = rowNodes[i].offsetTop - $('columns').offsetHeight;
      }
      break;
    }
  } else if (!narrow.matches && target.matches('.contract') && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
    event.preventDefault();
    chooseRoving(Number(target.dataset.index), event.key === 'ArrowLeft' ? 'call' : 'put')?.focus();
  }
});
narrow.addEventListener('change', () => {
  if (view) chooseRoving(selectionAnchor, view.side);
  queueTape();
});
new ResizeObserver(queueTape).observe(scroll);
$('watch-button').addEventListener('click', () => {
  if (!view) return;
  if (drawerName === 'watch') closeDrawer();
  else {
    showDrawer('watch', $('watch-button'));
    $('watch-button').setAttribute('aria-expanded', 'true');
  }
});
for (const close of document.querySelectorAll('[data-close]')) close.addEventListener('click', () => closeDrawer());
$('pin').addEventListener('click', () => {
  if (currentContract) togglePin(currentContract.ticker);
});
$('settings-button').addEventListener('click', () => { if (view) openSettings(); });
$('settings').addEventListener('change', event => {
  if (event.target.name === 'mode' && event.target.value !== mode) switchMode(event.target.value);
});
$('close-settings').addEventListener('click', () => $('settings').close());
$('settings').addEventListener('close', () => { $('key').value = ''; });
$('key-form').addEventListener('submit', event => {
  event.preventDefault();
  const key = $('key').value.trim();
  if (key) void changeKey(key).catch(() => {});
});
$('clear-key').addEventListener('click', () => { void changeKey('').catch(() => {}); });
$('retry').addEventListener('click', () => { void updateSettings('retry', {}).catch(() => {}); });

document.addEventListener('keydown', event => {
  if ($('settings').open || $('volatility').open) return;
  if (event.key === 'Escape' && drawerName) closeDrawer();
  if (event.key === '/' && !event.altKey && !event.metaKey && !event.ctrlKey && event.target !== search) {
    event.preventDefault();
    search.focus();
    search.select();
  }
});

headings();
if (mode === 'demo') {
  switchMode(mode);
  booted = true;
}
try {
  ({ hasKey } = await api('config', { signal: AbortSignal.timeout(2000) }));
} catch {
  // Demo remains available when the local API is unreachable.
}
if (!booted) {
  switchMode(mode ?? (hasKey ? 'live' : 'demo'));
  booted = true;
}
void tick();
setInterval(tick, 250);
setInterval(() => {
  if (!booted) return;
  if (activePanel === 'options' || drawerName) {
    paintTape(new Set(wantedContracts()));
    displayFeed();
  }
  queueStockPaint();
}, 1000);

window.addEventListener('pagehide', () => {
  closeQuoteStream();
  if (mode !== 'live') return;
  void fetch('/api/release', {
    method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client }),
  }).catch(() => {});
});
