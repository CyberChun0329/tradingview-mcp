import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { createContext, runInContext } from 'node:vm';
import { connect, disconnect } from '../src/connection.js';
import { getConsole, newScript, openScript, save, listScripts, check, compile, getErrors, getSource, setSource, smartCompile } from '../src/core/pine.js';

const sample = '//@version=6\nindicator("Fixture", overlay=true)\nplot(close)\n';
const added = { id: 'idA', name: 'Fixture' };
const error = { severity: 8, startLineNumber: 3, startColumn: 6, message: 'Unknown variable' };
const warning = { ...error, severity: 4, message: 'Shadowed variable' };
const ok = async () => {};
afterEach(disconnect);

// Run the actual CDP expressions against a tiny in-memory chart and Monaco.
// The Apply clock advances locally. No Desktop, network or user files.
async function fixture(t) {
  const s = {
    source: sample, model: { id: 'm1', uri: 'file:fixture', getVersionId: () => s.version }, version: 1,
    markers: [], studies: [], clicks: 0, time: 0, tick: () => {}, write: text => text,
    logs: [], complete: ['12:34:56 Compiling...', '12:34:57 Compiled.', '12:34:57 Added to chart.'],
  };
  const button = {
    attributes: { 'data-qa-id': 'add-script-to-chart' },
    getAttribute(name) { return this.attributes[name]; },
    matches(selector) { return selector.startsWith('button') || !!this.disabled || this.attributes['aria-busy'] === 'true'; },
    getClientRects() { return this.hidden ? [] : [{}]; },
    click() {
      s.clicks++;
      if (s.onClick) return s.onClick();
      if (s.complete.length) s.logs.push(s.complete[0]);
    },
  };
  s.buttons = [button];
  const panel = {
    querySelectorAll(selector) {
      if (selector.includes('consoleRow')) {
        if (selector.includes('[class*="log-"]')) return [{ textContent: 'dialog-container' }];
        if (selector.includes('table[class*="messages-"]')) return s.logs.map(textContent => ({ textContent }));
        return [];
      }
      return s.buttons.filter(b => Object.entries(b.attributes).some(
        ([name, value]) => selector.includes(`[${name}="${value}"]`)
      ));
    },
  };
  const container = { getClientRects: () => s.hidden ? [] : [{}], closest: () => panel, contains: () => false };
  const editor = {
    getModel: () => s.model, getDomNode: () => container, getOption: () => !!s.readOnly,
    getValue: () => s.source, setValue: text => { s.version++; s.source = s.write(text); },
  };
  const api = {
    getEditors: () => [{ getDomNode: () => ({ contains: () => false }) }, editor],
    getModelMarkers: ({resource}) => resource === s.model.uri ? s.markers : null,
    EditorOption: { readOnly: 1 },
  };
  container.__reactFiber$fixture = { memoizedProps: { value: { monacoEnv: { editor: api } } } };
  s.chart = { getAllStudies: () => s.studies };
  const context = createContext({
    document: { querySelectorAll: selector => selector === '.monaco-editor.pine-editor-monaco' ? [container] : [] },
    window: {
      TradingViewApi: { _activeChartWidgetWV: { value: () => s.chart } },
      TradingView: { bottomWidgetBar: { activateScriptEditorTab() { s.hidden = false; } } },
    },
    crypto: { subtle: { digest: (...args) => { s.beforeApply?.(); return webcrypto.subtle.digest(...args); } } },
    TextEncoder,
    Date: { now: () => s.time },
    setTimeout: (fn, ms) => { s.time += ms; if (s.time === 200) s.logs.push(...s.complete.slice(1)); s.tick(); fn(); },
  });
  s.desktop = () => {
    const facade = {
      _editorRef: { current: { _editor: editor, _monaco: { editor: api } } },
      getScriptIdVersion: () => s.doc,
      isModified: () => s.dirty,
      isDraft: () => !s.doc,
      openNewScript: () => { s.doc = null; s.source = sample; s.version++; },
      openScript: data => { s.doc = data; s.source = sample; s.version++; },
      saveScript: () => { s.dirty = false; s.doc.version++; },
    };
    delete container.__reactFiber$fixture;
    const hiddenCopy = { getClientRects: () => [{}], offsetWidth: 0, offsetHeight: 0 };
    context.document.querySelectorAll = () => [container, hiddenCopy];
    s.doc = { scriptIdPart: 'saved-1', version: 2 };
    s.dirty = false;
    s.saved = [{ scriptIdPart: 'saved-2', version: 1, scriptName: 'Example' }];
    s.write = () => { throw Error('Unexpected text replacement'); };
    context.fetch = async () => Response.json(s.saved);
    context.window.is_authenticated = true;
    context.window.TradingViewApi._pineEditorApi = {
      getDialogFacade: () => s.hidden ? null : facade,
      openedScripts: () => ({ scripts: () => ({ value: () => s.openDocs || {} }) }),
      open: opts => { s.hidden = false; s.openOpts = opts; if (opts?.scriptInfo?.newScriptType) facade.openNewScript(); },
    };
    return facade;
  };
  const socket = {
    close: ok, DOM: { enable: ok }, Page: { enable: ok },
    Runtime: {
      enable: ok, evaluate: async ({expression}) => {
        if (s.disconnected) throw new Error('Lost test socket');
        const value = expression === 'location.href' ? 'https://www.tradingview.com/chart/fixture/' : await runInContext(expression, context);
        if (s.dropAfterEditorProbe && value === true) s.disconnected = true;
        return { result: { value: structuredClone(value) } };
      },
    },
  };
  s.fetch = t.mock.method(globalThis, 'fetch', async () => Response.json([{ id: 'p1', type: 'page', url: 'https://www.tradingview.com/chart/fixture/' }]));
  await connect(null, { open: async () => socket, delay: ok });
  return s;
}

