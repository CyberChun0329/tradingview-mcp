import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { connect, disconnect, getClient, getTargetInfo, isChartTarget, reconnectTo, selectTarget } from '../src/connection.js';
import { healthCheck } from '../src/core/health.js';

const chart = { type: 'page', id: 'test', url: 'https://www.tradingview.com/chart/test/' };
const immediate = async () => {};
const socket = () => ({
  close: immediate,
  Runtime: { evaluate: async () => ({ result: { value: chart.url } }), enable: immediate },
  Page: { enable: immediate }, DOM: { enable: immediate },
});
afterEach(disconnect);

it('selects chart pages, ignoring shell pages and unrelated hosts', () => {
  assert.equal(isChartTarget(chart), true);
  for (const url of ['file:///tradingview/app/window/index.html', 'https://nottradingview.com/chart/', 'https://example.test/?q=tradingview.com/chart/', 'https://tradingview.com/charts/', '']) {
    assert.equal(isChartTarget({ ...chart, url }), false);
  }
  assert.equal(isChartTarget({ ...chart, type: 'worker' }), false);
});

it('retries a partial handshake, closes the failed socket, and reuses the working one', async t => {
  t.mock.method(globalThis, 'fetch', async () => globalThis.Response.json([chart]));
  const bad = socket(), good = socket();
  bad.DOM.enable = async () => { throw new Error('lost socket'); };
  const close = t.mock.method(bad, 'close');
  let count = 0;
  const result = await connect(null, { delay: immediate, open: async () => ++count === 1 ? bad : good });
  assert.equal(result, good);
  assert.equal(await getClient(), good);
  assert.equal((await getTargetInfo()).id, chart.id);
  assert.equal(close.mock.callCount(), 1);
  assert.equal(count, 2);
});

for (const [code, response] of [
  ['CDP_REFUSED', () => { throw new Error('fetch failed', { cause: { code: 'ECONNREFUSED' } }); }],
  ['CDP_TIMEOUT', () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); }],
  ['CDP_TARGET_LIST', () => new globalThis.Response('', { status: 403 })],
  ['CDP_TARGET_LIST', () => globalThis.Response.json({})],
  ['CDP_NO_CHART', () => globalThis.Response.json([])],
  ['CDP_ATTACH', () => globalThis.Response.json([chart])],
]) {
  it(`diagnoses ${code} and does not sleep after the final failure`, async t => {
    t.mock.method(globalThis, 'fetch', response);
    const delay = t.mock.fn(immediate);
    const read = () => connect(null, { delay, open: async () => { throw new Error('closed'); } });
    const r = await healthCheck({ _deps: { read } });
    assert.equal(r.success, false);
    assert.equal(r.code, code);
    assert.ok(r.hint);
    assert.equal(delay.mock.callCount(), 4);
  });
}

it('reports missing chart API separately from a disconnected socket', async () => {
  const r = await healthCheck({ _deps: { read: async () => ({ apiAvailable: false, apiError: 'loading' }), targetInfo: () => chart } });
  assert.equal(r.cdp_connected, true);
  assert.equal(r.success, false);
  assert.equal(r.code, 'CDP_CHART_NOT_READY');
  assert.equal(r.error, 'loading');
});

it('healthy chart needs no GitHub update metadata', async () => {
  const r = await healthCheck({ _deps: { read: async () => ({ apiAvailable: true, symbol: 'Test', resolution: '60' }), targetInfo: () => chart } });
  assert.equal(r.success, true);
  assert.equal(r.chart_symbol, 'Test');
  assert.ok(!('update' in r));
});

it('shares concurrent handshakes and replaces a lost connection exactly once', async t => {
  t.mock.method(globalThis, 'fetch', async () => globalThis.Response.json([chart]));
  const first = socket(), next = socket();
  const close = t.mock.method(first, 'close');
  let count = 0;
  const deps = { delay: immediate, open: async () => ++count === 1 ? first : next };
  const readPair = () => Promise.all([getClient(deps), getClient(deps)]);
  assert.deepEqual(await readPair(), [first, first]);
  first.Runtime.evaluate = async () => { throw new Error('disconnected'); };
  assert.deepEqual(await readPair(), [next, next]);
  assert.equal(close.mock.callCount(), 1);
  assert.equal(count, 2);
});

it('can retry after a rejected shared connection', async t => {
  let ready = false;
  t.mock.method(globalThis, 'fetch', async () => globalThis.Response.json(ready ? [chart] : []));
  const deps = { delay: immediate, open: socket };
  await assert.rejects(getClient(deps), { code: 'CDP_NO_CHART' });
  ready = true;
  assert.ok(await getClient(deps));
});


