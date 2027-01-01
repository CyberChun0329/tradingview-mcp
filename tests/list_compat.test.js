import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { connect, disconnect } from '../src/connection.js';
import * as alerts from '../src/core/alerts.js';
import * as watchlist from '../src/core/watchlist.js';

afterEach(disconnect);
async function setup(t, respond) {
  const location = 'https://www.tradingview.com/chart/test/';
  const noop = async () => {};
  const client = { Page: { enable: noop }, DOM: { enable: noop }, close: noop,
    Input: { insertText: noop, dispatchKeyEvent: noop },
    Runtime: { enable: noop, evaluate: async ({ expression }) => ({ result: { value: expression === 'location.href' ? location : await respond(expression) } }) } };
  t.mock.method(globalThis, 'fetch', async () => Response.json([{ type: 'page', id: 'chart', url: location }]));
  await connect('chart', { open: async () => client, delay: noop });
}

test('alert errors do not become empty successful lists or deletions', async t => {
  let posts = 0;
  await setup(t, e => { if (e.includes('list_alerts')) return { alerts: [], error: 'HTTP 503' }; posts++; });
  assert.equal((await alerts.list()).success, false);
  assert.equal((await alerts.deleteAlerts({ delete_all: true })).success, false);
  assert.equal((await alerts.create({ condition: 'crossing', price: 1 })).success, false);
  await assert.rejects(alerts.create({ condition: 'nonsense', price: 1 }), /Unsupported/);
  await assert.rejects(alerts.create({ condition: 'toString', price: 1 }), /Unsupported/);
  assert.equal(posts, 0);
});

test('alert mutations need readback and do not count absent IDs', async t => {
  let round = 0, posts = 0;
  await setup(t, e => {
    if (e.includes('list_alerts')) return { alerts: ++round === 1 ? [{ alert_id: 1 }, { alert_id: 2 }] : [{ alert_id: 2 }] };
    if (e.includes('delete_alerts')) { posts++; return { ok: true }; }
  });
  const result = await alerts.deleteAlerts({ alert_ids: [1, 2, 3] });
  assert.equal(result.success, false);
  assert.equal(result.deleted_count, 1);
  assert.deepEqual(result.remaining, [2]);
  assert.deepEqual(result.missing, [3]);
  assert.equal(posts, 1);
});

test('create rejects an existing returned id as unverified', async t => {
  await setup(t, e => e.includes('list_alerts') ? { alerts: [{ alert_id: 7 }] } : { success: true, alert_id: 7 });
  const result = await alerts.create({ condition: 'above', price: 1 });
  assert.equal(result.success, false);
  assert.equal(result.verified, false);
});

test('existing watchlist symbol is distinguished and no search is opened', async t => {
  let clicks = 0;
  await setup(t, e => {
    if (e.includes('widgetReady')) return { ready: true };
    if (e.includes('function norm')) return { symbols: [{ symbol: 'NASDAQ:AAPL' }], source: 'dom_rows' };
    if (e.includes('reactKey')) return { id: 1, symbols: ['NASDAQ:AAPL'] };
    if (e.includes('btn.click()')) clicks++;
  });
  const r = await watchlist.add({ symbol: 'NASDAQ:AAPL' });
  assert.equal(r.action, 'already_present');
  assert.equal(clicks, 0);
});

test('qualified add does not verify a row on a different exchange', async t => {
  t.mock.method(globalThis, 'setTimeout', fn => { queueMicrotask(fn); return 0; });
  let probes = 0;
  await setup(t, e => {
    if (e.includes('widgetReady')) return { ready: true };
    if (e.includes('reactKey')) return { id: 1, symbols: ++probes === 1 ? ['NYSE:ABC'] : ['NYSE:ABC'] };
    if (e.includes('btn.click()')) return { found: true };
  });
  const r = await watchlist.add({ symbol: 'NASDAQ:ABC' });
  assert.equal(r.success, false);
  assert.equal(r.action, 'not_verified');
});

test('empty remount cannot verify a watchlist removal', async t => {
  let now = 0, probes = 0;
  t.mock.method(Date, 'now', () => now += 1000);
  t.mock.method(globalThis, 'setTimeout', fn => { queueMicrotask(fn); return 0; });
  await setup(t, e => {
    if (e.includes('widgetReady')) return { ready: true };
    if (e.includes('reactKey')) return ++probes === 1 ? { id: 1, symbols: ['NASDAQ:ABC'] } : null;
    if (e.includes('symbols_list/custom/')) return { ok: true };
  });
  const r = await watchlist.remove({ symbols: ['NASDAQ:ABC'] });
  assert.equal(r.success, false);
  assert.equal(r.verified, false);
  assert.deepEqual(r.removed, []);
});

