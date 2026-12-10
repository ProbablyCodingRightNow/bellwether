import { aggregateStart, indicators, intradayInterval, mergeChartTail, mergeIntradayBars, priceReturns, seriesByTime, validPrice, visibleRange } from './chart-data.mjs';
import { tickerPattern } from './market.mjs';

const intervals = { '5m': '5 min', '15m': '15 min', '1d': 'Daily' };
const chartModes = { line: 'Line', candles: 'Candles', return: 'Price return' };
const colors = {
  price: '#195448', up: '#23765c', down: '#a64b42', sma: '#9b5e1d',
  ema: '#3f62a0', rsi: '#765280', grid: '#e6e9e1', axis: '#5b655e', cursor: '#75857b',
};
const compareColors = [colors.price, '#4164a3', '#9e521e', '#825485'];
const indicatorLabels = { sma: 'SMA 20', ema: 'EMA 20', rsi: 'RSI 14' };
const priceFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 2 });
const volume = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });
const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' });
const fullDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'America/New_York' });
const shortTime = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
const dash = '—';

function setPressed(node, pressed) {
  node.setAttribute('aria-pressed', String(pressed));
}

function valueText(value, format = priceFormat) {
  return Number.isFinite(value) ? format.format(value) : dash;
}

function yScale(values, top, bottom) {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const padding = (high - low) * 0.09 || Math.abs(high) * 0.01 || 0.005;
  const min = low - padding;
  const max = high + padding;
  return {
    min, max,
    y: value => bottom - (value - min) * (bottom - top) / (max - min),
  };
}

function strokeLine(context, values, x, y, color, separated) {
  context.strokeStyle = color;
  context.fillStyle = color;
  context.lineWidth = 1.7;
  let runStart = -1;
  for (let index = 0; index <= values.length; index++) {
    const value = values[index];
    if (!Number.isFinite(value) || separated[index]) {
      if (runStart === index - 1) {
        context.beginPath();
        context.arc(x(runStart), y(values[runStart]), 2.4, 0, Math.PI * 2);
        context.fill();
      } else if (runStart !== -1) {
        context.stroke();
      }
      runStart = -1;
    }
    if (!Number.isFinite(value)) continue;
    if (runStart === -1) {
      runStart = index;
      context.beginPath();
      context.moveTo(x(index), y(value));
    } else {
      context.lineTo(x(index), y(value));
    }
  }
}

function drawCandles(context, bars, x, y, width) {
  for (const [index, bar] of bars.entries()) {
    if (![bar?.open, bar?.high, bar?.low].every(validPrice)) continue;
    const color = bar.close >= bar.open ? colors.up : colors.down;
    const center = x(index);
    const open = y(bar.open);
    const close = y(bar.close);
    context.strokeStyle = context.fillStyle = color;
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(center, y(bar.high));
    context.lineTo(center, y(bar.low));
    context.stroke();
    context.fillRect(center - width / 2, Math.min(open, close), width, Math.max(1, Math.abs(close - open)));
  }
}