it('checks full Unicode source and trailing lines while normalizing line endings', async t => {
  const s = await fixture(t);
  const source = sample + '// 测试 `${literal}` "quote" \\ 😃\n';
  s.write = text => text.replace(/\r\n/g, '\n');
  const result = await setSource({ source: source.replace(/\n/g, '\r\n') });
  assert.equal(result.success, true);
  assert.equal(result.source_sha256, createHash('sha256').update(source).digest('hex'));
  assert.equal(result.line_count, 5);
  assert.equal(result.char_count, source.length);
  assert.equal((await getSource()).source, source);
  assert.equal('source' in result, false);
  assert.equal(s.clicks, 0);
});

it('detects a single changed character with unchanged length and line count', async t => {
  const s = await fixture(t);
  s.write = text => text.replace('close', 'hlc34');
  const r = await setSource({ source: sample });
  assert.equal(r.code, 'PINE_READBACK_MISMATCH');
  assert.equal(r.success, false);
  assert.equal(s.clicks, 0);
});

it('refuses a stale digest before Apply and never writes the editor from compile', async t => {
  const s = await fixture(t);
  const digest = (await setSource({ source: sample })).source_sha256;
  s.source += ' ';
  const r = await smartCompile({ expected_source_sha256: digest });
  assert.equal(r.code, 'PINE_SOURCE_MISMATCH');
  assert.equal(s.source, sample + ' ');
  assert.equal(s.clicks, 0);
});

it('rechecks model identity, version and exact text immediately before Apply', async t => {
  const s = await fixture(t);
  for (const mutate of [() => s.version++, () => { s.source += ' '; }, () => { s.model = { ...s.model }; }]) {
    s.beforeApply = mutate;
    assert.equal((await compile()).code, 'PINE_SOURCE_CHANGED');
  }
  assert.equal(s.clicks, 0);
});

