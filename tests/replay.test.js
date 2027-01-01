/**
 * Tests for all replay functions in src/core/replay.js.
 * Covers: start, step, autoplay, stop, trade, status + DI mocks.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { connect, disconnect } from '../src/connection.js';
import { start, step, autoplay, stop, trade, status, VALID_AUTOPLAY_DELAYS } from '../src/core/replay.js';

// ── Mock helpers ─────────────────────────────────────────────────────────

/**
 * Create a mock evaluate function that returns scripted values.
 * Calls are tracked in .calls array.
 * @param {object} responses — map of substring→return value. First matching key wins.
 * @param {Array} [sequence] — if provided, override responses with sequential returns
 */
function mockEvaluate(responses = {}, sequence) {
  let callIdx = 0;
  const calls = [];
  const fn = async (expr) => {
    calls.push(expr);
    if (sequence && callIdx < sequence.length) return sequence[callIdx++];
    for (const [key, val] of Object.entries(responses)) {
      if (expr.includes(key)) return typeof val === 'function' ? val(callIdx++) : val;
    }
    return undefined;
  };
  fn.calls = calls;
  return fn;
}

function mockGetReplayApi() {
  return async () => 'window.__rp';
}

function mockDeps(responses = {}, sequence) {
  const evaluate = mockEvaluate(responses, sequence);
  return { _deps: { evaluate, getReplayApi: mockGetReplayApi() }, evaluate };
}

describe('Replay controller loading', () => {
  it('awaits the lazy controller and date selection over CDP, then reuses the controller', async t => {
    let loads = 0, running = false, current = null;
    const model = { panes: () => [], mainSeries: () => ({
      isInReplay: () => ({ value: () => running }), isLoading: () => false, isCompleted: () => true,
    }) };
    const tv = {
      _activeChartWidgetWV: { value: () => ({ _chartWidget: { model: () => ({ model: () => model }) },
        symbol: () => 'BTCUSD', resolution: () => '240' }) },
      _replayApi: null,
      async replayApi() {
        loads++;
        await Promise.resolve();
        this._replayApi = {
          isReplayAvailable: () => ({ value: () => true }),
          isReplayStarted: () => running,
          currentDate: () => current,
          showReplayToolbar() {},
          async selectDate(ms) { await Promise.resolve(); current = ms / 1000; running = true; },
          doStep() { current += 14400; },
          stopReplay() { running = false; },
        };
        return this._replayApi;
      },
    };
    const location = { href: 'https://www.tradingview.com/chart/example/' };
    const enable = async () => {};
    const evaluate = async ({ expression, awaitPromise }) => {
      const value = runInNewContext(expression, { location, window: { TradingViewApi: tv } });
      if (value?.then) assert.equal(awaitPromise, true, 'CDP must await page promises');
      return { result: { value: await value } };
    };
    const socket = { Page: { enable }, DOM: { enable }, close: enable, Runtime: { enable, evaluate } };
    t.mock.method(globalThis, 'fetch', async () => Response.json([{ type: 'page', id: 'test', url: location.href }]));
    t.after(disconnect);
    await connect('test', { open: async () => socket, delay: enable });
    const first = await start({ date: '2026-03-15' });
    assert.equal(first.current_date, 1773532800);
    assert.equal((await step()).current_date, first.current_date + 14400);
    assert.equal((await stop()).action, 'replay_stopped');
    assert.equal(loads, 1);
  });

  it('fails cleanly for missing, incomplete or rejected controllers', async () => {
    for (const tv of [{}, { replayApi: async () => ({}) }, { replayApi: async () => { throw Error('load failed'); } }]) {
      const _deps = { evaluate: expr => runInNewContext(expr, { window: { TradingViewApi: tv } }) };
      await assert.rejects(() => start({ _deps }), /Replay API not available|load failed/);
    }
  });
});

// ── start() ──────────────────────────────────────────────────────────────

