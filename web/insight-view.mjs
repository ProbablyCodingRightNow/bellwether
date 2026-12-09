import { seriesLabel } from './market.mjs';
import { priceReturns, returnPeriods, surfaceOffsets, surfaceRows } from './insights.mjs';
import { surfaceChart, surfaceMesh } from './surface-3d.mjs';

const $ = id => document.getElementById(id);
const volatility = $('volatility');
const percent = new Intl.NumberFormat('en-US', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
const signedPercent = new Intl.NumberFormat('en-US', {
  style: 'percent', signDisplay: 'exceptZero', minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const strikeFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
const dateFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
});
const dash = '—';
const returnNodes = new Map();
const number = new Intl.NumberFormat('en-US');

function element(tag, text = '', className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

for (const label of returnPeriods) {
  const row = element('div');
  const value = element('dd', dash);
  row.append(element('dt', label), value);
  $('returns').append(row);
  returnNodes.set(label, value);
}

export function paintReturns({ ticker, closes, historyState, demo }) {
  for (const { label, value, base, latest } of priceReturns(closes ?? [])) {
    const node = returnNodes.get(label);
    node.textContent = value == null ? dash : signedPercent.format(value);
    node.dataset.direction = value > 0 ? 'up' : value < 0 ? 'down' : '';
    node.title = base ? `${base.date} · ${strikeFormat.format(base.close)} → ${latest.date} · ${strikeFormat.format(latest.close)}` : 'Close unavailable';
  }
  $('returns-status').textContent = historyState === 'loading' ? 'Loading session prices…'
    : historyState === 'error' ? 'Close history unavailable'
      : demo ? 'Synthetic price returns' : ticker === 'SPX' ? 'Index session returns' : 'Regular-session returns';
  $('returns-status').title = 'Returns use daily session prices. D compares trading sessions. 1M and 1Y start at the first close after the calendar cutoff. YTD starts at the first close of the year.';
}

let selection = null;
let heatmapSide = 'OTM';
let plotSide = 'C';
let mode = 'heatmap';
let info = null;
let refreshAction;
let revision = 0;

function button(text, className) {
  const node = element('button', text, className);
  node.type = 'button';
  return node;
}

function group(label, className) {
  const node = element('div', '', className);
  node.setAttribute('role', 'group');
  node.setAttribute('aria-label', label);
  return node;
}

const viewOptions = group('IV surface view', 'segmented surface-view-options');
const heatmapButton = button('Heatmap');
const plotButton = button('3D surface');
viewOptions.append(heatmapButton, plotButton);
const sideOptions = $('volatility-sides');
sideOptions.before(viewOptions);

const plot = element('section', '', 'surface-plot');
const controls = element('div', '', 'surface-controls');
const filters = element('div', '', 'surface-filters');
const seriesControl = element('label', 'Series', 'surface-field');
const seriesSelect = element('select');
seriesControl.append(seriesSelect);
const interpolationControl = element('label', '', 'surface-field');
const interpolate = element('input');
interpolate.type = 'checkbox';
interpolationControl.append(interpolate, ' Interpolate between strikes');
filters.append(seriesControl, interpolationControl);
const camera = group('3D camera', 'surface-camera');
const zoomOut = button('−', 'utility');
const zoomIn = button('+', 'utility');
const reset = button('Reset view', 'utility');
zoomOut.setAttribute('aria-label', 'Zoom out');
zoomIn.setAttribute('aria-label', 'Zoom in');
camera.append(zoomOut, zoomIn, reset);
controls.append(filters, camera);
const canvas = element('canvas', 'Use the heatmap view to inspect IV without the 3D chart.', 'surface-canvas');
canvas.tabIndex = 0;
canvas.setAttribute('aria-label', '3D implied volatility by moneyness and expiry');
canvas.setAttribute('aria-describedby', 'surface-instructions');
const help = element('div', '', 'surface-help');
const instructions = element('p', 'Drag to rotate · Scroll to zoom · Hover or tap a point for details');
instructions.id = 'surface-instructions';
instructions.title = 'Keyboard: arrow keys rotate, + and − zoom, Home resets, [ and ] inspect reported contracts.';
const legend = element('div', '', 'surface-legend');
const estimateLegend = element('span', 'Interpolated', 'surface-estimated');
legend.append(element('span', 'Reported IV', 'surface-reported'), estimateLegend);
help.append(instructions, legend);
plot.append(controls, canvas, help);
$('volatility-grid').after(plot);
plot.hidden = true;
const chart = surfaceChart(canvas, point => {
  if (point && info) paintSelection(point, info.spot);
  else $('volatility-detail').hidden = true;
});

function syncControls() {
  const isPlot = mode === '3d';
  heatmapButton.setAttribute('aria-pressed', !isPlot);
  plotButton.setAttribute('aria-pressed', isPlot);
  for (const control of sideOptions.children) {
    control.hidden = isPlot && control.dataset.volSide === 'OTM';
    control.setAttribute('aria-pressed', control.dataset.volSide === (isPlot ? plotSide : heatmapSide));
  }
}

function setMode(next) {
  if (next === mode) return;
  mode = next;
  syncControls();
  if (info) paintSurface();
}

syncControls();
heatmapButton.addEventListener('click', () => setMode('heatmap'));
plotButton.addEventListener('click', () => setMode('3d'));
seriesSelect.addEventListener('change', paintPlot);
interpolate.addEventListener('change', paintPlot);
zoomOut.addEventListener('click', () => chart.zoom(1 / 1.2));
zoomIn.addEventListener('click', () => chart.zoom(1.2));
reset.addEventListener('click', chart.reset);
$('close-volatility').addEventListener('click', () => volatility.close());
$('refresh-volatility').addEventListener('click', () => void refreshAction?.());
volatility.addEventListener('close', () => { revision++; });
sideOptions.addEventListener('click', event => {
  const next = event.target.dataset.volSide;
  if (!next) return;
  if (mode === '3d') plotSide = next;
  else heatmapSide = next;
  syncControls();
  if (info) paintSurface();
});

export function openVolatility(getContext, loadSurface) {
  refreshAction = async () => {
    const id = ++revision;
    const context = getContext();
    info = selection = null;
    $('volatility-heading').textContent = context.ticker + ' · IV surface';
    $('volatility-source').textContent = context.demo ? 'DEMO · Synthetic implied volatility' : 'Massive · Implied volatility';
    $('volatility-grid').hidden = $('volatility-detail').hidden = plot.hidden = true;
    chart.show(null);
    $('volatility-grid').replaceChildren();
    if (!context.expiries.length || (context.demo && !context.spot)) {
      $('refresh-volatility').disabled = false;
      $('volatility-status').textContent = context.expiries.length ? 'Waiting for an underlying price.' : 'Waiting for listed expiries.';
      return;
    }
    $('refresh-volatility').disabled = true;
    $('volatility-status').textContent = 'Loading implied volatility…';
    try {
      const result = await loadSurface(context);
      if (id !== revision || !volatility.open) return;
      info = { ...context, ...result };
      const roots = [...new Set(info.points.filter(Boolean).map(point => point.root))].sort();
      const previousRoot = seriesSelect.value;
      seriesSelect.replaceChildren(...roots.map(root => new Option(seriesLabel(root), root)));
      if (roots.includes(context.root)) seriesSelect.value = context.root;
      else if (roots.includes(previousRoot)) seriesSelect.value = previousRoot;
      paintSurface();
    } catch (error) {
      if (id === revision && volatility.open) {
        $('volatility-status').textContent = error.message || 'Implied volatility is unavailable.';
      }
    } finally {
      if (id === revision) $('refresh-volatility').disabled = false;
    }
  };
  if (!volatility.open) volatility.showModal();
  void refreshAction();
}

function sourceLabel({ spot, demo, source, asOf, sampleTime, retrieved }) {
  const price = Number.isFinite(spot) ? ' · Spot ' + strikeFormat.format(spot) : '';
  if (source === 'pre-close') {
    const at = sampleTime == null ? '' : ' ' + timeFormat.format(new Date(sampleTime));
    return 'Massive · Pre-close IV snapshot · ' + (asOf ?? '') + at + price;
  }
  const label = demo || source === 'demo' ? 'DEMO · Synthetic IV' : 'Massive · Option snapshot IV';
  const at = retrieved == null ? '' : ' · Retrieved ' + timeFormat.format(new Date(retrieved));
  return label + price + at;
}

function paintSurface() {
  selection = null;
  $('volatility-detail').hidden = true;
  $('volatility-source').textContent = sourceLabel(info);
  plot.hidden = mode !== '3d';
  $('volatility-grid').hidden = mode === '3d';
  if (mode === '3d') paintPlot();
  else paintHeatmap();
}

function paintPlot() {
  const { points, spot, expiries, missing = [] } = info;
  const mesh = surfaceMesh(points, {
    root: seriesSelect.value, side: plotSide, spot, expiries: [...expiries, ...missing], interpolate: interpolate.checked,
  });
  chart.show(mesh);
  const count = mesh.points.length;
  const unavailable = missing.length ? ' Unavailable expiries are shown as gaps.' : '';
  const estimates = interpolate.checked && !mesh.faces.some(face => face.estimated) ? ' No eligible gaps to interpolate.' : '';
  $('volatility-status').textContent = count
    ? number.format(count) + (count === 1 ? ' reported contract. ' : ' reported contracts. ')
      + 'Moneyness uses strike ÷ sample spot − 1.' + unavailable + estimates
    : 'No implied volatility returned for this series and side.';
  estimateLegend.hidden = !interpolate.checked;
  canvas.hidden = help.hidden = camera.hidden = !count;
  $('volatility-detail').hidden = true;
}

function paintHeatmap() {
  const { points, spot, missing = [] } = info;
  const side = heatmapSide;
  const reference = spot ?? points.find(point => point?.spot > 0)?.spot;
  const normalized = points.map(point => point?.spot > 0
    ? { ...point, strike: (point.strike / point.spot) * reference, reported: point }
    : point);
  const rows = surfaceRows(normalized, reference, side);
  const samples = rows.flatMap(row => row.cells.filter(Boolean).map(cell => cell.iv));
  const grid = $('volatility-grid');
  grid.hidden = !rows.length;
  $('volatility-status').textContent = samples.length
    ? 'Strike relative to sample spot · Nearest listed strike in each band.'
      + (side === 'OTM' ? ' Puts below spot, calls above.' : '')
      + (missing.length ? ' Unavailable expiries: ' + missing.map(dateLabel).join(', ') + '.' : '')
    : 'No implied volatility returned for this side and strike range.';

  const min = Math.min(...samples);
  const max = Math.max(...samples);
  const table = element('table', '', 'volatility-table');
  table.setAttribute('aria-label', 'Implied volatility heatmap');
  const head = element('tr');
  appendHeader(head, 'Expiry / series', 'col');
  for (const offset of surfaceOffsets) appendHeader(head, offset === 0 ? 'ATM' : (offset > 0 ? '+' : '') + offset + '%', 'col');
  table.createTHead().append(head);
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    appendHeader(tr, dateLabel(row.expiry) + ' · ' + seriesLabel(row.root), 'row');
    for (const cell of row.cells) {
      const point = cell?.reported ?? cell;
      const td = tr.insertCell();
      if (!point) {
        td.textContent = dash;
        continue;
      }
      const tone = max === min ? 2 : Math.round(4 * (point.iv - min) / (max - min));
      const button = element('button', formatIV(point.iv), 'iv-cell tone-' + tone);
      button.type = 'button';
      button.title = strikeFormat.format(point.strike) + ' strike · ' + point.ticker;
      button.setAttribute('aria-label', point.ticker + ' · IV ' + button.textContent);
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => {
        selection?.setAttribute('aria-pressed', 'false');
        selection = button;
        selection.setAttribute('aria-pressed', 'true');
        paintSelection(point, reference);
      });
      td.append(button);
    }
  }
  grid.replaceChildren(table);
  $('volatility-detail').hidden = true;
}