it('reconnects only to the selected chart and refuses missing or navigated targets', async t => {
  const a = { ...chart, id: 'a' }, b = { ...chart, id: 'b' };
  let targets = [a, b];
  t.mock.method(globalThis, 'fetch', async () => globalThis.Response.json(targets));
  const opened = [];
  const deps = { delay: immediate, open: async ({ target }) => {
    opened.push(target);
    return socket();
  } };
  await connect(null, deps);
  const selected = await reconnectTo('b', deps);
  selected.Runtime.evaluate = async () => { throw new Error('lost'); };
  const reconnected = await getClient(deps);
  assert.deepEqual(opened, ['a', 'b', 'b']);
  reconnected.Runtime.evaluate = async () => { throw new Error('closed'); };
  targets = [a];
  await assert.rejects(getClient(deps), { code: 'CDP_NO_CHART' });
  targets = [a, { ...b, url: 'https://www.tradingview.com/markets/' }];
  await assert.rejects(getClient(deps), { code: 'CDP_NO_CHART' });
  assert.deepEqual(opened, ['a', 'b', 'b']);
});

it('retains an unavailable explicit selection and pins landing pages', async t => {
  const a = { ...chart, id: 'a' };
  t.mock.method(globalThis, 'fetch', async () => globalThis.Response.json([a]));
  const opened = [];
  const deps = { delay: immediate, open: async ({ target }) => { opened.push(target); return socket(); } };
  await connect(null, deps);
  await assert.rejects(reconnectTo('missing', deps), { code: 'CDP_NO_CHART' });
  await assert.rejects(getClient(deps), { code: 'CDP_NO_CHART' });
  await selectTarget('landing');
  await assert.rejects(getClient(deps), { code: 'CDP_NO_CHART' });
  assert.deepEqual(opened, ['a']);
});

it('rejects a late old handshake after a newer selection', async t => {
  const a = { ...chart, id: 'a' }, b = { ...chart, id: 'b' };
  t.mock.method(globalThis, 'fetch', async () => globalThis.Response.json([a, b]));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let started;
  const opening = new Promise(resolve => { started = resolve; });
  const stale = socket();
  const closed = t.mock.method(stale, 'close');
  const deps = { delay: immediate, open: async ({ target }) => {
    if (target === 'a') { started(); await gate; return stale; }
    return socket();
  } };
  const old = getClient(deps);
  await opening;
  const fresh = await reconnectTo('b', deps);
  release();
  await assert.rejects(old, { code: 'CDP_SELECTION_CHANGED' });
  assert.equal(await getClient(deps), fresh);
  assert.equal((await getTargetInfo()).id, 'b');
  assert.equal(closed.mock.callCount(), 1);
});

it('does not let an older tab operation override a newer selection', async t => {
  const a = { ...chart, id: 'a' }, b = { ...chart, id: 'b' };
  t.mock.method(globalThis, 'fetch', async () => globalThis.Response.json([a, b]));
  const deps = { delay: immediate, open: socket };
  const oldVersion = await selectTarget('a');
  const fresh = await reconnectTo('b', deps);
  await assert.rejects(reconnectTo('a', deps, oldVersion), { code: 'CDP_SELECTION_CHANGED' });
  assert.equal(await getClient(deps), fresh);
  assert.equal((await getTargetInfo()).id, 'b');
});

it('checks the attached tab location without following focus to another tab', async t => {
  const a = { ...chart, id: 'a' }, b = { ...chart, id: 'b' };
  let targets = [a, b];
  const fetch = t.mock.method(globalThis, 'fetch', async () => globalThis.Response.json(targets));
  const attached = socket();
  const deps = { delay: immediate, open: async () => attached };
  await reconnectTo('b', deps);
  const count = fetch.mock.callCount();
  assert.equal(await getClient(deps), attached);
  assert.equal(fetch.mock.callCount(), count);
  attached.Runtime.evaluate = async () => ({ result: { value: 'https://www.tradingview.com/markets/' } });
  await assert.rejects(getClient(deps), { code: 'CDP_NO_CHART' });
  targets = [a, { ...b, url: 'https://www.tradingview.com/markets/' }];
  await assert.rejects(getClient(deps), { code: 'CDP_NO_CHART' });
});

it('rejects an in-flight cached ping when selection changes', async t => {
  const a = { ...chart, id: 'a' }, b = { ...chart, id: 'b' };
  t.mock.method(globalThis, 'fetch', async () => globalThis.Response.json([a, b]));
  const first = socket(), next = socket();
  const deps = { delay: immediate, open: async ({ target }) => target === 'a' ? first : next };
  await reconnectTo('a', deps);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let started;
  const pending = new Promise(resolve => { started = resolve; });
  first.Runtime.evaluate = async () => { started(); await gate; return { result: { value: a.url } }; };
  const oldRead = getClient(deps);
  await pending;
  await reconnectTo('b', deps);
  release();
  await assert.rejects(oldRead, { code: 'CDP_SELECTION_CHANGED' });
  assert.equal(await getClient(deps), next);
});

it('checks the attached location after a single target list request', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => globalThis.Response.json([chart]));
  const navigated = socket();
  navigated.Runtime.evaluate = async () => ({ result: { value: 'https://www.tradingview.com/markets/' } });
  await assert.rejects(connect(null, { open: async () => navigated, delay: immediate }), { code: 'CDP_NO_CHART' });
  assert.equal(fetch.mock.callCount(), 5);
});