describe('start() — date selection and polling', () => {
  it('awaits selectDate with timestamp in ms for date param', async () => {
    const { _deps, evaluate } = mockDeps({
      'isReplayAvailable': true,
      'showReplayToolbar': undefined,
      'selectDate': 'ok',
      'isReplayStarted': true,
      'currentDate': 1773532799,
    });
    const result = await start({ date: '2026-03-15', _deps });
    assert.equal(result.success, true);
    assert.equal(result.replay_started, true);
    assert.equal(result.current_date, 1773532799);
    assert.equal(result.date, '2026-03-15');
    assert.ok(evaluate.calls.includes('window.__rp.selectDate(1773532800000)'));
  });

  it('calls selectFirstAvailableDate when no date given', async () => {
    const { _deps, evaluate } = mockDeps({
      'isReplayAvailable': true,
      'showReplayToolbar': undefined,
      'selectFirstAvailableDate': undefined,
      'isReplayStarted': call => call > 0,
      'currentDate': 946684800,
    });
    const result = await start({ _deps });
    assert.equal(result.date, '(first available)');
    const firstAvail = evaluate.calls.find(c => c.includes('selectFirstAvailableDate'));
    assert.ok(firstAvail, 'selectFirstAvailableDate was called');
  });

  it('throws on invalid date string', async () => {
    const { _deps, evaluate } = mockDeps({ 'isReplayAvailable': true });
    await assert.rejects(
      () => start({ date: 'not-a-date', _deps }),
      (err) => {
        assert.ok(err.message.includes('Invalid date'));
        assert.ok(err.message.includes('not-a-date'));
        return true;
      },
    );
    assert.equal(evaluate.calls.length, 0);
  });

  it('throws when replay not available', async () => {
    const { _deps } = mockDeps({ 'isReplayAvailable': false });
    await assert.rejects(
      () => start({ date: '2026-01-01', _deps }),
      (err) => err.message.includes('not available'),
    );
  });

  it('polls until isReplayStarted AND currentDate are set', async () => {
    let pollCount = 0;
    const evaluate = async (expr) => {
      if (expr.includes('isReplayAvailable')) return true;
      if (expr.includes('showReplayToolbar') || expr.includes('selectDate')) return 'ok';
      if (expr.includes('isReplayStarted')) {
        pollCount++;
        return pollCount >= 3; // becomes true on 3rd poll
      }
      if (expr.includes('currentDate')) {
        return pollCount >= 4 ? 1767225600 : null; // non-null on 4th poll
      }
      return undefined;
    };
    evaluate.calls = [];
    const result = await start({ date: '2026-01-01', _deps: { evaluate, getReplayApi: mockGetReplayApi() } });
    assert.equal(result.success, true);
    assert.equal(result.current_date, 1767225600);
    assert.ok(pollCount >= 4, 'polled multiple times');
  });

  it('rejects a stale clock without stopping an existing Replay', async t => {
    t.mock.method(globalThis, 'setTimeout', fn => setImmediate(fn));
    const { _deps, evaluate } = mockDeps({ isReplayAvailable: true, isReplayStarted: true, currentDate: 1700000000 });
    await assert.rejects(start({ date: '2026-01-01', _deps }), /selected date/);
    assert.ok(!evaluate.calls.some(e => e.includes('stopReplay')));
  });

  it('waits for the requested date on reselection, in seconds or milliseconds', async t => {
    t.mock.method(globalThis, 'setTimeout', fn => setImmediate(fn));
    for (const scale of [1, 1000]) {
      let reads = 0;
      const { _deps } = mockDeps({ isReplayAvailable: true, isReplayStarted: true,
        currentDate: () => (++reads < 3 ? 1700000000 : 1767225600) * scale });
      const r = await start({ date: '2026-01-01', _deps });
      assert.equal(r.current_date, 1767225600 * scale);
    }
  });

  it('does not accept a different time on the same day for an explicit instant', async t => {
    t.mock.method(globalThis, 'setTimeout', fn => setImmediate(fn));
    let clock = 1767225600;
    const { _deps } = mockDeps({ isReplayAvailable: true, isReplayStarted: true, currentDate: () => clock += 60 });
    await assert.rejects(start({ date: '2026-01-01T00:00:00Z', _deps }), /selected date/);
  });

  it('does not report success or stop an existing session if the date stays null', async t => {
    t.mock.method(globalThis, 'setTimeout', fn => setImmediate(fn));
    const { _deps, evaluate } = mockDeps({ isReplayAvailable: true, isReplayStarted: true, currentDate: null });
    await assert.rejects(() => start({ _deps }), /failed to start/);
    assert.ok(!evaluate.calls.some(expr => expr.includes('stopReplay')));
  });

  it('throws and stops replay when polling times out (never started)', async () => {
    let stopCalled = false;
    const evaluate = async (expr) => {
      if (expr.includes('isReplayAvailable')) return true;
      if (expr.includes('showReplayToolbar') || expr.includes('selectDate')) return 'ok';
      if (expr.includes('isReplayStarted')) return false; // never starts
      if (expr.includes('currentDate')) return null;
      if (expr.includes('stopReplay')) { stopCalled = true; return undefined; }
      return undefined;
    };
    evaluate.calls = [];
    await assert.rejects(
      () => start({ date: '2026-01-01', _deps: { evaluate, getReplayApi: mockGetReplayApi() } }),
      (err) => {
        assert.ok(err.message.includes('Replay failed to start'));
        return true;
      },
    );
    assert.ok(stopCalled, 'stopReplay called for cleanup');
  });
});

