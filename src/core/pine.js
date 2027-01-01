/**
 * Core Pine Script logic — shared between MCP tools and CLI.
 * All functions accept plain options objects and return plain JS objects.
 * They throw on error (callers catch and format).
 */
import { createHash } from 'node:crypto';
import { evaluate, evaluateAsync, evaluateOn, getClient } from '../connection.js';
import { applyOnChart, readDiagnostics } from './pine-compile.js';

// ── Monaco finder (injected into TV page) ──
const FIND_MONACO = `
  (function findMonacoEditor() {
    var containers = Array.from(document.querySelectorAll('.monaco-editor.pine-editor-monaco'))
      .filter(node => node.getClientRects().length && node.offsetWidth !== 0 && node.offsetHeight !== 0);
    if (containers.length !== 1) return null;
    var container = containers[0];
    var api = window.TradingViewApi?._pineEditorApi;
    for (const facade of [api?.getDialogFacade?.(), api?.getBottomFacade?.()]) {
      const ref = facade?._editorRef?.current;
      if (ref?._editor?.getDomNode?.() === container && ref._monaco?.editor) {
        return { editor: ref._editor, env: ref._monaco, container, facade };
      }
    }
    var el = container;
    var fiberKey;
    for (var i = 0; i < 20; i++) {
      if (!el) break;
      fiberKey = Object.keys(el).find(function(k) { return k.startsWith('__reactFiber$'); });
      if (fiberKey) break;
      el = el.parentElement;
    }
    if (!fiberKey) return null;
    var current = el[fiberKey];
    for (var d = 0; d < 15; d++) {
      if (!current) break;
      if (current.memoizedProps && current.memoizedProps.value && current.memoizedProps.value.monacoEnv) {
        var env = current.memoizedProps.value.monacoEnv;
        if (env.editor && typeof env.editor.getEditors === 'function') {
          var editors = env.editor.getEditors().filter(editor => {
            var node = editor.getDomNode?.();
            return node && (node === container || node.contains(container) || container.contains(node));
          });
          if (editors.length === 1) return { editor: editors[0], env: env, container: container };
        }
      }
      current = current.return;
    }
    return null;
  })()
`.trim();

/**
 * Opens the Pine Editor panel and waits for Monaco to become available.
 * Returns true if editor is accessible, false on timeout.
 */
export async function ensurePineEditorOpen(run = evaluate, newScriptType) {
  const already = await run(`
    (function() {
      var m = ${FIND_MONACO};
      return m !== null;
    })()
  `);
  if (already) return !newScriptType;

  const opened = await run(`
    (async function() {
      var bwb = window.TradingView && window.TradingView.bottomWidgetBar;
      if (Array.from(document.querySelectorAll('.monaco-editor.pine-editor-monaco')).some(node => node.getClientRects().length && node.offsetWidth !== 0 && node.offsetHeight !== 0)) return;
      var api = window.TradingViewApi?.pineEditorApi?.() ?? window.TradingViewApi?._pineEditorApi;
      const type = ${JSON.stringify(newScriptType)};
      if (type) {
        if (typeof api?.open !== 'function' || api.getDialogFacade?.() || api.getBottomFacade?.()) return false;
        const docs = api.openedScripts?.()?.scripts?.()?.value?.();
        if (!docs || Object.keys(docs).length || docs.size) return false;
        await api.open({ placement: 'dialog', forceOpen: true, scriptInfo: { script: null, newScriptType: type } });
        return true;
      }
      if (typeof api?.open === 'function') return api.open();
      if (typeof bwb?.activateScriptEditorTab === 'function') return bwb.activateScriptEditorTab();
      if (typeof bwb?.showWidget === 'function' && bwb._widgetControllers?.has?.('scripteditor')) return bwb.showWidget('scripteditor');
      var btn = document.querySelector('[aria-label="Pine"]')
        || document.querySelector('[data-name="pine-dialog-button"]');
      if (btn) btn.click();
    })()
  `, { awaitPromise: true });

  if (newScriptType && opened !== true) return false;
  for (let i = 0; i < 50; i++) {
    await new Promise(r => setTimeout(r, 200));
    const ready = await run(`(${FIND_MONACO}) !== null`);
    if (ready) return true;
  }
  return false;
}

// ── Pure / offline functions ──

// Replace comments and strings with spaces while preserving offsets for diagnostics.
function maskPineLine(line) {
  let result = '';
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      result += ' ';
      if (c === '\\' && i + 1 < line.length) { result += ' '; i++; }
      else if (c === quote) quote = null;
    } else if (c === '/' && line[i + 1] === '/') {
      result += ' '.repeat(line.length - i);
      break;
    } else if (c === '"' || c === "'") {
      quote = c;
      result += ' ';
    } else result += c;
  }
  return result;
}

