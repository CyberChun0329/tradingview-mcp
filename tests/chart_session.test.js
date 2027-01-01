import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, runInContext } from 'node:vm';
import { connect, disconnect } from '../src/connection.js';
import { CHART_STATE, matchesChart, waitForChartReady } from '../src/wait.js';
import { searchStudies } from '../src/core/indicators.js';
import { getOhlcv, getQuote } from '../src/core/data.js';
import { captureScreenshot } from '../src/core/capture.js';
import { batchRun } from '../src/core/batch.js';
import { setSymbol, setTimeframe } from '../src/core/chart.js';
import * as pane from '../src/core/pane.js';
import { registerBatchTools } from '../src/tools/batch.js';

afterEach(disconnect);

async function desktop(t) {
  const location = { href: 'https://www.tradingview.com/chart/example/' };
  const state = { active: 0, changes: [] };
  const charts = ['NASDAQ:A', 'NYSE:B', 'NYSE:C'].map((name, i) => {
    const bars = { firstIndex: () => 0, size: () => 3, lastIndex: () => 2, valueAt: () => [1, 2, 3, 0, 0, 1] };
    const series = { bars: () => bars, isLoading: () => false, isCompleted: () => true,
      symbolInfo: () => ({ full_name: charts[i].name }), interval: () => charts[i].tf };
    const widget = {
      id: () => 'pane-' + i,
      _mainDiv: { click() { state.active = i; } },
      model: () => ({ mainSeries: () => series }),
    };
    return {
      _chartWidget: widget, name, tf: '60', bars, series,
      symbol() { return this.name; },
      resolution() { return this.tf; },
      setSymbol(value) { state.changes.push([i, value]); this.name = value; },
      setResolution(value) { state.changes.push([i, value]); this.tf = value === 'D' ? '1D' : value; },
    };
  });
  const api = {
    _activeChartWidgetWV: { value: () => charts[state.active] },
    _chartWidgetCollection: { getAll: () => charts.map(c => c._chartWidget) },
  };
  const context = createContext({ location, window: { TradingViewApi: api }, document: { querySelector: () => null } });
  const enable = async () => {};
  const client = {
    Page: { enable }, DOM: { enable }, close: enable,
    Runtime: { enable, evaluate: async ({ expression }) => ({ result: { value: await runInContext(expression, context) } }) },
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json([{ type: 'page', id: 'chart', url: location.href }]));
  await connect('chart', { open: async () => client, delay: enable });
  return { state, charts, api, client, context };
}

test('symbol, exchange, timeframe and live data must match', async () => {
  const state = { symbol: 'NYSE:ABC', resolution: '1D', ready: false };
  assert.equal(matchesChart(state, 'abc', 'D'), true);
  assert.equal(matchesChart(state, 'NASDAQ:ABC', 'D'), false);
  assert.equal(matchesChart(state, 'AB', 'D'), false);
  assert.equal(matchesChart(state, 'ABC', '60'), false);
  assert.equal(await waitForChartReady('ABC', 'D', 5, async () => state), false);
});

test('old bars and missing load signals cannot establish readiness after a metadata switch', async t => {
  const { charts, client } = await desktop(t);
  const series = charts[0].series;
  const ready = async () => (await client.Runtime.evaluate({ expression: CHART_STATE })).result.value.ready;
  assert.equal(await ready(), true);
  series.symbolInfo = () => ({ full_name: 'NASDAQ:A' });
  charts[0].name = 'NYSE:B';
  assert.equal(await ready(), false);
  series.symbolInfo = () => ({ full_name: 'NYSE:B' });
  series.isLoading = () => true;
  assert.equal(await ready(), false);
  delete series.isLoading;
  assert.equal(await ready(), false);
  series.isLoading = () => false;
  assert.equal(await ready(), true);
});

test('direct chart setters no longer report success after timeout', async t => {
  await desktop(t);
  const _deps = { waitForChartReady: async () => false };
  for (const result of [await setSymbol({ symbol: 'A', _deps }), await setTimeframe({ timeframe: 'D', _deps })]) {
    assert.equal(result.success, false);
    assert.equal(result.chart_ready, false);
    assert.equal(result.code, 'CHART_NOT_READY');
  }
});

test('quote accepts zero, distinguishes exchanges, and restores the exact symbol', async t => {
  const { state } = await desktop(t);
  const quote = await getQuote({ symbol: 'NYSE:A' });
  assert.equal(quote.success, true);
  assert.equal(quote.last, 0);
  assert.equal(quote.symbol, 'NYSE:A');
  assert.equal(quote.restore.status, 'restored');
  assert.deepEqual(state.changes, [[0, 'NYSE:A'], [0, 'NASDAQ:A']]);
  assert.equal((await getQuote({ symbol: 'A' })).restore.status, 'unchanged');
  assert.equal(state.changes.length, 2);
});

test('unknown original pane prevents a temporary write', async t => {
  const { api, state } = await desktop(t);
  api._chartWidgetCollection.getAll = () => [];
  await assert.rejects(getQuote({ symbol: 'B' }), /identify/);
  assert.deepEqual(state.changes, []);
});

