import test from 'node:test';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const cdpPath = require.resolve('chrome-remote-interface');
let targets = [];
let visibility = {};
let counts = [2, 3];
let clicks = [];
let afterNew = null;
let afterClose = null;
let newButtonAvailable = true;
let switchBeforeClick = false;
const cdp = async ({ target }) => ({
  Runtime: { evaluate: async ({ expression }) => {
    let value;
    if (expression === 'document.visibilityState') value = visibility[target];
    else if (expression.includes('!!document.querySelector')) value = true;
    else if (expression.includes(".tab.active')?.id")) value = 'shell-a';
    else if (expression.includes('const active =')) {
      const tab = { id: switchBeforeClick ? 'shell-b' : 'shell-a', querySelectorAll: () => [{ click() {
        clicks.push('close');
        if (afterClose) targets = afterClose;
      } }] };
      value = runInNewContext(expression, { document: { querySelectorAll: q => q.endsWith('.active') ? [tab] : [tab, {}] } });
    }
    else if (expression.includes("querySelectorAll('.tabs-container .tab').length")) value = counts.shift();
    else if (expression.includes('create-new-tab') && !newButtonAvailable) value = false;
    else if (expression.includes('create-new-tab')) { assert.match(expression, /button\.create-new-tab-button/); clicks.push('new'); if (afterNew) targets = afterNew; value = true; }
    else throw new Error(`Unexpected expression: ${expression}`);
    return { result: { value } };
  } },
  close: async () => {},
});
require.cache[cdpPath] = { id: cdpPath, filename: cdpPath, loaded: true, exports: cdp };
globalThis.fetch = async () => ({ ok: true, json: async () => targets });
const core = await import('../src/core/tab.js');
const connection = await import('../src/connection.js');
const shell = id => ({ type: 'page', id, url: 'file:///app/window/index.html' });
const chart = id => ({ type: 'page', id, url: `https://www.tradingview.com/chart/${id}/` });
const landing = id => ({ type: 'page', id, title: 'New tab', url: 'file:///new.html' });

function reset(pages) { targets = pages; visibility = {}; counts = [2, 3]; clicks = []; afterNew = null; afterClose = null; newButtonAvailable = true; switchBeforeClick = false; }

test('rejects multiple shells before creating or switching', async () => {
  reset([shell('s1'), shell('s2'), chart('c')]);
  visibility.c = 'visible';
  await connection.selectTarget('c');
  await assert.rejects(core.newTab(), /unique TradingView shell/);
  assert.equal(connection.getSelectedTargetId(), 'c');
  await assert.rejects(core.switchTab({ tab_id: 'c' }), /unique TradingView shell/);
  assert.deepEqual(clicks, []);
});

test('preserves selection when the new-tab button is unavailable', async () => {
  reset([shell('s'), chart('c')]);
  newButtonAvailable = false;
  await connection.selectTarget('c');
  await assert.rejects(core.newTab(), /unique new-tab button/);
  assert.equal(connection.getSelectedTargetId(), 'c');
  assert.deepEqual(clicks, []);
});

test('existing landing is not reported as a newly created tab', async () => {
  reset([shell('s'), chart('c'), landing('old')]);
  await assert.rejects(core.newTab(), /verify the newly opened landing/);
  assert.deepEqual(clicks, ['new']);
});

test('a unique new landing is identified even when an old one exists', async () => {
  reset([shell('s'), chart('c'), landing('old')]);
  visibility.new = 'visible';
  afterNew = [...targets, { ...landing('new'), title: '新标签页', url: 'file:///app/new-tab/index.html' }];
  const result = await core.newTab();
  assert.equal(result.success, true);
  assert.equal(result.action, 'new_tab_opened');
  assert.equal(connection.getSelectedTargetId(), 'new');
});

test('close rejects a selected target different from the visible tab', async () => {
  reset([shell('s'), chart('a'), chart('b')]);
  visibility = { a: 'hidden', b: 'visible' };
  await connection.selectTarget('a');
  await assert.rejects(core.closeTab(), /selected target/);
  assert.deepEqual(clicks, []);
});

test('close rejects unknown visibility and multiple shells', async () => {
  reset([shell('s'), chart('a')]);
  await connection.selectTarget('a');
  await assert.rejects(core.closeTab(), /visibility/);
  reset([shell('s1'), shell('s2'), chart('a')]);
  visibility.a = 'visible';
  await assert.rejects(core.closeTab(), /unique TradingView shell/);
  assert.deepEqual(clicks, []);
});


test('close verifies the selected visible target disappeared', async () => {
  reset([shell('s'), chart('a'), chart('b')]);
  visibility = { a: 'visible', b: 'hidden' };
  counts = [2, 1];
  afterClose = [shell('s'), chart('b')];
  await connection.selectTarget('a');
  const result = await core.closeTab();
  assert.equal(result.success, true);
  assert.deepEqual(clicks, ['close']);
  assert.match(result.note, /tab_switch/);
});

test('close fails if the target remains after the request', async () => {
  reset([shell('s'), chart('a'), chart('b')]);
  visibility = { a: 'visible', b: 'hidden' };
  counts = [2, 1];
  await connection.selectTarget('a');
  await assert.rejects(core.closeTab(), /verify that the selected tab closed/);
});

test('a user switch after the visibility check never closes the new active tab', async () => {
  reset([shell('s'), chart('a'), chart('b')]);
  visibility = { a: 'visible', b: 'hidden' };
  switchBeforeClick = true;
  await connection.selectTarget('a');
  await assert.rejects(core.closeTab(), /Active tab changed/);
  assert.deepEqual(clicks, []);
  assert.equal(connection.getSelectedTargetId(), 'a');
});
