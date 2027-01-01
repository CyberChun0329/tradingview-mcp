import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { healthCheck, discover, uiState } from '../src/core/health.js';
import { registerHealthTools } from '../src/tools/health.js';

function fixture({ incomplete = false, replay = { isReplayAvailable: () => true, isReplayStarted: () => false }, loader } = {}) {
  const widget = {};
  const chart = { symbol: () => 'NASDAQ:TEST', resolution: () => '60', chartType: () => 1,
    getAllStudies: () => [{}, {}], _chartWidget: widget };
  const window = { location: { href: 'https://www.tradingview.com/chart/example/' },
    TradingViewApi: incomplete ? {} : { _activeChartWidgetWV: { value: () => chart },
      _chartWidgetCollection: { getAll: () => [widget] }, _replayApi: replay, ...(loader && { replayApi: loader }) } };
  const document = { title: 'Chart', querySelector: () => null, querySelectorAll: () => [] };
  const client = { Target: { getTargetInfo: async () => ({ targetInfo: { targetId: 'tab-1' } }) },
    Page: { captureScreenshot: () => { throw new Error('must not capture'); } } };
  let evaluations = 0;
  const deps = { client: async () => client, readOn: async (actual, expression) => {
    assert.equal(actual, client); evaluations++;
    return runInNewContext(expression, { window, document });
  } };
  return { deps, client, read: async (expression) => runInNewContext(expression, { window, document }), evaluations: () => evaluations };
}

test('detailed report reads one snapshot without capturing or compiling', async () => {
  const f = fixture();
  const result = await healthCheck({ detailed: true, _deps: f.deps });
  assert.equal(f.evaluations(), 1);
  assert.equal(result.success, true);
  assert.equal(result.target_id, 'tab-1');
  assert.equal(result.chart_symbol, 'NASDAQ:TEST');
  assert.deepEqual(JSON.parse(JSON.stringify(result.details.pane_focus)), { status: 'checked', active_index: 0, pane_count: 1 });
  assert.equal(result.details.studies.count, 2);
  assert.equal(result.details.pine_editor.present, false);
  assert.equal(result.details.replay_api.status, 'checked');
  assert.equal(result.details.screenshot.capture, 'untested');
  assert.equal(result.details.compile.status, 'untested');
  assert.equal(result.details.mcp_version, JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version);
});

test('incomplete page and absent capabilities are reported without claiming success', async () => {
  const f = fixture({ incomplete: true });
  delete f.client.Target;
  delete f.client.Page;
  const result = await healthCheck({ detailed: true, _deps: f.deps });
  assert.equal(result.success, false);
  assert.equal(result.code, 'CDP_CHART_NOT_READY');
  for (const key of ['selected_tab', 'chart', 'pane_focus', 'studies', 'replay_api', 'screenshot']) {
    assert.equal(result.details[key].status, 'unavailable', key);
  }
  assert.equal(result.details.pine_editor.status, 'checked');
  assert.equal(result.details.compile.status, 'untested');
});

test('disconnected report preserves error and marks observations unavailable', async () => {
  const result = await healthCheck({ detailed: true, _deps: { client: async () => { throw Object.assign(new Error('refused'), { code: 'CDP_REFUSED' }); } } });
  assert.equal(result.code, 'CDP_REFUSED');
  assert.equal(result.cdp_connected, false);
  assert.equal(result.details.chart.status, 'unavailable');
  assert.equal(result.details.compile.status, 'untested');
});

test('default health fields remain unchanged', async () => {
  const result = await healthCheck({ _deps: { read: async () => ({ url: 'u', title: 't', symbol: 'S', resolution: '1', chartType: 0, apiAvailable: true }), targetInfo: async () => ({ id: 'id' }) } });
  assert.deepEqual(result, { success: true, cdp_connected: true, target_id: 'id', target_url: 'u', target_title: 't', chart_symbol: 'S', chart_resolution: '1', chart_type: 0, api_available: true });
});

test('MCP health schema and CLI expose the option', () => {
  const registered = [];
  registerHealthTools({ tool: (...args) => registered.push(args) });
  const health = registered.find(([name]) => name === 'tv_health_check');
  assert.ok(health[2].detailed.safeParse(true).success);
  assert.ok(health[2].detailed.safeParse(undefined).success);
  assert.equal(health[2].detailed.safeParse('true').success, false);
  const cli = spawnSync(process.execPath, ['src/cli/index.js', 'status', '--help'], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /--detailed/);
});

test('replay diagnostics distinguish loaded, lazy and missing without loading', async () => {
  let loads = 0;
  const cases = [
    { replay: { isReplayAvailable: () => true, isReplayStarted: () => false }, status: 'checked' },
    { replay: null, loader: async () => { loads++; throw new Error('must not load'); }, status: 'not_loaded' },
    { replay: null, status: 'unavailable' },
    { replay: {}, status: 'unavailable' },
  ];
  for (const { status, ...options } of cases) {
    const f = fixture(options);
    const health = await healthCheck({ detailed: true, _deps: f.deps });
    const discovery = await discover({ _deps: { read: f.read } });
    const ui = await uiState({ _deps: { read: f.read } });
    assert.equal(health.details.replay_api.status, status);
    assert.equal(discovery.apis.replayApi.status, status);
    assert.equal(discovery.apis.replayApi.available, status === 'checked');
    assert.equal(ui.replay.status, status);
    assert.equal(discovery.apis.replayApi.playback, 'untested');
    assert.equal(ui.replay.playback, 'untested');
    assert.equal(health.details.replay_api.playback, 'untested');
    if (status === 'checked') {
      assert.equal(health.details.replay_api.present, true);
      assert.equal(ui.replay.available, true);
      assert.equal(ui.replay.started, false);
    }
  }
  assert.equal(loads, 0);
});