it('waits for the expected entity and separates warnings from errors', async t => {
  const s = await fixture(t);
  s.tick = () => {
    if (s.time < 3200) return;
    s.markers = [warning, { ...warning, severity: 2 }];
    s.studies = [added];
  };
  const r = await smartCompile({ expected_source_sha256: (await getSource()).source_sha256 });
  assert.equal(r.status, 'verified');
  assert.equal(r.compiled, true);
  assert.equal(r.study_added, true);
  assert.equal(r.study.id, added.id);
  assert.equal(r.has_errors, false);
  assert.equal(r.warning_count, 1);
  assert.equal(r.warnings[0].line, 3);
  assert.equal((await getErrors()).error_count, 0);
  assert.equal(s.clicks, 1);
  assert.ok(s.time >= 3200);
});

it('accepts an updated strategy only with a changed revision on the same entity', async t => {
  const s = await fixture(t);
  s.source = "//@version=6\nstrategy(\n title = 'Fixture', overlay=true)\n";
  s.studies = [{ ...added, version: '1.0' }];
  s.buttons[0].attributes = { 'data-qa-id': 'update-script-on-chart' };
  s.complete = ['正在编译…', '编译完成。', '已在图表上更新。'];
  s.tick = () => { s.studies[0].version = '1.1'; };
  const result = await compile();
  assert.equal(result.status, 'verified');
  assert.equal(result.study_added, false);
  assert.equal(result.study.version, '1.1');
  assert.equal(s.clicks, 1);
});

it('reports fresh errors even if the study list temporarily changes', async t => {
  const s = await fixture(t);
  s.tick = () => {
    s.studies = [added];
    if (s.time >= 1800) s.markers = [error, warning];
  };
  s.complete = ['Compiling...'];
  const r = await compile();
  assert.equal(r.success, false);
  assert.equal(r.compiled, false);
  assert.equal(r.error_count, 1);
  assert.equal(r.warning_count, 1);
  assert.equal(r.errors[0].column, 6);
  assert.equal(r.code, 'PINE_COMPILE_ERROR');
  assert.equal(s.clicks, 1);
});

for (const [label, setup] of [
  ['unchanged study', s => { s.studies = [added]; }],
  ['unrelated addition', s => { s.tick = () => { s.studies = [{ ...added, name: 'Fixture 2' }]; }; }],
  ['ambiguous title', s => { s.tick = () => { s.studies = [added, { ...added, id: 'idB' }]; }; }],
  ['stale error', s => { s.markers = [error]; s.tick = () => { s.studies = [added]; }; }],
  ['no evidence', () => {}],
  ['dynamic title', s => { s.source = 'indicator("Fix" + "ture")'; s.tick = () => { s.studies = [added]; }; }],
]) {
  it(`reports ${label} as unknown and never repeats the click`, async t => {
    const s = await fixture(t);
    setup(s);
    const result = await compile();
    assert.equal(result.success, false);
    assert.equal(result.compiled, null);
    assert.equal(result.status, 'unknown');
    assert.equal(s.clicks, 1);
    assert.equal(s.time, 10000);
  });
}

it('never falls back to Save, a combined action, an ambiguous or disabled control', async t => {
  const s = await fixture(t);
  const [b] = s.buttons;
  for (const buttons of [
    [], [b, b], [{ ...b, hidden: true }], [{ ...b, disabled: true }], [{ ...b, title: 'Save and add to chart' }],
    [{ ...b, className: 'saveButton' }], [{ ...b, textContent: '保存并添加' }], [{ ...b, title: 'Publish script' }],
    [{ ...b, attributes: { 'data-name': 'save' } }], [{ ...b, attributes: {}, textContent: 'Add to chart' }],
    [{ ...b, attributes: { 'aria-keyshortcuts': 'Control+Enter' }, textContent: 'Submit' }],
  ]) {
    s.buttons = buttons;
    assert.equal((await compile()).code, 'PINE_APPLY_UNAVAILABLE');
  }
  assert.equal(s.clicks, 0);
});

