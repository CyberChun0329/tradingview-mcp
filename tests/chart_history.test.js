/**
 * Unit tests for setVisibleRange history paging.
 * Pure unit (mocked CDP eval) — no TradingView Desktop required.
 *
 * Run: node --test tests/chart_history.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setVisibleRange } from '../src/core/chart.js';

// Stateful mock: a probe reports the earliest loaded bar (`current`); each
// requestMoreData(1000) page pushes that earliest bar back by `step`.
function mockDeps({ firstTime = 500, more = true, step = 2000 } = {}) {
  const calls = [];
  let current = firstTime;
  const evaluate = async (expr) => {
    calls.push(expr);
    if (expr.endsWith('.resolution()')) return 'D';
    if (expr.includes('requestMoreDataAvailable')) return { firstTime: current, more };   // probe
    if (expr.includes('requestMoreData(1000)')) { current -= step; return undefined; }     // page
    if (expr.includes('getVisibleRange')) return { from: 1000, to: 9000 };
    if (expr.includes('zoomToBarsRange')) return { from: 1000, to: 2000 };                      // actual
    return undefined;                                                                       // zoom
  };
  evaluate.calls = calls;
  const pageCount = () => calls.filter((c) => c.includes('requestMoreData(1000)')).length;
  return { _deps: { evaluate, evaluateAsync: evaluate, waitForChartReady: async () => true, getChartApi: async () => 'window.__api' }, evaluate, pageCount };
}

describe('setVisibleRange() — history paging', () => {
  it('does NOT page when the earliest loaded bar already covers `from`', async () => {
    const { _deps, pageCount } = mockDeps({ firstTime: 500 }); // 500 <= from(1000)
    await setVisibleRange({ from: 1000, to: 2000, _deps });
    assert.equal(pageCount(), 0);
  });

  it('pages back via requestMoreData until the earliest bar reaches `from`', async () => {
    const { _deps, pageCount } = mockDeps({ firstTime: 5000, step: 2000 }); // 5000→3000→1000
    await setVisibleRange({ from: 1000, to: 9000, _deps });
    assert.equal(pageCount(), 2);
  });

  it('stops paging when the feed reports no more data', async () => {
    const { _deps, pageCount } = mockDeps({ firstTime: 5000, more: false });
    await setVisibleRange({ from: 1000, to: 9000, _deps });
    assert.equal(pageCount(), 0);
  });

  it('always zooms and returns requested + actual range', async () => {
    const { _deps, evaluate } = mockDeps({ firstTime: 500 });
    const res = await setVisibleRange({ from: 1000, to: 2000, _deps });
    assert.ok(evaluate.calls.some((c) => c.includes('zoomToBarsRange')));
    assert.deepEqual(res.requested, { from: 1000, to: 2000 });
    assert.deepEqual(res.actual, { from: 1000, to: 9000 });
  });
});

import vm from 'node:vm';
import { scrollToDate } from '../src/core/chart.js';

it('selects the first eligible bar once, including the first loaded bar', async () => {
  let zoom;
  const bars = { firstIndex: () => 0, lastIndex: () => 2, valueAt: i => [[100], [200], [300]][i] };
  const chart = { resolution: () => '1', _chartWidget: { model: () => ({ mainSeries: () => ({ bars: () => bars, requestMoreDataAvailable: () => false }), timeScale: () => ({ zoomToBarsRange: (a,b) => { zoom = [a,b]; } }) }) }, getVisibleRange: () => ({ from: 100, to: 300 }) };
  const evaluate = async expr => vm.runInNewContext(expr, { window: { TradingViewApi: { _activeChartWidgetWV: { value: () => chart } } } });
  const r = await setVisibleRange({ from: 100, to: 250, _deps: { evaluate } });
  assert.deepEqual(zoom, [0, 1]);
  assert.equal(r.success, true);
  assert.equal((await setVisibleRange({ from: 400, to: 500, _deps: { evaluate } })).success, false);
  assert.equal((await setVisibleRange({ from: 50, to: 250, _deps: { evaluate } })).success, false);
  await assert.rejects(setVisibleRange({ from: 200, to: 100, _deps: { evaluate } }), /earlier/);
});

it('does not claim scroll success without visible target', async () => {
  const evaluate = async expr => expr.includes('resolution()') ? 'D' : expr.includes('requestMoreDataAvailable') ? { firstTime: 1, more: false } : expr.includes('zoomToBarsRange') ? { from: 1, to: 2 } : { from: 1, to: 2 };
  const r = await scrollToDate({ date: '1700000000', _deps: { evaluate } });
  assert.equal(r.success, false);
});

it('keeps the newest bar in range without claiming future dates are loaded', async () => {
  const end = 1700000000;
  const evaluate = async expr => {
    if (expr.endsWith('.resolution()')) return 'D';
    if (expr.includes('bars.lastIndex()') && !expr.includes('zoomToBarsRange')) return end;
    if (expr.includes('requestMoreDataAvailable')) return { firstTime: 1, more: false };
    return { from: end - 25 * 86400, to: end };
  };
  const latest = await scrollToDate({ date: String(end), _deps: { evaluate } });
  assert.equal(latest.success, true);
  assert.equal(latest.window.to, end);
  assert.equal((await scrollToDate({ date: String(end + 1), _deps: { evaluate } })).success, true);
  assert.equal((await scrollToDate({ date: String(end + 86400), _deps: { evaluate } })).success, false);
});


it('uses the calendar boundary for the last monthly bar', async () => {
  const t = Date.UTC(2024, 1, 1) / 1000;
  const bars = { firstIndex: () => 0, lastIndex: () => 0, valueAt: () => [t] };
  const chart = { resolution: () => 'M', _chartWidget: { model: () => ({ mainSeries: () => ({ bars: () => bars }), timeScale: () => ({ zoomToBarsRange() {} }) }) }, getVisibleRange: () => ({ from: t, to: t }) };
  const evaluate = async expr => vm.runInNewContext(expr, { window: { TradingViewApi: { _activeChartWidgetWV: { value: () => chart } } } });
  const range = to => setVisibleRange({ from: t, to, _deps: { evaluate } });
  assert.equal((await range(t + 29 * 86400 - 1)).success, true);
  assert.equal((await range(t + 29 * 86400)).success, false);
});

it('accepts a time inside the latest four-hour bar and rejects its end and future', async () => {
  const now = Math.floor(Date.now() / 1000);
  const start = now - 3600;
  const rows = Array.from({ length: 31 }, (_, i) => [start - (30 - i) * 14400]);
  let zoom;
  const bars = { firstIndex: () => 0, lastIndex: () => rows.length - 1, valueAt: i => rows[i] };
  const chart = { resolution: () => '240', _chartWidget: { model: () => ({ mainSeries: () => ({ bars: () => bars, requestMoreDataAvailable: () => false }), timeScale: () => ({ zoomToBarsRange: (a,b) => { zoom = [a,b]; } }) }) }, getVisibleRange: () => ({ from: rows[0][0], to: start }) };
  const evaluate = async expr => vm.runInNewContext(expr, { window: { TradingViewApi: { _activeChartWidgetWV: { value: () => chart } } } });
  assert.equal((await setVisibleRange({ from: start - 14400, to: now - 1, _deps: { evaluate } })).success, true);
  assert.deepEqual(zoom, [29, 30]);
  assert.equal((await setVisibleRange({ from: start - 14400, to: now + 600, _deps: { evaluate } })).success, false);
  assert.equal((await scrollToDate({ date: String(now - 1), _deps: { evaluate } })).success, true);
});