test('failed action restores the chart even when the setter throws after applying', async t => {
  const { charts } = await desktop(t);
  charts[0].setSymbol = function (s) { this.name = s; if (s === 'NYSE:A') throw new Error('setter failed'); };
  const r = await getQuote({ symbol: 'NYSE:A' });
  assert.equal(r.success, false);
  assert.match(r.error, /setter failed/);
  assert.equal(r.restore.status, 'restored');
  assert.equal(charts[0].name, 'NASDAQ:A');
});

test('a good quote with failed restoration is a partial result, never success', async t => {
  const { charts } = await desktop(t);
  charts[0].setSymbol = function (s) { if (s === 'NASDAQ:A') throw new Error('restore failed'); this.name = s; };
  const r = await getQuote({ symbol: 'NYSE:A' });
  assert.equal(r.last, 0);
  assert.equal(r.success, false);
  assert.equal(r.code, 'CHART_RESTORE_FAILED');
  assert.equal(r.restore.after.symbol, 'NYSE:A');
});

test('batch verifies per-item data, restores timeframe and serializes a queued quote', async t => {
  const { charts, state } = await desktop(t);
  charts[0].bars.valueAt = i => charts[0].name === 'Y' ? null : [i, 2, 3, 0, 0, 1];
  const [r, q] = await Promise.all([
    batchRun({ symbols: ['X', 'Y'], timeframes: ['D'], action: 'get_ohlcv', delay_ms: 0 }),
    getQuote({ symbol: 'A' }),
  ]);
  assert.equal(r.success, false);
  assert.equal(r.successful, 1);
  assert.equal(r.failed, 1);
  assert.equal(r.restore.status, 'restored');
  assert.equal(q.symbol, 'NASDAQ:A');
  assert.deepEqual(state.changes, [[0, 'X'], [0, 'D'], [0, 'Y'], [0, 'NASDAQ:A'], [0, '60']]);
});

test('indicator search refuses an occupied dialog or hidden results and closes only its own dialog', async t => {
  const { context } = await desktop(t);
  t.mock.method(globalThis, 'setTimeout', fn => setImmediate(fn));
  let open = true;
  const button = { click() { open = !open; } };
  const input = { focus() {}, dispatchEvent() {} };
  context.HTMLInputElement = class { set value(v) {} };
  context.Event = class {};
  context.document = { hidden: true, querySelector(sel) {
    if (sel.includes('open-indicators-dialog')) return button;
    if (sel.endsWith(' input')) return open ? input : null;
    if (sel.includes('scroll')) return null;
    return open ? { querySelector: () => button } : null;
  } };
  await assert.rejects(searchStudies({query: 'MACD'}), /already in use/);
  assert.equal(open, true);
  open = false;
  await assert.rejects(searchStudies({query: 'MACD'}), /foreground/);
  assert.equal(open, false);
});

test('ordinary OHLCV waits for restoration while a batch has borrowed the chart', async t => {
  const { charts } = await desktop(t);
  const chart = charts[0];
  const setSymbol = chart.setSymbol.bind(chart);
  let notifyMoved;
  const moved = new Promise(resolve => { notifyMoved = resolve; });
  chart.setSymbol = value => {
    setSymbol(value);
    if (value === 'NYSE:B') notifyMoved();
  };
  chart.bars.valueAt = i => [i, 2, 3, 0, chart.name === 'NYSE:B' ? 20 : 10, 1];
  const batch = batchRun({ symbols: ['NYSE:B'], action: 'get_ohlcv', delay_ms: 0 });
  await moved;
  const [result, ordinary] = await Promise.all([batch, getOhlcv({ count: 1 })]);
  assert.equal(result.results[0].result.last_bar[4], 20);
  assert.equal(result.restore.status, 'restored');
  assert.equal(ordinary.bars[0].close, 10);
});

test('missing strategy panel is reported as MCP error, invalid action makes no changes', async t => {
  const { state } = await desktop(t);
  let call;
  registerBatchTools({ tool: (name, description, schema, fn) => { call = fn; } });
  const r = await call({ symbols: ['A'], action: 'get_strategy_results', delay_ms: 0 });
  assert.equal(r.isError, true);
  assert.equal(JSON.parse(r.content[0].text).successful, 0);
  assert.equal((await call({ symbols: ['B'], action: 'unknown' })).isError, true);
  assert.deepEqual(state.changes, []);
});

test('external change during data read is not overwritten by cleanup or the next iteration', async t => {
  const { charts, state } = await desktop(t);
  charts[0].bars.valueAt = () => { charts[0].name = 'USER'; return [1, 2, 3, 0, 0, 1]; };
  const r = await batchRun({ symbols: ['X', 'Y'], action: 'get_ohlcv', delay_ms: 0 });
  assert.equal(r.successful, 0);
  assert.equal(r.restore.status, 'failed');
  assert.equal(r.restore.after.symbol, 'USER');
  assert.deepEqual(state.changes, [[0, 'X']]);
});