function appendHeader(row, value, scope) {
  const th = element('th', value);
  th.scope = scope;
  row.append(th);
}

function formatIV(iv) { return iv < .001 ? '<0.1%' : percent.format(iv); }

function dateLabel(date) { return dateFormat.format(new Date(date + 'T12:00:00Z')); }

function paintSelection(point, spot) {
  const detail = $('volatility-detail');
  const sampleSpot = point.spot > 0 ? point.spot : spot;
  const moneyness = sampleSpot > 0 ? ' (' + signedPercent.format(point.strike / sampleSpot - 1) + ' vs spot)' : '';
  detail.replaceChildren(
    element('strong', point.ticker),
    element('span', dateLabel(point.expiry) + ' · ' + (point.side === 'C' ? 'Call' : 'Put')),
    element('span', 'Strike ' + strikeFormat.format(point.strike) + moneyness),
    element('span', 'Sample spot ' + (sampleSpot > 0 ? strikeFormat.format(sampleSpot) : dash)),
    element('span', 'IV ' + formatIV(point.iv)),
    element('span', 'Delta ' + (point.delta == null ? dash : point.delta.toFixed(2))),
    element('span', 'Open interest ' + (point.openInterest == null ? dash : number.format(point.openInterest))),
  );
  detail.hidden = false;
}