it('does not act with missing or unrecognized diagnostics', async t => {
  const s = await fixture(t);
  for (const markers of [null, undefined, [{ ...error, severity: 7 }]]) {
    s.markers = markers;
    assert.equal((await getErrors()).success, false);
    assert.equal((await smartCompile()).code, 'PINE_DIAGNOSTICS_UNAVAILABLE');
  }
  assert.equal(s.clicks, 0);
});

for (const [label, mutate, code] of [
  ['source', s => { s.source += ' '; }, 'PINE_SOURCE_CHANGED'],
  ['model', s => { s.model = { ...s.model }; }, 'PINE_SOURCE_CHANGED'],
  ['chart', s => { s.chart = { ...s.chart }; }, 'PINE_CHART_CHANGED'],
  ['markers', s => { s.markers = null; }, 'PINE_DIAGNOSTICS_UNAVAILABLE'],
  ['connection', () => { throw new Error('lost page'); }, 'PINE_UNCONFIRMED'],
]) {
  it(`never reports success after a change of ${label} during Apply`, async t => {
    const s = await fixture(t);
    s.tick = () => { s.studies = [added]; mutate(s); };
    const r = await compile();
    assert.equal(r.code, code);
    assert.equal(r.status, 'unknown');
    assert.equal(r.success, false);
    assert.equal(s.clicks, 1);
  });
}

it('does not associate stale console output or a same-title addition with a new compile', async t => {
  const s = await fixture(t);
  s.logs = [...s.complete];
  s.complete = ['Compiling...'];
  s.tick = () => { s.studies = [added]; };
  const r = await compile();
  assert.equal(r.status, 'unknown');
  assert.equal(r.compiled, null);
  assert.equal(s.clicks, 1);
});

it('refuses to click after a chart change during the digest', async t => {
  const s = await fixture(t);
  s.beforeApply = () => { s.chart = { ...s.chart }; };
  assert.equal((await compile()).code, 'PINE_CHART_CHANGED');
  assert.equal(s.clicks, 0);
});

it('reopens a hidden editor and verifies a literal title containing quotes', async t => {
  const s = await fixture(t);
  s.hidden = true;
  s.source = String.raw`indicator("a \"quoted\" title")`;
  s.tick = () => { s.studies = [{ id: 'x', name: 'a "quoted" title' }]; };
  assert.equal((await compile()).success, true);
  assert.equal(s.hidden, false);
  assert.equal(s.clicks, 1);
});

it('never writes or clicks on a read-only editor', async t => {
  const s = await fixture(t);
  s.readOnly = true;
  await assert.rejects(setSource({ source: 'other' }), /read-only/);
  assert.equal(s.source, sample);
  assert.equal((await compile()).code, 'PINE_READ_ONLY');
  assert.equal(s.clicks, 0);
});

it('checks the digest before clicking, including a valid upper-case digest', async t => {
  const s = await fixture(t);
  assert.equal((await compile({ expected_source_sha256: 'oops' })).code, 'PINE_INVALID_HASH');
  assert.equal(s.clicks, 0);
  s.tick = () => { s.studies = [added]; };
  const digest = (await getSource()).source_sha256;
  const r = await compile({ expected_source_sha256: digest.toUpperCase() });
  assert.equal(r.source_sha256, digest);
  assert.equal(r.success, true);
});

it('never reconnects or retries an Apply after the editor probe loses its socket', async t => {
  const s = await fixture(t);
  s.dropAfterEditorProbe = true;
  const r = await compile();
  assert.equal(r.success, false);
  assert.equal(s.fetch.mock.callCount(), 1);
  assert.equal(s.clicks, 0);
});

