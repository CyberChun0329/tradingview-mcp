import { it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { connect, disconnect } from '../src/connection.js';
import { uiEvaluate, layoutList, layoutSwitch, openPanel } from '../src/core/ui.js';
import { captureScreenshot } from '../src/core/capture.js';

const url = 'https://www.tradingview.com/chart/old/';
const noOp = async () => {};
afterEach(disconnect);
async function attach(t, globals = {}) {
  if (globals.window?.TradingViewApi) Object.assign(globals.window.TradingViewApi, { hasChartChanges: () => false, shouldBeSaved: () => false, layoutId: () => 'old' });
  const context = vm.createContext({ location: { href: url, pathname: '/chart/old/' }, document: { querySelectorAll: () => [] }, setTimeout, clearTimeout, ...globals });
  const client = { close: noOp, Runtime: { enable: noOp, evaluate: async ({ expression, awaitPromise }) => {
    try { let value = vm.runInContext(expression, context); if (awaitPromise) value = await value; return { result: { value } }; }
    catch (e) { return { exceptionDetails: { text: e.message } }; }
  } }, Page: { enable: noOp, captureScreenshot: async () => { throw new Error('unexpected screenshot'); } }, DOM: { enable: noOp } };
  t.mock.method(globalThis, 'fetch', async () => Response.json([{ type: 'page', id: 'test', url }]));
  await connect(null, { delay: noOp, open: async () => client });
  return { context, client };
}
it('awaits evaluated promises and surfaces rejection', async t => {
  await attach(t);
  assert.equal((await uiEvaluate({ expression: 'Promise.resolve(42)' })).result, 42);
  await assert.rejects(uiEvaluate({ expression: 'Promise.reject(new Error("bad"))' }), /bad/);
});
it('rejects unsuccessful layout lists', async t => {
  await attach(t, { window: { TradingViewApi: { getSavedCharts: cb => cb(null) } } });
  await assert.rejects(layoutList(), /no data/);
});
it('rejects ambiguous layout names before loading', async t => {
  let loads = 0;
  await attach(t, { window: { TradingViewApi: { getSavedCharts: cb => cb([{ id: '1', name: 'Same' }, { id: '2', name: 'same' }]), loadChartFromServer: () => loads++ } } });
  await assert.rejects(layoutSwitch({ name: 'same' }), /ambiguous/);
  assert.equal(loads, 0);
});
it('leaves an unsaved dialog untouched', async t => {
  let clicks = 0;
  const dialog = { textContent: 'Unsaved changes. Discard?', getClientRects: () => [1], click: () => clicks++ };
  await attach(t, { document: { querySelectorAll: () => [dialog] }, window: { TradingViewApi: { getSavedCharts: cb => cb([{ id: 'new', name: 'New' }]), loadChartFromServer: () => {} } } });
  await assert.rejects(layoutSwitch({ name: 'New' }), /Unsaved changes/);
  assert.equal(clicks, 0);
});
it('propagates asynchronous layout load errors', async t => {
  await attach(t, { window: { TradingViewApi: { getSavedCharts: cb => cb([{ id: 'new', name: 'New' }]), loadChartFromServer: () => Promise.reject(new Error('load failed')) } } });
  await assert.rejects(layoutSwitch({ name: 'New' }), /load failed/);
});
it('allows a unique layout fragment but prefers exact names and rejects ambiguity', async t => {
  let uid = 'old';
  const rows = [{id: '1', name: 'My Swing'}, {id: '2', name: 'My Swing Long'}];
  const api = { getSavedCharts: cb => cb(rows), loadChartFromServer: id => { uid = id; } };
  await attach(t, { window: { TradingViewApi: api } });
  api.layoutId = () => uid;
  await assert.rejects(layoutSwitch({ name: 'Swing' }), /ambiguous/);
  assert.equal(uid, 'old');
  assert.equal((await layoutSwitch({ name: 'My Swing' })).layout_id, '1');
  assert.equal((await layoutSwitch({ name: 'long' })).layout_id, '2');
});

it('closes the active tester even when report content is still loading', async t => {
  let open = true;
  const bar = { activeWidgetName: () => 'backtesting', isVisible: () => ({ value: () => true }),
    mode: () => ({ value: () => open ? 'normal' : 'minimized' }), close() { open = false; } };
  await attach(t, { window: { TradingView: { bottomWidgetBar: bar } } });
  assert.equal((await openPanel({ panel: 'strategy-tester', action: 'close' })).performed, 'closed');
  assert.equal(open, false);
});

it('does not use a hidden trading control', async t => {
  let clicks = 0;
  const hidden = { getClientRects: () => [], click: () => clicks++ };
  await attach(t, { document: { querySelectorAll: () => [hidden] } });
  await assert.rejects(openPanel({ panel: 'trading', action: 'open' }), /cannot be identified/);
  assert.equal(clicks, 0);
});
it('rejects invalid screenshot inputs before attaching', async () => {
  await assert.rejects(captureScreenshot({ region: 'bogus' }), /Invalid screenshot region/);
  await assert.rejects(captureScreenshot({ method: 'bogus' }), /Invalid screenshot method/);
  await assert.rejects(captureScreenshot({ region: 'chart', method: 'api' }), /does not support/);
});
it('does not fall back to CDP on API capture failure', async t => {
  let screenshots = 0;
  const { client } = await attach(t, { window: { TradingViewApi: { _chartWidgetCollection: { async takeScreenshot() { throw new Error('API failed'); } } } } });
  client.Page.captureScreenshot = async () => { screenshots++; return { data: 'eA==' }; };
  await assert.rejects(captureScreenshot({ method: 'api' }), /API failed/);
  assert.equal(screenshots, 0);
});

it('does not load a layout with unsaved changes', async t => {
  let loads = 0;
  const api = { getSavedCharts: cb => cb([{ id: 'new', name: 'New' }]), loadChartFromServer: () => loads++ };
  await attach(t, { window: { TradingViewApi: api } });
  api.hasChartChanges = () => true;
  await assert.rejects(layoutSwitch({ name: 'New' }), /unsaved changes/);
  assert.equal(loads, 0);
});
it('verifies the actual layout ID after loading', async t => {
  let id = 'old';
  const api = { getSavedCharts: cb => cb([{ id: 'new', name: 'New' }]), loadChartFromServer: async value => { id = value; } };
  await attach(t, { window: { TradingViewApi: api } });
  api.layoutId = () => id;
  api.hasChartChanges = () => ({ value: () => false });
  assert.equal((await layoutSwitch({ name: 'New' })).layout_id, 'new');
});
it('toggles fullscreen through the API and verifies its state', async t => {
  let full = false;
  const api = { _chartWidgetCollection: { fullscreen: () => ({ value: () => full }), fullscreenable: () => ({ value: () => true }) }, startFullscreen: async () => { full = true; }, exitFullscreen: async () => { full = false; } };
  await attach(t, { window: { TradingViewApi: api } });
  const { fullscreen } = await import('../src/core/ui.js');
  assert.equal((await fullscreen()).success, true);
  assert.equal(full, true);
  assert.equal((await fullscreen()).success, true);
  assert.equal(full, false);
});
it('does not close a different bottom widget', async t => {
  let closes = 0;
  const bar = { activeWidgetName: () => 'scripteditor', isVisible: () => ({ value: () => true }), close: () => closes++ };
  await attach(t, { window: { TradingView: { bottomWidgetBar: bar } } });
  const result = await openPanel({ panel: 'strategy-tester', action: 'close' });
  assert.equal(result.performed, 'already_closed');
  assert.equal(closes, 0);
});
it('does not capture full screen when region bounds are absent', async t => {
  let screenshots = 0;
  const { client } = await attach(t, { document: { querySelector: () => null } });
  client.Page.captureScreenshot = async () => { screenshots++; return { data: 'eA==' }; };
  await assert.rejects(captureScreenshot({ region: 'strategy_tester' }), /region is unavailable/);
  assert.equal(screenshots, 0);
});

it('Desktop 4 loads a record and checks the URL token even when its numeric id differs', async t => {
  let uid = 'current', loads = 0;
  const row = { id: 42, url: 'uid-42', name: 'Demo' };
  const api = { getSavedCharts: cb => cb([row]), loadChartFromServer: async data => {
    assert.equal(data, row);
    uid = data.url;
    loads++;
  } };
  await attach(t, { window: { TradingViewApi: api } });
  api.layoutId = () => uid;
  assert.equal((await layoutList()).layouts[0].layout_uid, 'uid-42');
  assert.equal((await layoutSwitch({ name: '42' })).action, 'switched');
  assert.equal((await layoutSwitch({ name: 'uid-42' })).action, 'unchanged');
  assert.equal(loads, 1);
});