// ── step() ───────────────────────────────────────────────────────────────

describe('step() — doStep and polling', () => {
  it('calls doStep and polls until currentDate changes', async () => {
    let stepDone = false;
    let dateReadCount = 0;
    const evaluate = async (expr) => {
      if (expr.includes('isReplayStarted')) return true;
      if (expr.includes('currentDate')) {
        dateReadCount++;
        // First read (before) returns 1000, then after doStep: 1000 twice, then 2000
        if (!stepDone) return 1000;
        return dateReadCount >= 4 ? 2000 : 1000;
      }
      if (expr.includes('doStep')) { stepDone = true; return undefined; }
      return undefined;
    };
    evaluate.calls = [];
    const result = await step({ _deps: { evaluate, getReplayApi: mockGetReplayApi() } });
    assert.equal(result.success, true);
    assert.equal(result.current_date, 2000);
    assert.equal(result.action, 'step');
  });

  it('does not step if the date is missing', async () => {
    const { _deps, evaluate } = mockDeps({ isReplayStarted: true, currentDate: null });
    await assert.rejects(() => step({ _deps }), /not ready/);
    assert.ok(!evaluate.calls.some(expr => expr.includes('doStep')));
  });

  it('rejects a stale date when the poll times out', async () => {
    const evaluate = async (expr) => {
      if (expr.includes('isReplayStarted')) return true;
      if (expr.includes('currentDate')) return 5000; // never changes
      if (expr.includes('doStep')) return undefined;
      return undefined;
    };
    evaluate.calls = [];
    await assert.rejects(() => step({ _deps: { evaluate, getReplayApi: mockGetReplayApi() } }), /did not advance/);
  });

  it('throws when replay not started', async () => {
    const { _deps } = mockDeps({ 'isReplayStarted': false });
    await assert.rejects(
      () => step({ _deps }),
      (err) => err.message.includes('not started'),
    );
  });
});

// ── autoplay() ───────────────────────────────────────────────────────────

describe('autoplay() — delay validation', () => {
  for (const delay of VALID_AUTOPLAY_DELAYS) {
    it(`accepts valid delay ${delay}ms`, async () => {
      const { _deps } = mockDeps({
        'isReplayStarted': true,
        'changeAutoplayDelay': undefined,
        'toggleAutoplay': undefined,
        'isAutoplayStarted': true,
        'autoplayDelay': delay,
      });
      const result = await autoplay({ speed: delay, _deps });
      assert.equal(result.success, true);
      assert.equal(result.delay_ms, delay);
    });
  }

  const INVALID_DELAYS = [50, 60000, 99, 101, 500, 750, 1500, 9999, 20000];
  for (const delay of INVALID_DELAYS) {
    it(`rejects invalid delay ${delay}ms before any CDP call`, async () => {
      const { _deps, evaluate } = mockDeps({});
      await assert.rejects(
        () => autoplay({ speed: delay, _deps }),
        (err) => {
          assert.ok(err.message.includes('Invalid autoplay delay'));
          assert.ok(err.message.includes(String(delay)));
          return true;
        },
      );
      // No CDP calls should have been made
      assert.equal(evaluate.calls.length, 0, 'no CDP calls for invalid speed');
    });
  }

  it('toggles without changing speed when speed is 0', async () => {
    const { _deps, evaluate } = mockDeps({
      'isReplayStarted': true,
      'toggleAutoplay': undefined,
      'isAutoplayStarted': true,
      'autoplayDelay': 100,
    });
    const result = await autoplay({ speed: 0, _deps });
    assert.equal(result.success, true);
    const changeCall = evaluate.calls.find(c => c.includes('changeAutoplayDelay'));
    assert.equal(changeCall, undefined, 'changeAutoplayDelay not called for speed=0');
  });

  it('toggles without changing speed when speed omitted', async () => {
    const { _deps, evaluate } = mockDeps({
      'isReplayStarted': true,
      'toggleAutoplay': undefined,
      'isAutoplayStarted': false,
      'autoplayDelay': 300,
    });
    const result = await autoplay({ _deps });
    assert.equal(result.autoplay_active, false);
    const changeCall = evaluate.calls.find(c => c.includes('changeAutoplayDelay'));
    assert.equal(changeCall, undefined, 'changeAutoplayDelay not called when speed omitted');
  });

  it('throws when replay not started', async () => {
    const { _deps } = mockDeps({ 'isReplayStarted': false });
    await assert.rejects(
      () => autoplay({ speed: 1000, _deps }),
      (err) => err.message.includes('not started'),
    );
  });
});