test('does not remove a bare symbol shared by two exchanges', async t => {
  await setup(t, e => {
    if (e.includes('widgetReady')) return { ready: true };
    if (e.includes('reactKey')) return { id: 1, symbols: ['NYSE:ABC', 'NASDAQ:ABC'] };
    assert.fail('unexpected mutation');
  });
  assert.equal((await watchlist.remove({ symbols: ['ABC'] })).success, false);
});

test('MCP marks a failed readback as an error even when no exception was thrown', async () => {
  const { jsonResult } = await import('../src/tools/_format.js');
  assert.equal(jsonResult({ success: false, verified: false }).isError, true);
  assert.equal(jsonResult({ success: true }).isError, undefined);
});

test('bulk deletion requires explicit boolean true, rejects mixed selectors and selects active alerts only', async t => {
  let posts = 0, sent;
  await setup(t, e => {
    if (e.includes('list_alerts')) return { alerts: posts ? [{ alert_id: 2, active: false }, { alert_id: 3 }] : [{ alert_id: 1, active: true }, { alert_id: 2, active: false }, { alert_id: 3 }] };
    if (e.includes('delete_alerts')) { posts++; sent = e; return { ok: true }; }
  });
  assert.equal((await alerts.deleteAlerts({ delete_all: 'false' })).success, false);
  assert.equal((await alerts.deleteAlerts({ delete_all: true, alert_id: 1 })).success, false);
  assert.equal(posts, 0);
  const result = await alerts.deleteAlerts({ delete_all: true });
  assert.equal(result.success, true);
  assert.deepEqual(result.alert_ids, [1]);
  assert.match(sent, /alert_ids: \[1\]/);
  assert.equal(posts, 1);
});

test('alert tool schema does not coerce string false', async () => {
  const { registerAlertTools } = await import('../src/tools/alerts.js');
  let schema;
  registerAlertTools({ tool(name, description, fields) { if (name === 'alert_delete') schema = fields; } });
  assert.equal(schema.delete_all.safeParse('false').success, false);
  assert.equal(schema.delete_all.safeParse(false).data, false);
});

test('empty list metadata is found through add button and complete metadata fills virtualized rows', async t => {
  const vm = await import('node:vm');
  let symbols = [], probes = 0;
  const button = { __reactFiberTest: { return: { memoizedProps: { current: { id: 42, name: 'List', get symbols() { return symbols; } } } } } };
  const panel = { querySelectorAll: () => [button] };
  await setup(t, e => {
    if (e.includes('widgetReady')) return { ready: true };
    if (e.includes('function norm')) return { symbols: [{ symbol: 'NASDAQ:A', last: '1' }], source: 'dom_rows' };
    if (e.includes('reactKey')) { probes++; return vm.runInNewContext(e, { document: { querySelector: () => panel } }); }
  });
  let result = await watchlist.get();
  assert.equal(result.list_id, 42);
  assert.equal(result.count, 0);
  symbols = ['NASDAQ:A', 'NYSE:B'];
  result = await watchlist.get();
  assert.equal(result.count, 2);
  assert.equal(result.symbols[0].last, '1');
  assert.equal(result.symbols[1].symbol, 'NYSE:B');
  assert.equal(result.symbols[1].last, null);
  assert.equal(probes, 2);
});

test('first add and last removal can verify empty-list metadata for same list', async t => {
  const vm = await import('node:vm');
  let symbols = [], phase = 'add', probes = 0;
  const button = { __reactFiberTest: { return: { memoizedProps: { current: { id: 42, get symbols() { return symbols; } } } } } };
  const panel = { querySelectorAll: () => [button] };
  t.mock.method(globalThis, 'setTimeout', fn => { queueMicrotask(fn); return 0; });
  await setup(t, e => {
    if (e.includes('widgetReady')) return { ready: true };
    if (e.includes('reactKey')) {
      if (phase === 'add' && ++probes === 2) symbols = ['NASDAQ:A'];
      return vm.runInNewContext(e, { document: { querySelector: () => panel } });
    }
    if (e.includes('symbols_list/custom/')) { symbols = []; return { ok: true }; }
    if (e.includes('btn.click()')) return { found: true };
  });
  assert.equal((await watchlist.add({ symbol: 'NASDAQ:A' })).success, true);
  phase = 'remove';
  const result = await watchlist.remove({ symbols: ['NASDAQ:A'] });
  assert.equal(result.success, true);
  assert.deepEqual(result.removed, ['NASDAQ:A']);
});