it('requires a fresh chart receipt after compilation, with no overlapping new compile', async t => {
  const s = await fixture(t);
  for (const messages of [
    ['Compiled.', 'Added to chart.'], ['Compiling...', 'Compiled.'],
    ['Compiling...', 'Compiled.', 'Updated on chart.'],
    ['Compiling...', 'Added to chart.', 'Compiled.'],
    ['Compiling...', 'Compiled.', 'Added to chart.', 'Compiling...'],
  ]) {
    s.time = 0;
    s.clicks = 0;
    s.logs = [];
    s.studies = [];
    s.complete = messages;
    s.tick = () => { s.studies = [added]; };
    assert.equal((await compile()).status, 'unknown');
    assert.equal(s.clicks, 1);
  }
});

it('recognizes a same-ID update from Pine revision metadata without counting other indicators', async t => {
  const s = await fixture(t);
  s.studies = [added];
  s.chart.getStudyById = () => ({ getInputValues: () => [{ id: 'pineVersion', value: s.time ? '2.1' : '2.0' }] });
  s.complete = ['Compiling...', 'Compiled.', 'Updated on chart.'];
  s.buttons[0].attributes = { 'data-qa-id': 'update-script-on-chart' };
  const r = await compile();
  assert.equal(r.status, 'verified');
  assert.equal(r.study.version, '2.1');
  assert.equal(r.study_added, false);
});

it('checks the online compiler response format using offline samples', async t => {
  let payload;
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json(payload));
  for (payload of [null, {}, { success: false }, { success: true, result: {} }, { success: true, result: { errors2: [null] } }, { success: true, result: { errors2: 'invalid' } },
    { success: true, error: { message: 'unexpected' }, result: {} }]) {
    const r = await check({ source: sample });
    assert.equal(r.code, 'PINE_INVALID_RESPONSE');
    assert.equal(r.compiled, null);
  }
  payload = { success: true, result: { errors2: [], warnings2: [{ message: 'Example' }] } };
  const good = await check({ source: sample });
  assert.equal(good.warning_count, 1);
  assert.equal(good.compiled, true);
  payload = { success: true, result: { errors2: [{ message: 'Bad input', start: { line: 3 } }] } };
  const bad = await check({ source: sample });
  assert.equal(bad.compiled, false);
  assert.equal(bad.errors[0].line, 3);
  payload = { success: true, result: { functions2: [], types: [], enums: [] } };
  assert.equal((await check({ source: sample })).compiled, true);
  assert.equal(request.mock.callCount(), 10);
});

it('does not credit delayed output from a prior Apply to the current request', async t => {
  const s = await fixture(t);
  const earlier = s.complete;
  s.complete = [];
  s.tick = () => { s.logs.push(...earlier); s.studies = [added]; };
  assert.equal((await compile()).status, 'unknown');
  assert.equal(s.clicks, 1);
});

it('stops before clicking when an earlier compile is pending, even after intermediate output', async t => {
  const s = await fixture(t);
  for (const extra of [[], ['Warning'], ['Compiled.'], ['Warning', 'progress']]) {
    s.logs = ['12:34:56 Compiling...', ...extra];
    assert.equal((await compile()).code, 'PINE_COMPILE_BUSY');
  }
  assert.equal(s.clicks, 0);
});

it('does not allow concurrent calls to click Apply twice', async t => {
  const s = await fixture(t);
  s.tick = () => { s.studies = [added]; };
  const results = await Promise.all([smartCompile(), compile()]);
  assert.equal(results[0].status, 'verified');
  assert.equal(results[1].status, 'not_started');
  assert.equal(results[1].code, 'PINE_COMPILE_BUSY');
  assert.equal(s.clicks, 1);
});

it('accepts a complete delayed receipt only after a click-time busy transition and chart proof', async t => {
  const s = await fixture(t);
  const [button] = s.buttons;
  const messages = s.complete;
  s.complete = [];
  s.onClick = () => queueMicrotask(() => { button.attributes['aria-busy'] = 'true'; });
  s.tick = () => {
    if (s.time === 600) s.logs.push(...messages);
    if (s.time === 800) s.studies = [added];
    if (s.time === 1200) button.attributes['aria-busy'] = 'false';
  };
  const r = await compile();
  assert.equal(r.status, 'verified');
  assert.equal(r.compiled, true);
  assert.equal(s.clicks, 1);
});