// Single-line calls only; nested delimiters do not separate arguments.
function pineArgs(mask, original, open) {
  const stack = [')'];
  const args = [];
  let start = open + 1;
  const closing = { '(': ')', '[': ']', '{': '}' };
  for (let i = start; i < mask.length; i++) {
    const c = mask[i];
    if (closing[c]) stack.push(closing[c]);
    else if (c === stack[stack.length - 1]) {
      stack.pop();
      if (!stack.length) {
        const last = original.slice(start, i).trim();
        if (last || args.length) args.push(last);
        return args;
      }
    } else if (c === ',' && stack.length === 1) {
      args.push(original.slice(start, i).trim());
      start = i + 1;
    }
  }
  return null;
}

export function analyze({ source }) {
  const lines = source.split('\n');
  const masked = lines.map(maskPineLine);
  const diagnostics = [];
  const versionMatch = lines.map((line, i) => ({ match: line.match(/^\s*\/\/@version\s*=\s*(\d+)\s*$/), i }))
    .find(entry => entry.match);
  const version = versionMatch ? Number(versionMatch.match[1]) : null;
  const arrays = new Map();
  const uncertain = new Set();

  // Sizes are only trusted for single-line, top-level declarations. Any known
  // mutation, reassignment, or alias invalidates that size throughout the script.
  for (let i = 0; i < lines.length; i++) {
    const line = masked[i];
    const declaration = line.match(/^(?:(?:var|varip)\s+)?(?:(?:array<\w+>|\w+\[\])\s+)?(\w+)\s*=\s*array\.(from|new(?:<\w+>|_\w+))\s*\(/);
    if (declaration) {
      const args = pineArgs(line, lines[i], declaration[0].length - 1);
      if (args) {
        const size = declaration[2] === 'from' ? args.length :
          args.length === 0 ? 0 : /^\d+$/.test(args[0]) ? Number(args[0]) : null;
        if (arrays.has(declaration[1])) uncertain.add(declaration[1]);
        arrays.set(declaration[1], { size, line: i });
      }
    }
    for (const m of line.matchAll(/\barray\.(?:push|pop|shift|unshift|insert|remove|clear|concat)\s*\(\s*(\w+)\b/g)) uncertain.add(m[1]);
    for (const m of line.matchAll(/\b(\w+)\s*(?:\.\s*(?:push|pop|shift|unshift|insert|remove|clear|concat)\s*\(|:=)/g)) uncertain.add(m[1]);
    const alias = line.match(/\b\w+\s*(?::=|=)\s*(\w+)\s*$/);
    if (alias) uncertain.add(alias[1]);
  }
  for (let i = 0; i < lines.length; i++) {
    const line = masked[i];
    // Indented statements may be guarded by conditions or run in a loop/function.
    if (/^\s/.test(line)) continue;
    const calls = /\barray\.(get|set)\s*\(/g;
    let match;
    while ((match = calls.exec(line))) {
      const args = pineArgs(line, lines[i], calls.lastIndex - 1);
      if (!args || args.length < 2 || !/^\w+$/.test(args[0]) || !/^-?\d+$/.test(args[1])) continue;
      const [name, indexText] = args;
      const info = arrays.get(name);
      const size = info?.size;
      const index = Number(indexText);
      if (size == null || info.line >= i || uncertain.has(name)) continue;
      // Negative indexing support is version-dependent; with no version, do not guess.
      if (index >= size || (index < 0 && version != null && (version < 6 || index < -size))) {
        diagnostics.push({ line: i + 1, column: match.index + 1,
          message: `array.${match[1]}(${name}, ${index}) — index ${index} out of bounds (array size is ${size})`, severity: 'error' });
      }
    }
    const firstLast = /\b(\w+)\.(first|last)\s*\(\s*\)/g;
    while ((match = firstLast.exec(line))) {
      const name = match[1];
      const info = arrays.get(name);
      if (info?.size === 0 && info.line < i && !uncertain.has(name)) {
        diagnostics.push({ line: i + 1, column: match.index + 1,
          message: `${name}.${match[2]}() called on possibly empty array (known size 0)`, severity: 'warning' });
      }
    }
  }
  const hasStrategy = masked.some(line => /^\s*strategy\s*\(/.test(line));
  if (!hasStrategy) {
    for (let i = 0; i < masked.length; i++) {
      const match = /\bstrategy\.(?:entry|close)\s*\(/.exec(masked[i]);
      if (match) {
        diagnostics.push({ line: i + 1, column: match.index + 1,
          message: 'strategy.entry/close used but no strategy() declaration found — did you mean to use indicator()?', severity: 'error' });
        break;
      }
    }
  }
  if (version != null && version < 5) {
    diagnostics.push({ line: versionMatch.i + 1, column: lines[versionMatch.i].indexOf('//@version') + 1,
      message: `Script uses Pine v${version} — consider upgrading to v6 for latest features`, severity: 'info' });
  }
  return {
    success: true,
    issue_count: diagnostics.length,
    diagnostics,
    note: 'Limited offline heuristics; dynamic values, control flow, mutations and multiline calls are not fully analyzed. Compilation and chart application have not been tested.',
  };
}

export async function check({ source }) {
  const formData = new URLSearchParams();
  formData.append('source', source);

  const response = await fetch(
    'https://pine-facade.tradingview.com/pine-facade/translate_light?user_name=Guest&pine_id=00000000-0000-0000-0000-000000000000',
    {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'Referer': 'https://www.tradingview.com/',
      },
      body: formData,
    }
  );

  if (!response.ok) {
    throw new Error(`TradingView API returned ${response.status}: ${response.statusText}`);
  }

  const result = await response.json();
  const errors = [];
  const warnings = [];
  const inner = result?.result;

  if (typeof result?.error === 'string' && result.error) {
    errors.push({ message: result.error });
  } else {
    if (result?.error || result?.success !== true || !inner || typeof inner !== 'object' || Array.isArray(inner) ||
        !['errors2', 'warnings2', 'functions2'].some(key => Array.isArray(inner[key])) ||
        ['errors2', 'warnings2'].some(key => key in inner && (!Array.isArray(inner[key]) ||
          inner[key].some(d => typeof d?.message !== 'string')))) {
      return { success: false, compiled: null, code: 'PINE_INVALID_RESPONSE', error: 'Unrecognized compiler response.' };
    }
    for (const e of inner.errors2 ?? []) {
      errors.push({
        line: e.start?.line, column: e.start?.column, end_line: e.end?.line, end_column: e.end?.column,
        message: e.message,
      });
    }
    for (const w of inner.warnings2 ?? []) {
      warnings.push({ line: w.start?.line, column: w.start?.column, message: w.message });
    }
  }

  const compiled = errors.length === 0;
  return {
    success: true,
    compiled,
    error_count: errors.length,
    warning_count: warnings.length,
    errors: errors.length > 0 ? errors : undefined,
    warnings: warnings.length > 0 ? warnings : undefined,
    note: compiled ? 'Pine Script compiled successfully.' : undefined,
  };
}

// ── Functions requiring TradingView connection ──

const normalizeSource = text => text.replace(/\r\n?/g, '\n');

function sourceInfo(text) {
  const source = normalizeSource(text);
  return {
    source_sha256: createHash('sha256').update(source, 'utf8').digest('hex'),
    line_count: source.split('\n').length,
    char_count: source.length,
  };
}

async function inEditor(expression, opts) {
  const client = await getClient();
  const run = (js, options) => evaluateOn(client, js, options);
  if (!await ensurePineEditorOpen(run)) {
    throw Object.assign(new Error('Could not locate a unique Pine editor.'), { code: 'PINE_EDITOR_UNAVAILABLE' });
  }
  return run(expression, opts);
}

async function editorBuffer(source, draftOnly = false) {
  const client = await getClient();
  const run = (js, options) => evaluateOn(client, js, options);
  // The visibility check and write run in one page task so another document
  // cannot be selected between the authorization check and replacement.
  const access = guarded => `(function() {
    const m = ${FIND_MONACO};
    const model = m?.editor.getModel();
    if (!model) return { available: false };
    const source = ${JSON.stringify(source)};
    if (source !== undefined) {
      if (m.facade?.isModified?.() === true ||
          (${JSON.stringify(guarded)} && (m.facade?.isDraft?.() !== true || m.facade?.isModified?.() !== false))) {
        throw Error('Refusing to replace unconfirmed or unsaved Pine content.');
      }
      const option = m.env.editor.EditorOption?.readOnly;
      if (option != null && m.editor.getOption(option)) throw new Error('Pine editor is read-only.');
      m.editor.setValue(source);
    }
    if (model !== m.editor.getModel()) throw Error('Pine editor model changed during access.');
    return { available: true, text: m.editor.getValue() };
  })()`;
  let result = await run(access(draftOnly));
  if (!result?.available) {
    if (!await ensurePineEditorOpen(run)) throw Error('Could not locate a unique Pine editor.');
    result = await run(access(true));
  }
  if (!result?.available || typeof result.text !== 'string') throw new Error('Unable to verify the Pine editor model.');
  return result.text;
}

export async function getSource() {
  const source = await editorBuffer();
  return { success: true, source, ...sourceInfo(source) };
}

export async function setSource({ source, draft_only = false }) {
  if (typeof source !== 'string') throw new Error('Expected Pine source text.');
  const text = await editorBuffer(source, draft_only);
  const info = sourceInfo(text);
  if (normalizeSource(text) !== normalizeSource(source)) {
    return { success: false, code: 'PINE_READBACK_MISMATCH', error: 'Full source readback differs from input.', ...info };
  }
  return { success: true, lines_set: info.line_count, ...info };
}

let applying = false;

export async function compile({ expected_source_sha256 } = {}) {
  const base = { success: false, compiled: null, study_added: null };
  if (applying) {
    return { ...base, status: 'not_started', code: 'PINE_COMPILE_BUSY', error: 'Another Apply is in progress.', button_clicked: null };
  }
  if (expected_source_sha256 !== undefined && !/^[0-9a-fA-F]{64}$/.test(expected_source_sha256)) {
    return { ...base, status: 'not_started', code: 'PINE_INVALID_HASH', error: 'Expected a 64-digit SHA-256 hex digest.', button_clicked: null };
  }
  // One call binds all post-click checks to this page and editor instance.
  applying = true;
  try {
    const hash = expected_source_sha256?.toLowerCase();
    const result = await inEditor(`(${applyOnChart})(() => ${FIND_MONACO}, ${readDiagnostics}, ${JSON.stringify(hash)})`, { awaitPromise: true });
    if (!result?.status) throw new Error('No Apply result received.');
    const success = result.status === 'verified';
    return {
      ...base, ...result, success,
      compiled: success ? true : result.status === 'failed' ? false : null,
      ...(result.button_clicked && { source: 'dom_fallback' }),
    };
  } catch (err) {
    if (/^CDP_/.test(err.code) || err.code === 'PINE_EDITOR_UNAVAILABLE') {
      return { ...base, status: 'not_started', code: err.code, error: err.message, button_clicked: null };
    }
    return { ...base, status: 'unknown', code: 'PINE_UNCONFIRMED', error: 'Lost Apply confirmation. Inspect the editor and chart before retrying.' };
  } finally {
    applying = false;
  }
}

// Both existing entry points share the same single-click implementation.
export const smartCompile = compile;

export async function getErrors() {
  const result = await inEditor(`(${readDiagnostics})(${FIND_MONACO})`);
  if (!result) return { success: false, code: 'PINE_DIAGNOSTICS_UNAVAILABLE', error: 'Cannot read compiler diagnostics.' };
  return { success: true, ...result };
}

// Only the native editor can change the document identity. Replacing the
// Monaco text would leave the old script ID attached to the new source.
/* global window */
async function changeDocument(find, op, target) {
  const m = find(), f = m?.facade;
  if (!f || typeof f.getScriptIdVersion !== 'function' || !m.editor.getModel()) throw Error('Cannot verify Pine document identity.');
  const doc = () => f.getScriptIdVersion();
  const current = () => {
    const next = find();
    return next?.facade === f && next.editor === m.editor;
  };
  if (op === 'verify-new') {
    if (f.isDraft?.() !== true || doc()?.scriptIdPart ||
        !new RegExp('^\\s*' + target + '\\s*\\(', 'm').test(m.editor.getValue())) throw Error('Pine template not confirmed.');
    return { success: true, type: target, action: 'new_script_created', template: target };
  }
  if (op === 'save') {
    const id = doc()?.scriptIdPart, version = doc()?.version;
    if (!id || version == null || f.isDraft?.() !== false || window.is_authenticated !== true) throw Error('Name and save a draft manually first.');
    if (f.isModified?.() === false) return { success: true, action: 'unchanged', script_id: id, version };
    if (f.isModified?.() !== true || typeof f.saveScript !== 'function') throw Error('Pine save unavailable.');
    const text = m.editor.getValue();
    await f.saveScript();
    const after = doc();
    if (!current() || after?.scriptIdPart !== id || after.version == null || String(after.version) === String(version) ||
        f.isModified() !== false || m.editor.getValue() !== text) throw Error('Save not confirmed. Check the editor before retrying.');
    return { success: true, action: 'saved', script_id: id, version: after.version };
  }
  if (f.isModified?.() !== false) throw Error('Unsaved Pine changes or unknown state. Nothing replaced.');
  if (op === 'new') {
    const model = m.editor.getModel(), version = model.getVersionId();
    await f.openNewScript(target);
    const next = find();
    if (next?.editor.getModel() === model && model.getVersionId() === version) throw Error('Pine template not confirmed.');
    return changeDocument(find, 'verify-new', target);
  }
  const beforeModel = m.editor.getModel(), beforeVersion = beforeModel.getVersionId();
  const beforeId = doc()?.scriptIdPart, beforeDocVersion = doc()?.version;
  await f.openScript({ scriptIdPart: target.id, version: target.version });
  const next = find(), loaded = next?.facade?.getScriptIdVersion?.();
  if (loaded?.scriptIdPart !== target.id || String(loaded.version) !== String(target.version) || !next.editor.getModel() ||
      ((beforeId !== target.id || String(beforeDocVersion) !== String(target.version)) &&
       next.editor.getModel() === beforeModel && beforeModel.getVersionId() === beforeVersion)) throw Error('Pine document ID or version not confirmed.');
  return { success: true, name: target.name, script_id: target.id, lines: next.editor.getValue().split('\n').length, source: 'internal_api', opened: true };
}

function nativeDocument(op, target) {
  return inEditor(`(${changeDocument})(() => ${FIND_MONACO}, ${JSON.stringify(op)}, ${JSON.stringify(target)})`, { awaitPromise: true });
}

export async function save() {
  return nativeDocument('save');
}

export async function newScript({ type = 'indicator' } = {}) {
  if (!['indicator', 'strategy', 'library'].includes(type)) throw Error('Unknown Pine template.');
  const client = await getClient();
  const run = (js, options) => evaluateOn(client, js, options);
  const active = await run(`(${FIND_MONACO}) !== null`);
  if (!active && !await ensurePineEditorOpen(run, type)) throw Error('Cannot safely open a fresh Pine template.');
  return run(`(${changeDocument})(() => ${FIND_MONACO}, ${JSON.stringify(active ? 'new' : 'verify-new')}, ${JSON.stringify(type)})`, { awaitPromise: true });
}

export async function openScript({ name }) {
  const query = name.trim().toLowerCase();
  if (!query) throw Error('A Pine script name is required.');
  const { scripts } = await listScripts();
  const matches = exact => scripts.filter(s => [s.name, s.title].some(x =>
    x && (exact ? x.toLowerCase() === query : x.toLowerCase().includes(query))));
  const exact = matches(true);
  const found = exact.length ? exact : matches(false);
  if (found.length !== 1) throw Error(found.length ? 'Ambiguous Pine script name.' : 'Pine script not found.');
  if (!found[0].id || found[0].version == null) throw Error('Missing Pine script ID or version.');
  return nativeDocument('open', found[0]);
}

export async function listScripts() {
  const scripts = await evaluateAsync(`
    fetch('https://pine-facade.tradingview.com/pine-facade/list/?filter=saved', { credentials: 'include' })
      .then(async r => {
        if (!r.ok) throw Error('Pine list returned HTTP ' + r.status);
        const data = await r.json();
        if (!Array.isArray(data)) throw Error('Unexpected Pine list response.');
        return data.map(s => ({ id: s.scriptIdPart, name: s.scriptName || s.scriptTitle || 'Untitled',
          title: s.scriptTitle || null, version: s.version ?? null, modified: s.modified || null }));
      })
  `);
  if (!Array.isArray(scripts)) throw Error('Pine list unavailable.');
  return { success: true, scripts, count: scripts.length, source: 'internal_api' };
}

export async function getConsole() {
  const lines = await inEditor(`(() => {
    const m = ${FIND_MONACO};
    const panel = m?.container.closest('.tv-script-widget, [data-name="pine-dialog"], .pine-editor-container, [data-name="pine-editor"], [role="dialog"], [class*="layout__area--bottom"]');
    if (!panel) return null;
    return Array.from(panel.querySelectorAll('table[class*="messages-"] > tbody > tr, [class*="consoleRow"], [class*="consoleLine"], [class^="log-"], [class*=" log-"]'),
      row => row.textContent.trim()).filter(Boolean);
  })()`);
  if (!Array.isArray(lines)) throw Error('Pine console unavailable.');
  const entries = lines.map(message => ({
    timestamp: message.match(/^(?:\d{4}-\d{2}-\d{2}\s+)?\d{1,2}:\d{2}:\d{2}/)?.[0] ?? null,
    type: /error|错误/i.test(message) ? 'error' : /warning|警告/i.test(message) ? 'warning' : /compil|编译/i.test(message) ? 'compile' : 'info',
    message,
  }));
  return { success: true, entries, entry_count: entries.length };
}
