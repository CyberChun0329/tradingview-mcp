import { it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { setType, manageIndicator } from '../src/core/chart.js';
import { setInputs, toggleVisibility } from '../src/core/indicators.js';
import { drawShape, removeOne, clearAll } from '../src/core/drawing.js';

const chartSession = evaluate => async () => ({ snapshot: async () => ({}), guarded: async (_state, expr) => evaluate(expr, { awaitPromise: true }) });

it('verifies chart type rather than reporting setter success', async () => {
  const r = await setType({ chart_type: 'Line', _deps: { evaluate: async expr => expr.includes('chartType()') ? 1 : undefined } });
  assert.equal(r.success, false);
});
it('does not remove a non-study entity and checks study removal', async () => {
  let removed = false;
  const evaluate = async expr => expr.includes('.some(') ? false : (removed = true);
  assert.equal((await manageIndicator({ action: 'remove', entity_id: 'drawing', _deps: { evaluate, chartSession: chartSession(evaluate) } })).success, false);
  assert.equal(removed, false);
  const stuck = async expr => expr.includes('.some(') ? true : undefined;
  assert.equal((await manageIndicator({ action: 'remove', entity_id: 'study', _deps: { evaluate: stuck, chartSession: chartSession(stuck) } })).success, false);
});
it('reads actual inputs and visibility and rejects unknown keys', async () => {
  const study = { getInputValues: () => [{ id: 'length', value: 9 }], setInputValues: () => {}, setVisible: () => {}, isVisible: () => true };
  const chart = { getStudyById: () => study };
  const evaluate = async expr => vm.runInNewContext(expr, { window: { TradingViewApi: { _activeChartWidgetWV: { value: () => chart } } } });
  assert.equal((await setInputs({ entity_id: 's', inputs: { length: 20 }, _deps: { evaluate } })).success, false);
  assert.equal((await setInputs({ entity_id: 's', inputs: { unknown: 20 }, _deps: { evaluate } })).success, false);
  assert.equal((await toggleVisibility({ entity_id: 's', visible: false, _deps: { evaluate } })).success, false);
});
it('drawing mutations require observed changes', async () => {
  const chart = { getAllShapes: () => [{ id: 'x' }], createShape: () => {}, removeEntity: () => {}, removeAllShapes: () => {} };
  const evaluate = async expr => vm.runInNewContext(expr, { chart });
  const _deps = { evaluate, getChartApi: async () => 'chart' };
  assert.equal((await drawShape({ shape: 'text', point: { time: 1, price: 1 }, _deps })).success, false);
  assert.equal((await removeOne({ entity_id: 'x', _deps })).success, false);
  assert.equal((await clearAll({ _deps })).success, false);
});

it('never assigns a concurrently created study when the native ID differs', async () => {
  let created = false;
  const evaluate = async (expr, opts) => {
    if (expr.includes('createStudy')) {
      assert.equal(opts.awaitPromise, true);
      created = true;
      return 'mine';
    }
    if (expr.includes('getAllStudies')) return created ? ['other'] : [];
    assert.fail('must not write to an unrelated study');
  };
  const r = await manageIndicator({ action: 'add', indicator: 'Volume', inputs: { length: 10 }, _deps: { evaluate, chartSession: chartSession(evaluate) } });
  assert.equal(r.success, false);
  assert.equal(r.entity_id, null);
});


it('guards every indicator step against a pane switch', async () => {
  let pane = 'A', writes = 0;
  const session = async () => ({
    snapshot: async () => ({ pane }),
    guarded: async (initial, expr) => {
      if (pane !== initial.pane) throw new Error('Chart changed during operation.');
      if (expr.includes('getAllStudies')) { pane = 'B'; return []; }
      if (expr.includes('createStudy')) writes++;
    },
  });
  await assert.rejects(manageIndicator({ action: 'add', indicator: 'Volume', _deps: { chartSession: session } }), /Chart changed/);
  assert.equal(writes, 0);
});

it('does not apply indicator inputs after switching panes following creation', async () => {
  let pane = 'A', created = false, inputWrites = 0;
  const session = async () => ({
    snapshot: async () => ({ pane }),
    guarded: async (initial, expr) => {
      if (pane !== initial.pane) throw new Error('Chart changed during operation.');
      if (expr.includes('getAllStudies')) {
        if (created) { pane = 'B'; return ['study']; }
        return [];
      }
      if (expr.includes('createStudy')) { created = true; return 'study'; }
      if (expr.includes('setInputValues')) inputWrites++;
    },
  });
  await assert.rejects(manageIndicator({ action: 'add', indicator: 'Volume', inputs: { length: 10 }, _deps: { chartSession: session } }), /Chart changed/);
  assert.equal(inputWrites, 0);
});
