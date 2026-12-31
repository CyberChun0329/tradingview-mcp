import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { connect, disconnect, getClient, getTargetInfo, isChartTarget } from '../src/connection.js';
import { healthCheck } from '../src/core/health.js';

const chart = { type: 'page', id: 'test', url: 'https://www.tradingview.com/chart/test/' };
const immediate = async () => {};
const socket = () => ({
  close: immediate,
  Runtime: { evaluate: immediate, enable: immediate },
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
  t.mock.method(globalThis, 'fetch', async () => Response.json([chart]));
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
  ['CDP_TARGET_LIST', () => new Response('', { status: 403 })],
  ['CDP_TARGET_LIST', () => Response.json({})],
  ['CDP_NO_CHART', () => Response.json([])],
  ['CDP_ATTACH', () => Response.json([chart])],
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
  t.mock.method(globalThis, 'fetch', async () => Response.json([chart]));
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
  t.mock.method(globalThis, 'fetch', async () => Response.json(ready ? [chart] : []));
  const deps = { delay: immediate, open: socket };
  await assert.rejects(getClient(deps), { code: 'CDP_NO_CHART' });
  ready = true;
  assert.ok(await getClient(deps));
});
