import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, runInContext } from 'node:vm';
import { connect, disconnect } from '../src/connection.js';
import { getDepth, getQuote, ohlcvBarsJS, getStrategyResults, getTrades, getIndicator, getPineLines, getStudyValues } from '../src/core/data.js';
import { batchRun } from '../src/core/batch.js';

afterEach(disconnect);
async function desktop(t) {
  const location = { href: 'https://www.tradingview.com/chart/test/' };
  const bars = { firstIndex: () => 0, lastIndex: () => 1, size: () => 2,
    valueAt: i => i ? [2, 3, 4, 2, 3] : [1, 2, 3, 1, 2, 0] };
  let sources = [];
  const series = { bars: () => bars, isLoading: () => false, isCompleted: () => true,
    symbolInfo: () => ({ full_name: chart.name }), interval: () => chart.tf };
  const model = { mainSeries: () => series, model: () => ({ dataSources: () => sources }) };
  const widget = { id: () => 'pane-0', model: () => model };
  const chart = { name: 'NASDAQ:A', tf: '60', _chartWidget: widget,
    symbol() { return this.name; }, resolution() { return this.tf; },
    setSymbol(v) { this.name = v; }, setResolution(v) { this.tf = v; },
    exportData() { throw Error('Desktop 4.0 exportData rejected'); },
    getStudyById() { return { isVisible: () => true, getInputValues: () => { throw Error('input read failed'); } }; } };
  const api = { _activeChartWidgetWV: { value: () => chart }, _chartWidgetCollection: { getAll: () => [widget] } };
  const context = createContext({ location, window: { TradingViewApi: api }, document: { querySelector: () => null } });
  const noop = async () => {};
  const client = { Page: { enable: noop }, DOM: { enable: noop }, close: noop,
    Runtime: { enable: noop, evaluate: async ({ expression }) => ({ result: { value: await runInContext(expression, context) } }) } };
  t.mock.method(globalThis, 'fetch', async () => Response.json([{ type: 'page', id: 'chart', url: location.href }]));
  await connect('chart', { open: async () => client, delay: noop });
  return { chart, setSources: v => { sources = v; }, context };
}
test('direct bars preserve zero and missing volume', async t => {
  const d = await desktop(t);
  const r = runInContext(ohlcvBarsJS(2), d.context);
  assert.equal(r.bars[0].volume, 0);
  assert.equal(r.bars[1].volume, null);
});
test('batch uses direct bars despite rejected export and restores chart', async t => {
  await desktop(t);
  const r = await batchRun({ symbols: ['NYSE:B'], action: 'get_ohlcv', delay_ms: 0 });
  assert.equal(r.success, true, JSON.stringify(r));
  assert.equal(r.results[0].result.bar_count, 2);
  assert.deepEqual(r.results[0].result.last_bar, [2, 3, 4, 2, 3, null]);
  assert.equal(r.restore.status, 'restored');
});
test('strategy requires real recognizable metrics, without visibility side effects', async t => {
  const d = await desktop(t);
  let calls = 0;
  const empty = { metaInfo: () => ({ isTVScriptStrategy: true, description: 'Empty' }),
    reportData: () => ({ performance: { all: {} } }), properties: () => { calls++; throw Error('visibility mutation'); } };
  d.setSources([empty]);
  let r = await getStrategyResults();
  assert.equal(r.success, false); assert.match(r.error, /recognizable/); assert.equal(calls, 0);
  d.setSources([empty, { metaInfo: () => ({ isTVScriptStrategy: true, description: 'S' }),
    reportData: () => ({ performance: { all: { netProfit: 0, numberOfWiningTrades: 2, numberOfLosingTrades: 1 } } }) }]);
  r = await getStrategyResults();
  assert.equal(r.success, true); assert.equal(r.metrics.net_profit, 0); assert.equal(r.metrics.total_trades, 3);
  assert.equal(r.strategy, 'S'); assert.equal(r.series_verified, false);
  const batch = await batchRun({ symbols: ['NYSE:B', 'NASDAQ:A'], action: 'get_strategy_results', delay_ms: 0 });
  assert.equal(batch.success, false); assert.equal(batch.failed, 2);
  assert.ok(batch.results.every(result => /Cannot verify/.test(result.error) && !result.result));
  assert.equal(d.chart.name, 'NASDAQ:A'); assert.equal(batch.restore.status, 'unchanged');
});

function reportSource(symbol, interval, profit) {
  return { reportData: () => ({ symbol, interval, performance: { all: { netProfit: profit } } }) };
}

test('batch matches its own report metadata for each requested series and skips a stale report', async t => {
  const d = await desktop(t);
  d.setSources([reportSource('OTHER:B', '60', 123), {
    reportData: () => ({ symbol: d.chart.name, interval: d.chart.tf,
      performance: { all: { netProfit: d.chart.tf === 'D' ? 7 : 2 } } }),
  }]);
  const r = await batchRun({ symbols: ['NYSE:B'], timeframes: ['60', 'D'], action: 'get_strategy_results', delay_ms: 0 });
  assert.equal(r.success, true, JSON.stringify(r));
  assert.deepEqual(r.results.map(result => result.result.metrics.net_profit), [2, 7]);
  assert.equal(r.restore.status, 'restored');
  assert.equal(d.chart.name, 'NASDAQ:A'); assert.equal(d.chart.tf, '60');
});