it('reads Desktop 4 table rows and verifies a successful Add that stays disabled', async t => {
  const s = await fixture(t);
  const messages = ['06:18:22Compiling...', '06:18:23Compiled.', '06:18:23Added to chart.'];
  s.logs = ['06:18:21Template opened'];
  s.complete = [];
  s.onClick = () => { s.buttons[0].disabled = true; };
  s.tick = () => {
    if (s.time === 200) { s.logs.push(...messages); s.studies = [added]; }
  };
  assert.equal((await compile()).status, 'verified');
  assert.equal((await getConsole()).entry_count, 4);
  assert.equal(s.clicks, 1);
});

it('does not attribute an earlier study to a delayed compile receipt', async t => {
  const s = await fixture(t);
  const messages = s.complete;
  s.complete = [];
  s.onClick = () => { s.buttons[0].disabled = true; };
  s.tick = () => {
    if (s.time === 200) s.studies = [added];
    if (s.time === 600) { s.logs.push(...messages); s.buttons[0].disabled = false; }
  };
  assert.equal((await compile()).status, 'unknown');
});

it('requires a start during the click even if another task adds messages in a microtask', async t => {
  const s = await fixture(t);
  const messages = s.complete;
  s.complete = [];
  s.onClick = () => queueMicrotask(() => { s.logs.push(...messages); s.studies = [added]; });
  const r = await compile();
  assert.equal(r.status, 'unknown');
  assert.equal(r.compiled, null);
  assert.equal(s.clicks, 1);
});

it('accepts a completed prior run, then waits for the new busy control to settle', async t => {
  const s = await fixture(t);
  s.logs = ['Compiling...', 'Compiled.', 'Added to chart.'];
  s.onClick = () => {
    s.logs.push(s.complete[0]);
    s.buttons[0].attributes['aria-busy'] = 'true';
  };
  s.tick = () => {
    s.studies = [added];
    if (s.time >= 1800) s.buttons[0].attributes['aria-busy'] = 'false';
  };
  assert.equal((await compile()).status, 'verified');
  assert.ok(s.time >= 1800);
  assert.equal(s.clicks, 1);
});

it('opens the floating Pine editor through its native API and reads only panel logs', async t => {
  const s = await fixture(t);
  s.desktop();
  s.hidden = true;
  s.logs = ['12:00:00 Compiling...'];
  assert.equal((await getConsole()).entries[0].type, 'compile');
  assert.equal((await newScript()).success, true);
  assert.equal(s.doc, null);
  await assert.rejects(save(), /draft manually/);
});

it('does not replace a dirty document or a native template that never changed', async t => {
  const s = await fixture(t);
  const f = s.desktop();
  s.dirty = true;
  await assert.rejects(newScript(), /Unsaved/);
  await assert.rejects(openScript({ name: 'Example' }), /Unsaved/);
  assert.equal(s.doc.scriptIdPart, 'saved-1');
  s.dirty = false;
  s.doc = null;
  f.openNewScript = () => {};
  await assert.rejects(newScript(), /not confirmed/);
});

it('opens a unique named script and verifies its version without injecting saved text', async t => {
  const s = await fixture(t);
  const f = s.desktop();
  assert.equal((await openScript({ name: 'Example' })).script_id, 'saved-2');
  s.saved[0].version++;
  f.openScript = () => {};
  await assert.rejects(openScript({ name: 'Example' }), /version not confirmed/);
  s.saved.push({ ...s.saved[0], scriptIdPart: 'other' });
  await assert.rejects(openScript({ name: 'Example' }), /Ambiguous/);
  s.saved = { error: 'failure' };
  await assert.rejects(listScripts(), /Unexpected/);
});