test('pane symbol persists but focus is restored, including on setter error', async t => {
  const { charts, state } = await desktop(t);
  const r = await pane.setSymbol({ index: 1, symbol: 'X' });
  assert.equal(r.success, true);
  assert.equal(r.restore.status, 'restored');
  assert.equal(state.active, 0);
  assert.equal(charts[1].name, 'X');
  charts[1].setSymbol = () => { throw new Error('blocked'); };
  assert.equal((await pane.setSymbol({ index: 1, symbol: 'Y' })).success, false);
  assert.equal(state.active, 0);
});

test('failed focus never changes a different pane or overrides user focus', async t => {
  const { charts, state } = await desktop(t);
  charts[1]._chartWidget._mainDiv.click = () => { state.active = 2; };
  const r = await pane.setSymbol({ index: 1, symbol: 'X' });
  assert.equal(r.success, false);
  assert.equal(r.restore.status, 'failed');
  assert.equal(state.active, 2);
  assert.deepEqual(state.changes, []);
});

test('does not refocus over an external symbol edit on the target pane', async t => {
  const { charts, state } = await desktop(t);
  charts[1].setSymbol = function () { this.name = 'USER'; throw new Error('interrupted'); };
  const result = await pane.setSymbol({ index: 1, symbol: 'X' });
  assert.equal(result.restore.status, 'failed');
  assert.equal(state.active, 1);
});

test('cleanup refuses an ambiguous exchange after an interrupted bare-symbol switch', async t => {
  const { charts } = await desktop(t);
  charts[0].setSymbol = function () { this.name = 'NYSE:B'; throw new Error('interrupted'); };
  const r = await getQuote({ symbol: 'B' });
  assert.equal(r.restore.status, 'failed');
  assert.equal(charts[0].name, 'NYSE:B');
});

test('direct chart setters verify the same series on the same pane', async t => {
  const { charts, state } = await desktop(t);
  assert.equal((await setSymbol({ symbol: 'NYSE:A' })).chart_ready, true);
  assert.equal((await setTimeframe({ timeframe: 'D' })).success, true);
  assert.equal(charts[0].tf, '1D');
  charts[0].setSymbol = () => { state.active = 1; };
  await assert.rejects(setSymbol({ symbol: 'NYSE:B' }), /pane changed/);
});

test('batch screenshot refuses a different pane before capture', async t => {
  const { charts, state, client } = await desktop(t);
  let captured = false;
  client.Page.captureScreenshot = () => { captured = true; };
  charts[0]._chartWidget._mainDiv.querySelector = () => {
    state.active = 1;
    return { getBoundingClientRect: () => ({ width: 300, height: 200 }) };
  };
  const result = await batchRun({ symbols: ['A'], action: 'screenshot', delay_ms: 0 });
  assert.equal(result.success, false);
  assert.equal(result.failed, 1);
  assert.match(result.results[0].error, /pane changed/);
  assert.equal(captured, false);
});

test('a lost borrowed socket never reattaches to another tab during restoration', async t => {
  const { charts, client } = await desktop(t);
  charts[0].bars.valueAt = () => {
    client.Runtime.evaluate = async () => { throw new Error('disconnected'); };
    return [1, 1, 1, 1, 42, 1];
  };
  const r = await getQuote({ symbol: 'B' });
  assert.equal(r.success, false);
  assert.equal(r.restore.status, 'failed');
  assert.equal(r.restore.after, null);
  assert.equal(r.last, 42);
  assert.equal(globalThis.fetch.mock.callCount(), 1);
});

test('interrupted pane switch cannot claim an ambiguous exchange', async t => {
  const { charts, state } = await desktop(t);
  charts[1].setSymbol = function () { this.name = 'OTHER:B'; throw new Error('interrupted'); };
  const r = await pane.setSymbol({ index: 1, symbol: 'B' });
  assert.equal(r.restore.status, 'failed');
  assert.equal(state.active, 1);
});

test('refuses to click a replacement for the original pane during cleanup', async t => {
  const { charts, state } = await desktop(t);
  charts[1].setSymbol = function (s) { this.name = s; charts[0]._chartWidget.id = () => 'replacement'; };
  const r = await pane.setSymbol({ index: 1, symbol: 'X' });
  assert.equal(r.restore.status, 'failed');
  assert.equal(state.active, 1);
});

test('a missing screenshot region cannot silently expand to the entire window', async t => {
  const { client, charts } = await desktop(t);
  charts[0]._chartWidget._mainDiv.querySelector = () => null;
  let captured = false;
  client.Page.captureScreenshot = () => { captured = true; };
  for (const region of ['strategy_tester', 'chart']) {
    await assert.rejects(captureScreenshot({ region }), /region is unavailable/);
  }
  assert.equal(captured, false);
});

test('layout reports success only for the requested grid', async t => {
  const { api } = await desktop(t);
  const collection = api._chartWidgetCollection;
  collection._layoutType = '3h';
  collection.setLayout = () => {};
  await assert.rejects(pane.setLayout({ layout: '2v' }), /could not be verified/);
});