export function createChartView(panel, { loadBars, onSymbolsChange }) {
  panel.innerHTML = `
    <section class="price-chart" aria-labelledby="price-chart-title">
    <header class="price-chart-head">
      <h2 id="price-chart-title">Price chart</h2>
      <span class="price-chart-source" role="status"></span>
      <button type="button" class="utility" data-chart-action="refresh">Refresh</button>
    </header>
    <section class="chart-quote" aria-label="Trades and level 1 quotes">
      <span class="chart-quote-status" id="stock-status" role="status"></span>
      <div class="chart-quote-panels"></div>
      <template>
        <section class="chart-quote-panel">
          <header><h3><i aria-hidden="true"></i><span data-stock="ticker"></span></h3><span data-stock="book-label">L1 NBBO</span></header>
          <div class="chart-quote-grid">
            <div>
              <div data-stock="price-label">Last trade</div>
              <div class="chart-quote-value" data-stock="price">—</div>
            </div>
            <dl data-stock="book">
              <div><dt>Bid</dt><dd class="chart-quote-value" data-stock="bid">—</dd><dd data-stock="bid-size"></dd></div>
              <div><dt>Ask</dt><dd class="chart-quote-value" data-stock="ask">—</dd><dd data-stock="ask-size"></dd></div>
              <div><dt>Spread</dt><dd class="chart-quote-value" data-stock="spread">—</dd></div>
            </dl>
          </div>
          <p class="chart-quote-meta" data-stock="price-source"></p>
          <p class="chart-quote-meta" data-stock="quote-source"></p>
        </section>
      </template>
    </section>
    <div class="price-chart-tools">
      <div class="price-chart-group" role="group" aria-label="Bar interval">
        ${Object.entries(intervals).map(([key, label]) => `<button type="button" data-chart-interval="${key}">${label}</button>`).join('')}
      </div>
      <div class="price-chart-group" role="group" aria-label="Chart view">
        ${Object.entries(chartModes).map(([key, label]) => `<button type="button" data-chart-mode="${key}">${label}</button>`).join('')}
      </div>
      <div class="price-chart-group" role="group" aria-label="Technical indicators">
        ${Object.entries(indicatorLabels).map(([key, label]) => `<button type="button" data-chart-indicator="${key}"><i aria-hidden="true"></i>${label}</button>`).join('')}
      </div>
      <div class="price-chart-group price-chart-navigation" role="group" aria-label="Chart navigation">
        <button type="button" data-chart-action="back" title="Pan left" aria-label="Pan left">←</button>
        <button type="button" data-chart-action="forward" title="Pan right" aria-label="Pan right">→</button>
        <button type="button" data-chart-action="out" title="Zoom out" aria-label="Zoom out">−</button>
        <button type="button" data-chart-action="in" title="Zoom in" aria-label="Zoom in">+</button>
        <button type="button" data-chart-action="reset">Reset view</button>
      </div>
    </div>
    <div class="price-chart-comparisons">
      <div class="price-chart-tickers" aria-label="Chart symbols"></div>
      <form class="price-chart-compare">
        <input aria-label="Comparison ticker" placeholder="Ticker" maxlength="10" autocomplete="off" autocapitalize="characters" spellcheck="false" required>
        <button type="submit">Add comparison</button>
      </form>
      <span class="price-chart-notice" role="status" hidden></span>
    </div>
    <div class="price-chart-figure" tabindex="0" role="region" aria-labelledby="price-chart-title" aria-describedby="price-chart-help price-chart-values" aria-keyshortcuts="ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Home End = - Escape">
      <div class="price-chart-readout" id="price-chart-values"></div>
      <div class="price-chart-plot">
        <canvas aria-hidden="true"></canvas>
        <div class="price-chart-empty" role="status" hidden></div>
      </div>
    </div>
    <footer class="price-chart-foot">
      <span class="price-chart-range"></span>
      <span id="price-chart-help">Drag to pan · Scroll to zoom · Arrow keys to inspect</span>
    </footer>
    <span class="price-chart-announcement" aria-live="polite" aria-atomic="true"></span>
    </section>
  `;
  const container = panel.firstElementChild;
  const find = selector => container.querySelector(selector);
  const title = find('h2');
  const source = find('.price-chart-source');
  const quotePanels = new Map();
  const quoteArea = find('.chart-quote-panels');
  const quoteTemplate = find('.chart-quote template');
  const tickers = find('.price-chart-tickers');
  const compare = find('form');
  const input = compare.elements[0];
  const notice = find('.price-chart-notice');
  const figure = find('.price-chart-figure');
  const canvas = find('canvas');
  const readout = find('.price-chart-readout');
  const announcement = find('.price-chart-announcement');
  const empty = find('.price-chart-empty');
  const rangeLabel = find('.price-chart-range');
  const context = canvas.getContext('2d');
  const activeIndicators = new Set();
  let symbol = '';
  let demo = false;
  let interval = '1d';
  let mode = 'candles';
  let compareSymbols = [];
  let loaded = new Map();
  let results = null;
  let request = null;
  let refreshingTail = false;
  const minuteRevisions = new Map();
  let lastTailRefresh = 0;
  const recentSeconds = new Map();
  const secondCoverage = new Map();
  let liveFrame = 0;
  let boundaryTimer;
  let range = { start: 0, end: 0 };
  let geometry = null;
  let selected = null;
  let cursorY = null;
  let drag = null;

  function allSymbols() {
    return mode === 'return' ? [symbol, ...compareSymbols] : [symbol];
  }

  function liveSymbols() {
    return panel.hidden || demo || !intradayInterval[interval] ? [] : allSymbols();
  }

  function chartSeries(ticker, now) {
    const { bars, completeBefore } = loaded.get(ticker);
    const seconds = recentSeconds.get(ticker);
    return !demo && intradayInterval[interval] && seconds?.size
      ? mergeIntradayBars(bars, [...seconds.values()].map(item => item.bar), interval, now, completeBefore, secondCoverage.get(ticker))
      : bars;
  }

  function queueLiveDraw() {
    if (liveFrame) return;
    liveFrame = requestAnimationFrame(() => {
      liveFrame = 0;
      if (liveSymbols().length && results) renderResults(true);
    });
  }

  function acceptSeconds(bars, streamed = true) {
    const symbols = new Set(liveSymbols());
    const cutoff = Date.now() - 31 * 60_000;
    let changed = false;
    for (const { ticker, ...bar } of bars) {
      if (!symbols.has(ticker) || bar.time < cutoff) continue;
      if (!secondCoverage.has(ticker)) secondCoverage.set(ticker, bar.time);
      if (!recentSeconds.has(ticker)) recentSeconds.set(ticker, new Map());
      const seconds = recentSeconds.get(ticker);
      const previous = seconds.get(bar.time);
      if (!streamed && previous?.streamed) continue;
      seconds.set(bar.time, { bar, streamed });
      changed = true;
    }
    for (const [ticker, seconds] of recentSeconds) {
      if (!symbols.has(ticker)) {
        recentSeconds.delete(ticker);
        secondCoverage.delete(ticker);
      }
      else for (const time of seconds.keys()) if (time < cutoff) seconds.delete(time);
    }
    if (changed) queueLiveDraw();
  }

  async function backfillSeconds() {
    const signal = request?.signal;
    if (!signal || signal.aborted) return;
    const symbols = liveSymbols();
    const replies = await Promise.allSettled(symbols.map(ticker => loadBars(ticker, interval, { signal, demo, seconds: true })));
    if (signal.aborted) return;
    acceptSeconds(replies.flatMap((reply, i) => {
      if (reply.status !== 'fulfilled' || !Number.isFinite(reply.value.start)) return [];
      const ticker = symbols[i];
      secondCoverage.set(ticker, Math.min(secondCoverage.get(ticker) ?? Infinity, reply.value.start));
      return (reply.value.bars ?? []).map(bar => ({ ...bar, ticker }));
    }), false);
    queueLiveDraw();
  }

  function cleanNotice(message = '') {
    notice.textContent = message;
    notice.hidden = !message;
  }

  function paintControls() {
    title.textContent = `${symbol} · ${mode === 'return' ? 'Price return' : 'Price chart'}`;
    for (const button of container.querySelectorAll('[data-chart-interval]')) {
      setPressed(button, button.dataset.chartInterval === interval);
    }
    for (const button of container.querySelectorAll('[data-chart-mode]')) {
      setPressed(button, button.dataset.chartMode === mode);
    }
    for (const button of container.querySelectorAll('[data-chart-indicator]')) {
      const indicator = button.dataset.chartIndicator;
      setPressed(button, activeIndicators.has(indicator));
    }
    const atLimit = compareSymbols.length >= compareColors.length - 1;
    input.disabled = compare.lastElementChild.disabled = atLimit;
  }

  function paintTickers() {
    const chips = allSymbols().map((ticker, index) => {
      const chip = document.createElement(index ? 'button' : 'span');
      chip.className = 'price-chart-ticker';
      const swatch = document.createElement('i');
      swatch.setAttribute('aria-hidden', 'true');
      swatch.style.setProperty('--series-color', compareColors[index]);
      chip.append(swatch, ticker);
      if (index) {
        chip.type = 'button';
        chip.dataset.removeTicker = ticker;
        chip.setAttribute('aria-label', `Remove ${ticker} comparison`);
        const remove = document.createElement('span');
        remove.setAttribute('aria-hidden', 'true');
        remove.textContent = '×';
        chip.append(remove);
      }
      return chip;
    });
    tickers.replaceChildren(...chips);
    paintQuotePanels();
  }

  function paintQuotePanels() {
    const symbols = allSymbols();
    for (const ticker of quotePanels.keys()) {
      if (!symbols.includes(ticker)) quotePanels.delete(ticker);
    }
    const panels = symbols.map((ticker, i) => {
      let panel = quotePanels.get(ticker);
      if (!panel) {
        const element = quoteTemplate.content.firstElementChild.cloneNode(true);
        const fields = Object.fromEntries([...element.querySelectorAll('[data-stock]')].map(el => [el.dataset.stock, el]));
        element.dataset.ticker = ticker;
        element.setAttribute('aria-label', ticker + ' quote');
        fields.ticker.textContent = ticker;
        panel = { element, fields };
        quotePanels.set(ticker, panel);
      }
      panel.element.style.setProperty('--series-color', compareColors[i]);
      for (const [name, el] of Object.entries(panel.fields)) el.id = i === 0 ? 'stock-' + name : '';
      return panel.element;
    });
    quoteArea.replaceChildren(...panels);
  }
  function updateNavigation() {
    const total = results?.times.length ?? 0;
    const count = range.end - range.start;
    for (const button of container.querySelectorAll('.price-chart-navigation button')) {
      const action = button.dataset.chartAction;
      button.disabled = !total
        || (action === 'back' && range.start === 0)
        || (action === 'forward' && range.end === total)
        || (action === 'in' && count <= 12)
        || (action === 'out' && count >= total);
    }
  }

  function resetRange() {
    const total = results?.times.length ?? 0;
    const count = mode === 'return' ? total : (interval === '1d' ? 120 : 100);
    range = visibleRange(total, count, total - count);
    selected = cursorY = null;
  }

  function renderResults(preserveRange = false) {
    const previousTimes = results?.times ?? [];
    const selectionTime = selected == null ? null : previousTimes[selected];
    const atEdge = range.end >= previousTimes.length;
    const span = range.end - range.start;
    const first = previousTimes[range.start];
    const tickerList = allSymbols();
    const primary = loaded.get(symbol);
    const now = Date.now();
    const series = tickerList.map(ticker => chartSeries(ticker, now));
    const map = seriesByTime(series[0]);
    const times = [...map.keys()].sort((a, b) => a - b);
    const bars = times.map(time => map.get(time));
    const technical = indicators(bars.map(bar => bar.close));
    results = { times, bars, technical };
    if (mode === 'return') {
      const comparison = priceReturns(series);
      const indexByTime = new Map(times.map((time, i) => [time, i]));
      const base = map.get(comparison.baseTime)?.close;
      const alignedIndicators = Object.fromEntries(Object.entries(technical).map(([key, values]) => [
        key, comparison.times.map(time => {
          const value = values[indexByTime.get(time)];
          if (value == null) return null;
          return key === 'rsi' ? value : value / base - 1;
        }),
      ]));
      results = { ...comparison, technical: alignedIndicators };
    }
    const feed = primary.feed;
    source.textContent = demo ? 'Demo · Synthetic bars'
      : (typeof feed === 'string' && feed && feed !== 'live' ? feed : feed?.label || 'Massive · Historical bars');
    const missing = tickerList.flatMap((ticker, i) => series[i].some(bar => validPrice(bar.close))
      ? [] : [[ticker, loaded.get(ticker)]]);
    empty.textContent = missing.length ? missing.map(([ticker, result]) =>
      `${ticker}: ${result.error || 'No bars were returned for this interval.'}`).join(' ')
      : mode === 'return' && !results.times.length ? 'No shared price bar across these tickers.' : '';
    empty.hidden = !empty.textContent;
    if (preserveRange && span) {
      const firstIndex = results.times.findIndex(time => time >= first);
      range = visibleRange(results.times.length, span, atEdge ? results.times.length - span : Math.max(firstIndex, 0));
      const index = selectionTime == null ? -1 : results.times.indexOf(selectionTime);
      selected = index >= range.start && index < range.end ? index : null;
    } else {
      resetRange();
    }
    clearTimeout(boundaryTimer);
    if (bars.at(-1)?.forming) {
      const end = aggregateStart(now, interval) + intradayInterval[interval];
      boundaryTimer = setTimeout(queueLiveDraw, end - now);
    }
    draw();
  }

  async function fetchSeries(force = false) {
    onSymbolsChange();
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    void backfillSeconds();
    const tickerList = allSymbols();
    if (force) loaded.clear();
    const pending = tickerList.filter(ticker => !loaded.has(ticker));
    if (pending.length) {
      results = null;
      source.textContent = demo ? 'Demo · Loading bars…' : 'Loading bars…';
      empty.textContent = 'Loading chart…';
      empty.hidden = false;
      resetRange();
      draw();
      const data = await Promise.all(pending.map(async ticker => {
        try {
          const reply = await loadBars(ticker, interval, { signal, demo });
          return [ticker, { bars: reply.bars ?? [], feed: reply.feed, completeBefore: reply.completeBefore }];
        } catch (error) {
          return [ticker, { bars: [], error: error.message || 'Price bars are unavailable.' }];
        }
      }));
      if (signal.aborted) return;
      for (const [ticker, reply] of data) loaded.set(ticker, reply);
    }
    renderResults();
  }

  async function updateStocks({ minutes }) {
    if (panel.hidden || demo) return;
    if (interval === '1d' || refreshingTail || !results || !request || request.signal.aborted) return;
    const symbols = allSymbols().filter(ticker => loaded.has(ticker));
    const now = Date.now();
    const retry = now - lastTailRefresh > 30_000;
    const changed = symbols.filter(ticker => (minutes[ticker] != null && minuteRevisions.get(ticker) !== minutes[ticker]) || retry);
    if (!changed.length || now - lastTailRefresh < 2000) return;
    lastTailRefresh = now;
    refreshingTail = true;
    const { signal } = request;
    try {
      const responses = await Promise.allSettled(changed.map(ticker => loadBars(ticker, interval, { signal, demo, tail: true })));
      if (signal.aborted) return;
      let changedBars = false;
      responses.forEach((result, i) => {
        if (result.status !== 'fulfilled' || !Number.isFinite(result.value.start)) return;
        const ticker = changed[i];
        const cached = loaded.get(ticker);
        minuteRevisions.set(ticker, minutes[ticker]);
        if (!result.value.bars.length) return;
        cached.bars = mergeChartTail(cached.bars, result.value.bars, result.value.completeBefore);
        changedBars = true;
      });
      if (changedBars) renderResults(true);
    } finally {
      refreshingTail = false;
    }
  }

  function barDate(time) {
    const date = fullDate.format(time);
    return interval === '1d' ? date : `${date} · ${shortTime.format(time)} ET`;
  }

  function updateReadout() {
    const index = selected ?? range.end - 1;
    const time = results?.times[index];
    if (time == null) {
      readout.replaceChildren();
      rangeLabel.textContent = '';
      return;
    }
    const isReturn = mode === 'return';
    const fields = isReturn
      ? allSymbols().map((ticker, entry) => [ticker, valueText(results.values[entry][index], percent), compareColors[entry]])
      : Object.entries({ O: 'open', H: 'high', L: 'low', C: 'close', Vol: 'volume' })
        .map(([label, key]) => [label, valueText(results.bars[index]?.[key], key === 'volume' ? volume : priceFormat)]);
    for (const key of activeIndicators) {
      const format = isReturn && key !== 'rsi' ? percent : priceFormat;
      fields.push([indicatorLabels[key], valueText(results.technical[key][index], format), colors[key]]);
    }
    const date = document.createElement('strong');
    date.textContent = barDate(time);
    if (results.bars?.[index]?.forming) {
      const badge = document.createElement('span');
      badge.className = 'price-chart-forming';
      badge.textContent = 'Forming';
      date.append(' ', badge);
    }
    const values = fields.map(([label, value, color]) => {
      const item = document.createElement('span');
      item.append(`${label} `);
      const number = document.createElement('b');
      number.textContent = value;
      if (color) number.style.color = color;
      item.append(number);
      return item;
    });
    readout.replaceChildren(date, ...values);
    const first = results.times[range.start];
    const last = results.times[range.end - 1];
    rangeLabel.textContent = mode === 'return'
      ? `Based on ${barDate(results.baseTime)} · ${range.end - range.start} bars shown`
      : `${shortDate.format(first)} – ${shortDate.format(last)} · ${range.end - range.start} bars shown`;
  }

  function draw() {
    if (panel.hidden) return;
    updateNavigation();
    updateReadout();
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height || !context) return;
    const scale = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * scale);
    const pixelHeight = Math.round(height * scale);
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, width, height);
    geometry = null;
    if (!empty.hidden || !results?.times.length) return;

    const { start, end } = range;
    const times = results.times.slice(start, end);
    const isReturn = mode === 'return';
    const showRSI = activeIndicators.has('rsi');
    const left = 12;
    const right = width - 72;
    const top = 12;
    const bottom = height - 28;
    const priceBottom = showRSI ? bottom - Math.min(105, (bottom - top) * 0.27) : bottom;
    const step = (right - left) / times.length;
    const x = index => left + step * (index + 0.5);
    geometry = { left, right, top, bottom, step, count: times.length };
    const separated = times.map((time, index) => {
      if (interval === '1d' || index === 0) return false;
      const previous = times[index - 1];
      return time - previous > (interval === '5m' ? 300_000 : 900_000);
    });
    const bars = results.bars?.slice(start, end);
    const lines = isReturn
      ? results.values.map((values, index) => [values.slice(start, end), compareColors[index]])
      : [];
    for (const key of activeIndicators) {
      if (key !== 'rsi') lines.push([results.technical[key].slice(start, end), colors[key]]);
    }
    const domain = isReturn ? [0] : bars.flatMap(bar => mode === 'candles' ? [bar.low, bar.high, bar.close] : [bar.close]);
    const numbers = domain.concat(lines.flatMap(([values]) => values)).filter(Number.isFinite);
    const { min, max, y } = yScale(numbers, top, priceBottom);

    context.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
    context.textBaseline = 'middle';
    const horizontal = (at, label, color = colors.grid) => {
      context.strokeStyle = color;
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(left, at);
      context.lineTo(right, at);
      context.stroke();
      context.fillStyle = colors.axis;
      context.textAlign = 'left';
      context.fillText(label, right + 8, at);
    };
    const ticks = Math.max(2, Math.min(6, Math.floor((priceBottom - top) / 47)));
    for (let index = 0; index <= ticks; index++) {
      const value = min + (max - min) * index / ticks;
      horizontal(y(value), valueText(value, isReturn ? percent : priceFormat));
    }
    if (isReturn && min < 0 && max > 0) horizontal(y(0), '', '#a7b6aa');

    if (mode === 'candles') drawCandles(context, bars, x, y, Math.max(1, Math.min(13, step * 0.65)));
    if (mode === 'line') strokeLine(context, bars.map(bar => bar.close), x, y, colors.price, separated);
    for (const [values, color] of lines) strokeLine(context, values, x, y, color, separated);

    if (showRSI) {
      const rsiTop = priceBottom + 18;
      const rsiY = value => bottom - value * (bottom - rsiTop) / 100;
      context.fillStyle = '#f7f4f8';
      context.fillRect(left, rsiY(70), right - left, rsiY(30) - rsiY(70));
      horizontal(rsiY(70), '70');
      horizontal(rsiY(30), '30');
      horizontal(bottom, '0');
      context.fillStyle = colors.rsi;
      context.textAlign = 'left';
      context.fillText('RSI 14', left + 4, rsiTop);
      strokeLine(context, results.technical.rsi.slice(start, end), x, rsiY, colors.rsi, separated);
    }

    const labelCount = Math.max(2, Math.floor((right - left) / 128));
    context.fillStyle = colors.axis;
    const intraday = interval !== '1d';
    const singleDay = shortDate.format(times[0]) === shortDate.format(times.at(-1));
    for (let tick = 0; tick < Math.min(labelCount, times.length); tick++) {
      const index = times.length < labelCount ? tick : Math.round(tick * (times.length - 1) / (labelCount - 1));
      const time = times[index];
      const label = !intraday ? shortDate.format(time)
        : singleDay ? shortTime.format(time) : `${shortDate.format(time)} ${shortTime.format(time)}`;
      const half = context.measureText(label).width / 2;
      context.textAlign = 'center';
      context.fillText(label, Math.max(left + half, Math.min(right - half, x(index))), bottom + 14);
    }

    if (selected == null) return;
    const cross = x(selected - start);
    if (cross < left || cross > right) return;
    context.strokeStyle = colors.cursor;
    context.lineWidth = 1;
    context.setLineDash([4, 3]);
    context.beginPath();
    context.moveTo(cross, top);
    context.lineTo(cross, bottom);
    if (cursorY != null) {
      context.moveTo(left, cursorY);
      context.lineTo(right, cursorY);
    }
    context.stroke();
    context.setLineDash([]);
    const index = selected - start;
    const points = isReturn ? lines.map(([values, color]) => [values[index], color])
      : [[bars[index]?.close, colors.price], ...lines.map(([values, color]) => [values[index], color])];
    for (const [value, color] of points) {
      if (!Number.isFinite(value)) continue;
      context.fillStyle = color;
      context.beginPath();
      context.arc(cross, y(value), 3, 0, Math.PI * 2);
      context.fill();
    }
  }

  function move(start, count = range.end - range.start) {
    if (!results?.times.length) return;
    range = visibleRange(results.times.length, count, start);
    selected = cursorY = null;
    draw();
  }

  function zoom(inward, at = 0.5) {
    const total = results?.times.length ?? 0;
    if (!total) return;
    const current = range.end - range.start;
    const count = Math.min(total, Math.max(12, Math.round(current * (inward ? 0.8 : 1.25))));
    if (count !== current) move(range.start + (current - count) * at, count);
  }

  function chooseMode(next) {
    mode = next;
    cleanNotice();
    paintControls();
    paintTickers();
    void fetchSeries();
  }

  function inspect(event) {
    if (!geometry) return;
    const { left, right, top, bottom, step, count } = geometry;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    selected = x >= left && x <= right && y >= top && y <= bottom
      ? range.start + Math.min(count - 1, Math.floor((x - left) / step)) : null;
    cursorY = selected == null ? null : y;
    draw();
  }

  container.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const { chartInterval, chartMode, chartIndicator, chartAction, removeTicker } = button.dataset;
    if (chartInterval && chartInterval !== interval) {
      interval = chartInterval;
      loaded.clear();
      paintControls();
      void fetchSeries();
    }
    if (chartMode && chartMode !== mode) chooseMode(chartMode);
    if (chartIndicator) {
      if (activeIndicators.has(chartIndicator)) activeIndicators.delete(chartIndicator);
      else activeIndicators.add(chartIndicator);
      paintControls();
      draw();
    }
    if (removeTicker) {
      compareSymbols = compareSymbols.filter(ticker => ticker !== removeTicker);
      paintControls();
      paintTickers();
      input.focus();
      void fetchSeries();
    }
    const distance = Math.max(1, Math.floor((range.end - range.start) / 4));
    if (chartAction === 'forward') move(range.start + distance);
    if (chartAction === 'back') move(range.start - distance);
    if (chartAction === 'in') zoom(true);
    if (chartAction === 'out') zoom(false);
    if (chartAction === 'refresh') void fetchSeries(true);
    if (chartAction === 'reset') {
      resetRange();
      draw();
    }
  });

  compare.addEventListener('submit', event => {
    event.preventDefault();
    const ticker = input.value.trim().toUpperCase();
    if (!tickerPattern.test(ticker)) {
      cleanNotice('Enter a valid ticker.');
      return;
    }
    if (ticker === symbol || compareSymbols.includes(ticker)) {
      cleanNotice(`${ticker} is already selected.`);
      return;
    }
    if (compareSymbols.length >= compareColors.length - 1) return;
    compareSymbols.push(ticker);
    input.value = '';
    chooseMode('return');
  });

  canvas.addEventListener('pointerdown', event => {
    if (!geometry || !event.isPrimary || event.button !== 0) return;
    figure.focus({ preventScroll: true });
    drag = { pointer: event.pointerId, x: event.clientX, start: range.start, step: geometry.step };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', event => {
    if (!drag) {
      inspect(event);
      return;
    }
    if (event.pointerId !== drag.pointer) return;
    const delta = drag.x - event.clientX;
    if (Math.abs(delta) > 3) move(drag.start + delta / drag.step);
  });
  canvas.addEventListener('pointerup', event => {
    if (event.pointerId === drag?.pointer) {
      drag = null;
      inspect(event);
    }
  });
  canvas.addEventListener('lostpointercapture', () => { drag = null; });
  canvas.addEventListener('pointerleave', () => {
    if (drag) return;
    selected = cursorY = null;
    draw();
  });
  canvas.addEventListener('wheel', event => {
    if (!geometry || !event.deltaY || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const { left, right } = geometry;
    const x = event.clientX - canvas.getBoundingClientRect().left;
    zoom(event.deltaY < 0, Math.max(0, Math.min(1, (x - left) / (right - left))));
  }, { passive: false });
  figure.addEventListener('keydown', event => {
    if (!results?.times.length) return;
    const direction = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (direction) {
      if (event.shiftKey) {
        move(range.start + direction * Math.max(1, Math.floor((range.end - range.start) / 4)));
      } else {
        const next = selected == null ? range.end - 1 : Math.max(0, Math.min(results.times.length - 1, selected + direction));
        if (next < range.start || next >= range.end) {
          const count = range.end - range.start;
          range = visibleRange(results.times.length, count, direction < 0 ? next : next - count + 1);
        }
        selected = next;
      }
    } else if (event.key === '+' || event.key === '=') {
      zoom(true);
    } else if (event.key === '-') {
      zoom(false);
    } else if (event.key === 'Home') {
      move(0);
    } else if (event.key === 'End') {
      move(results.times.length - (range.end - range.start));
    } else if (event.key === 'Escape') {
      selected = null;
    } else {
      return;
    }
    event.preventDefault();
    cursorY = null;
    draw();
    if (direction && !event.shiftKey) {
      announcement.textContent = [...readout.children].map(field => field.textContent).join(', ');
    }
  });

  new ResizeObserver(draw).observe(canvas);

  return {
    symbols: () => panel.hidden || demo ? [] : allSymbols(),
    quotePanels: () => panel.hidden ? null : quotePanels,
    liveSymbols,
    acceptSeconds,
    backfillSeconds,
    updateStocks,
    show(ticker, options = {}) {
      const nextDemo = Boolean(options.demo);
      if (symbol === ticker && demo === nextDemo && !panel.hidden) return;
      if (symbol !== ticker || demo !== nextDemo) {
        symbol = ticker;
        demo = nextDemo;
        loaded = new Map();
        recentSeconds.clear();
        secondCoverage.clear();
        lastTailRefresh = 0;
        minuteRevisions.clear();
        compareSymbols = compareSymbols.filter(other => other !== ticker);
      }
      panel.hidden = false;
      cleanNotice();
      paintControls();
      paintTickers();
      void fetchSeries();
    },
    hide() {
      request?.abort();
      clearTimeout(boundaryTimer);
      cancelAnimationFrame(liveFrame);
      liveFrame = 0;
      recentSeconds.clear();
      secondCoverage.clear();
      panel.hidden = true;
      selected = cursorY = drag = null;
    },
  };
}