it('requires a newer version of the same document after explicit save', async t => {
  const s = await fixture(t);
  const f = s.desktop();
  assert.equal((await save()).action, 'unchanged');
  s.dirty = true;
  assert.equal((await save()).version, 3);
  s.dirty = true;
  f.saveScript = () => { s.dirty = false; };
  await assert.rejects(save(), /Save not confirmed/);
  s.dirty = true;
  f.saveScript = () => { s.dirty = false; s.doc = { scriptIdPart: 'other', version: 4 }; };
  await assert.rejects(save(), /Save not confirmed/);
});

it('opens a cold editor with the native template request and no last-script fallback', async t => {
  const s = await fixture(t);
  s.desktop();
  s.hidden = true;
  s.openDocs = { old: true };
  await assert.rejects(newScript(), /safely open/);
  assert.equal(s.hidden, true);
  s.openDocs = {};
  assert.equal((await newScript()).success, true);
  assert.equal(s.openOpts.scriptInfo.newScriptType, 'indicator');
  assert.equal(s.doc, null);
});

it('does not trigger implicit Save through Update or modified named Add on Desktop 4', async t => {
  const s = await fixture(t);
  s.desktop();
  s.dirty = true;
  assert.equal((await compile()).code, 'PINE_SAVE_REQUIRED');
  s.dirty = false;
  s.buttons[0].attributes = { 'data-qa-id': 'update-script-on-chart' };
  assert.equal((await compile()).code, 'PINE_SAVE_REQUIRED');
  assert.equal(s.clicks, 0);
});

it('refuses stale Monaco content when a different document identity appears', async t => {
  const s = await fixture(t);
  const f = s.desktop();
  f.openScript = data => { s.doc = data; };
  await assert.rejects(openScript({ name: 'Example' }), /not confirmed/);
});

it('protects automatically reopened named and modified drafts from setSource', async t => {
  const s = await fixture(t);
  s.desktop();
  s.hidden = true;
  await assert.rejects(setSource({ source: 'replacement' }), /Refusing/);
  assert.equal(s.source, sample);
  s.hidden = true;
  s.doc = null;
  s.dirty = true;
  await assert.rejects(setSource({ source: 'replacement' }), /Refusing/);
  assert.equal(s.source, sample);
  s.hidden = true;
  s.dirty = false;
  s.write = text => text;
  assert.equal((await setSource({ source: 'replacement' })).success, true);
});

it('draft-only writes reject named or modified visible documents', async t => {
  const s = await fixture(t);
  s.desktop();
  await assert.rejects(setSource({ source: 'replacement', draft_only: true }), /Refusing/);
  s.doc = null;
  s.dirty = true;
  await assert.rejects(setSource({ source: 'replacement' }), /Refusing/);
  await assert.rejects(setSource({ source: 'replacement', draft_only: true }), /Refusing/);
  assert.equal(s.source, sample);
});


it('does not attribute asynchronous marker errors without a fresh error receipt', async t => {
  const s = await fixture(t);
  s.complete = [];
  s.onClick = () => { s.buttons[0].attributes['aria-busy'] = 'true'; };
  s.tick = () => {
    if (s.time === 200) { s.logs.push('Compiling...'); s.markers = [error]; }
    if (s.time === 400) s.buttons[0].attributes['aria-busy'] = 'false';
  };
  assert.equal((await compile()).status, 'unknown');
});


it('rejects delayed output after the click busy state has already settled', async t => {
  const s = await fixture(t);
  s.complete = [];
  s.onClick = () => { s.buttons[0].attributes['aria-busy'] = 'true'; };
  s.tick = () => {
    if (s.time === 200) s.buttons[0].attributes['aria-busy'] = 'false';
    if (s.time === 400) { s.logs.push('Compiling...', 'Compiled.', 'Added to chart.'); s.studies = [added]; }
  };
  assert.equal((await compile()).status, 'unknown');
});