test('batch rejects retained reports even on the starting symbol or same ticker at a different exchange', async t => {
  const d = await desktop(t);
  d.setSources([reportSource('OTHER:A', '60', 9), reportSource('NASDAQ:A', 'D', 10)]);
  const request = { symbols: ['NASDAQ:A', 'OTHER:A'], action: 'get_strategy_results', delay_ms: 0 };
  const stale = await batchRun(request);
  assert.equal(stale.success, false);
  assert.equal(stale.failed, 2);
  assert.equal(stale.restore.status, 'unchanged');
  assert.ok(stale.results.every(result => /Cannot verify/.test(result.error) && !result.result));

  d.setSources([reportSource('NASDAQ:A', '60', 7)]);
  const afterMove = await batchRun(request);
  assert.equal(afterMove.successful, 1);
  assert.equal(afterMove.results[0].result.metrics.net_profit, 7);
  assert.match(afterMove.results[1].error, /Cannot verify/);
  assert.equal(afterMove.results[1].result, undefined);
  assert.equal(afterMove.restore.status, 'restored');
});

test('batch rejects ambiguous reports and getters that only echo the visible series', async t => {
  const d = await desktop(t);
  const request = { symbols: ['NASDAQ:A'], action: 'get_strategy_results', delay_ms: 0 };
  d.setSources([reportSource('NASDAQ:A', '60', 2), reportSource('NASDAQ:A', '60', 3)]);
  let r = await batchRun(request);
  assert.equal(r.success, false);
  assert.match(r.results[0].error, /Multiple strategy reports/);

  d.setSources([{ reportData: () => ({ get symbol() { return d.chart.name; }, get interval() { return d.chart.tf; },
    performance: { all: { netProfit: 4 } } }) }]);
  r = await batchRun(request);
  assert.equal(r.success, false);
  assert.match(r.results[0].error, /Cannot verify/);
});
test('indicator and graphics read errors are not empty success, true empty remains success', async t => {
  const d = await desktop(t);
  await assert.rejects(getIndicator({ entity_id: 's' }), /input read failed/);
  assert.equal((await getPineLines()).study_count, 0);
  assert.equal((await getStudyValues()).study_count, 0);
  d.setSources([{ metaInfo: () => ({ description: 'Broken' }), _graphics: { _primitivesCollection: { dwglines: { get() { throw Error('graphics read failed'); } } } }, dataWindowView() { throw Error('window read failed'); } }]);
  await assert.rejects(getPineLines(), /graphics read failed/);
  await assert.rejects(getStudyValues(), /window read failed/);
});

test('empty computed orders succeed and missing order side is not guessed', async t => {
  const d = await desktop(t);
  let orders = [];
  d.setSources([{ metaInfo: () => ({ isTVScriptStrategy: true }),
    reportData: () => ({ performance: { all: { netProfit: 1 } } }), ordersData: () => orders }]);
  let r = await getTrades();
  assert.equal(r.success, true); assert.equal(r.trade_count, 0);
  orders = [{ id: 1, p: 5 }];
  r = await getTrades();
  assert.equal(r.trades[0].side, undefined);
  orders = null;
  r = await getTrades();
  assert.equal(r.success, false); assert.match(r.error, /not computed/);
});

test('quote ignores prices outside the active pane', async t => {
  const { chart, context } = await desktop(t);
  context.document.querySelector = () => ({ textContent: '999' });
  chart._chartWidget._mainDiv = { querySelector: s => s.includes('bid') ? { textContent: '5' } : null };
  const quote = await getQuote();
  assert.equal(quote.bid, 5);
  assert.equal(quote.ask, undefined);
  assert.equal(quote.header_price, undefined);
});

test('quotes reject stale bars when the active series is still loading', async t => {
  const d = await desktop(t);
  assert.equal((await getQuote()).source, 'chart_bar');
  d.chart._chartWidget.model().mainSeries().isLoading = () => true;
  await assert.rejects(getQuote(), /not ready/);
});

test('depth requires a visible book and unambiguous sides', async t => {
  const d = await desktop(t);
  const row = { className: 'row buy sell', getAttribute: () => null, querySelector: () => ({ textContent: '12' }) };
  const book = { offsetWidth: 100, offsetHeight: 0, querySelector: () => row, querySelectorAll: () => [row] };
  d.context.document.querySelectorAll = () => [book];
  await assert.rejects(getDepth(), /panel not found/);
  book.offsetHeight = 100;
  await assert.rejects(getDepth(), /No identifiable/);
  row.className = 'row bid-price';
  assert.equal((await getDepth()).bid_levels, 1);
});