describe('Replay exit on Desktop 4', () => {
  function desktop() {
    const state = { symbol: 'BTCUSD', running: false, time: null, loading: false, updates: 0 };
    const range = value => ({ value, clone: () => range(value), equals: r => r.value === value });
    const manual = {
      auto: false, range: range(42), mode() { return { autoScale: this.auto }; },
      isAutoScale() { return this.auto; }, priceRange() { return this.range; },
      setMode(mode) { this.auto = mode.autoScale; }, setPriceRange(r) { this.range = r; },
    };
    const pane = { leftPriceScales: () => [manual], rightPriceScales: () => [{ isAutoScale: () => true }] };
    const model = {
      panes: () => [pane], lightUpdate() { state.updates++; },
      mainSeries: () => ({ isInReplay: () => ({ value: () => state.running }),
        isLoading: () => state.loading, isCompleted: () => true }),
    };
    const chart = { _chartWidget: { model: () => ({ model: () => model }) },
      symbol: () => state.symbol, resolution: () => '240' };
    const toolbar = { _isMounted: false };
    const replay = {
      _replayUIController: { _toolbar: toolbar },
      isReplayAvailable: () => true, isReplayStarted: () => state.running, currentDate: () => state.time,
      showReplayToolbar() { assert.fail('explicit toolbar opens the date picker'); },
      selectDate(ms) {
        state.time = ms / 1000;
        toolbar._isMounted = state.running = manual.auto = true;
        manual.range = range(99);
        if (state.reject) throw Error('selection failed');
      },
      selectFirstAvailableDate() { this.selectDate(1700000000000); },
      stopReplay() { state.running = false; toolbar._isMounted = !!state.stuck; },
    };
    const window = { TradingViewApi: { _activeChartWidgetWV: { value: () => chart }, _replayApi: replay } };
    return { state, manual, toolbar, _deps: { evaluate: expr => runInNewContext(expr, { window }) } };
  }

  it('keeps the first manual range through reselection and waits for toolbar and live bars', async t => {
    const { state, manual, toolbar, _deps } = desktop();
    await start({ _deps });
    await start({ date: '2026-12-28', _deps });
    state.stuck = true;
    let polls = 0;
    t.mock.method(globalThis, 'setTimeout', fn => {
      assert.equal(manual.auto, true);
      toolbar._isMounted = false;
      state.loading = ++polls === 1;
      setImmediate(fn);
    });
    assert.equal((await stop({ _deps })).action, 'replay_stopped');
    assert.equal(polls, 2);
    assert.equal(manual.auto, false);
    assert.equal(manual.range.value, 42);
    assert.equal((await stop({ _deps })).action, 'already_stopped');
    assert.equal(state.updates, 1);
  });

  it('waits for an externally started toolbar without inventing a price range', async t => {
    const { state, toolbar, _deps } = desktop();
    state.running = state.stuck = true;
    t.mock.method(globalThis, 'setTimeout', fn => { toolbar._isMounted = false; setImmediate(fn); });
    await stop({ _deps });
    assert.equal(toolbar._isMounted, false);
    toolbar._isMounted = true;
    assert.equal((await stop({ _deps })).action, 'already_stopped');
    assert.equal(toolbar._isMounted, false);
    assert.equal(state.updates, 0);
  });

  it('refuses to start if the manual price range cannot be captured', async () => {
    const { manual, state, _deps } = desktop();
    manual.range = null;
    await assert.rejects(start({ _deps }), /Cannot read the manual price range/);
    assert.equal(state.time, null);
    assert.equal(manual.auto, false);
  });

  it('never writes an originally automatic axis', async () => {
    const { manual, state, _deps } = desktop();
    manual.auto = true;
    await start({ _deps });
    await stop({ _deps });
    assert.equal(manual.auto, true);
    assert.equal(state.updates, 0);
  });

  it('restores the original scale after partial entry fails', async () => {
    const { manual, state, _deps } = desktop();
    state.reject = true;
    await assert.rejects(start({ _deps }), /selection failed/);
    assert.equal(state.running, false);
    assert.equal(manual.auto, false);
    assert.equal(manual.range.value, 42);
  });

  it('refuses a different chart and lets stop retry without losing the snapshot', async () => {
    const { manual, state, _deps } = desktop();
    await start({ _deps });
    state.symbol = 'OTHER';
    await assert.rejects(stop({ _deps }), /chart changed/);
    assert.equal(manual.auto, true);
    state.symbol = 'BTCUSD';
    await assert.rejects(start({ _deps }), /still pending/);
    await stop({ _deps });
    assert.equal(manual.range.value, 42);
  });
});

// ── stop() ───────────────────────────────────────────────────────────────

describe('stop()', () => {
  it('calls stopReplay when started', async () => {
    const { _deps, evaluate } = mockDeps({
      'isReplayStarted': call => call === 0,
      'stopReplay': undefined,
    });
    const result = await stop({ _deps });
    assert.equal(result.success, true);
    assert.equal(result.action, 'replay_stopped');
    const stopCall = evaluate.calls.find(c => c.includes('stopReplay'));
    assert.ok(stopCall, 'stopReplay was called');
  });

  it('rejects when the controller stays active', async () => {
    const { _deps } = mockDeps({ isReplayStarted: true });
    await assert.rejects(() => stop({ _deps }), /did not stop/);
  });

  it('returns already_stopped when not started', async () => {
    const { _deps, evaluate } = mockDeps({ 'isReplayStarted': false });
    const result = await stop({ _deps });
    assert.equal(result.action, 'already_stopped');
    const stopCall = evaluate.calls.find(c => c.includes('stopReplay'));
    assert.equal(stopCall, undefined, 'stopReplay not called');
  });

  it('does not call hideReplayToolbar', () => {
    const source = readFileSync(new URL('../src/core/replay.js', import.meta.url), 'utf8');
    assert.ok(!source.includes('hideReplayToolbar'), 'hideReplayToolbar must not appear anywhere');
  });
});

// ── trade() ──────────────────────────────────────────────────────────────

describe('trade()', () => {
  for (const action of ['buy', 'sell', 'close']) {
    it(`executes ${action} action`, async () => {
      const { _deps, evaluate } = mockDeps({
        'isReplayStarted': true,
        [action === 'close' ? 'closePosition' : action]: undefined,
        'position': 1,
        'realizedPL': 50.5,
      });
      const result = await trade({ action, _deps });
      assert.equal(result.success, true);
      assert.equal(result.action, action);
      assert.equal(result.position, 1);
      assert.equal(result.realized_pnl, 50.5);
    });
  }

  it('throws on invalid action', async () => {
    const { _deps } = mockDeps({ 'isReplayStarted': true });
    await assert.rejects(
      () => trade({ action: 'hold', _deps }),
      (err) => err.message.includes('Invalid action'),
    );
  });

  it('throws when replay not started', async () => {
    const { _deps } = mockDeps({ 'isReplayStarted': false });
    await assert.rejects(
      () => trade({ action: 'buy', _deps }),
      (err) => err.message.includes('not started'),
    );
  });
});

// ── status() ─────────────────────────────────────────────────────────────

describe('status()', () => {
  it('returns full status object', async () => {
    let callIdx = 0;
    const evaluate = async (expr) => {
      callIdx++;
      // Call 1: big inline IIFE for status fields
      if (callIdx === 1) {
        return {
          is_replay_available: true,
          is_replay_started: true,
          is_autoplay_started: false,
          replay_mode: 'ActiveChart',
          current_date: 1700000000,
          autoplay_delay: 1000,
        };
      }
      // Call 2: position
      if (callIdx === 2) return 2;
      // Call 3: realizedPL
      if (callIdx === 3) return 123.45;
      return undefined;
    };
    evaluate.calls = [];
    const result = await status({ _deps: { evaluate, getReplayApi: mockGetReplayApi() } });
    assert.equal(result.success, true);
    assert.equal(result.is_replay_started, true);
    assert.equal(result.current_date, 1700000000);
    assert.equal(result.position, 2);
    assert.equal(result.realized_pnl, 123.45);
  });
});
