/**
 * Core indicator settings logic.
 */
import { evaluate, safeString } from '../connection.js';
import { chartSession, serializeChart } from './chart-session.js';

const CHART_API = 'window.TradingViewApi._activeChartWidgetWV.value()';
const DIALOG = '[data-name="indicators-dialog"]';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// Read result rows out of the open Indicators dialog. The results pane is a
// VIRTUALIZED list of absolutely-positioned rows: section headers contain an
// <h3> (title-case: "My scripts", "Technicals", …), result rows don't. Rows
// are read by that stable structure, NOT the hashed class names
// (container-HtNLE8A5, …) which change on every TradingView build. Titles are
// read from the row's whole textContent (search highlighting fragments the
// text into multiple <span>s, so leaf-node matching would break).
const READ_RESULTS_JS = `
  (function() {
    var dlg = document.querySelector('${DIALOG}');
    if (!dlg) return { open: false };
    var scroll = dlg.querySelector('[class*="scroll"]') || dlg;
    var rows = scroll.querySelectorAll('[class*="container"]');
    var results = [], section = null;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var h3 = r.querySelector('h3');
      if (h3 && r.contains(h3) && h3.parentElement === r) { section = (h3.textContent || '').trim(); continue; }
      var titleEl = r.querySelector('[class*="title"]');
      if (!titleEl) continue;
      var title = (titleEl.textContent || '').trim();
      if (!title) continue;
      results.push({ title: title, section: section });
    }
    return { open: true, results: results };
  })()
`;

async function openDialog(read) {
  const opened = await read(`
    (function() {
      if (document.querySelector('${DIALOG}')) return 'already';
      var btn = document.querySelector('#header-toolbar-indicators [data-name="open-indicators-dialog"]')
        || document.querySelector('[data-name="open-indicators-dialog"]');
      if (!btn) return 'no-button';
      btn.click();
      return 'clicked';
    })()
  `);
  if (opened === 'already') throw new Error('An Indicators dialog is already in use.');
  if (opened === 'no-button') throw new Error('Indicators toolbar button not found.');
}

async function typeQuery(query, read) {
  for (let i = 0; i < 20; i++) {
    await delay(200);
    if (await read(`!!document.querySelector('${DIALOG} input')`)) break;
  }
  const typed = await read(`
    (function() {
      var inp = document.querySelector('${DIALOG} input');
      if (!inp) return false;
      inp.focus();
      var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inp, ${safeString(query)});
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  if (!typed) throw new Error('Indicators dialog did not open.');
  await delay(1200);
  // Desktop suspends virtualized result rows in an occluded window.
  if (await read(`document.hidden && !document.querySelector('${DIALOG} [class*="scroll"] [class*="title"]')`)) {
    throw new Error('Indicator results are unavailable. Bring TradingView to the foreground.');
  }
}

async function closeDialog(read) {
  await read(`
    (function() {
      var dlg = document.querySelector('${DIALOG}');
      if (!dlg) return;
      var close = dlg.querySelector('[data-name="close"], [class*="close"] button, button[class*="close"]');
      if (close) { close.click(); return; }
    })()
  `);
  await delay(300);
}

async function withSearch(query, action) {
  if (!query || !String(query).trim()) throw new Error('query is required.');
  return serializeChart(async () => {
    const session = await chartSession();
    const state = await session.snapshot();
    const read = expr => session.guarded(state, expr);
    await openDialog(read);
    try {
      await typeQuery(query, read);
      return await action(read);
    } finally {
      await closeDialog(session.read);
    }
  });
}

/**
 * Search TradingView's Indicators dialog — covers built-ins, strategies,
 * community/public scripts, and your saved scripts (everything the manual
 * search box returns).
 */
export async function searchStudies({ query, limit } = {}) {
  const cap = limit || 25;
  const res = await withSearch(query, read => read(READ_RESULTS_JS));
  if (!res || !res.open) throw new Error('Indicators dialog closed unexpectedly during search.');
  const results = (res.results || []).map(({ title, section }) => ({ title, section })).slice(0, cap);
  return { success: true, query, count: results.length, results };
}

/**
 * Search then add a study by clicking its result row. `match` (default =
 * query) is matched case-insensitively against result titles; the first
 * matching row is added. Verifies a new study landed on the chart.
 */
export async function addStudyFromSearch({ query, match, section } = {}) {
  const want = String(match || query).trim();
  return withSearch(query, async read => {
    const before = await read('chart.getAllStudies().map(s => s.id)');
    const clicked = await read(`
      (function() {
        var dlg = document.querySelector('${DIALOG}');
        if (!dlg) return { error: 'dialog closed' };
        var scroll = dlg.querySelector('[class*="scroll"]') || dlg;
        var want = ${safeString(want.toLowerCase())};
        var wantSection = ${section ? safeString(String(section).toLowerCase()) : 'null'};
        var rows = scroll.querySelectorAll('[class*="container"]');
        var section = null, exact = null, contains = null;
        for (var i = 0; i < rows.length; i++) {
          var r = rows[i];
          var h3 = r.querySelector('h3');
          if (h3 && h3.parentElement === r) { section = (h3.textContent || '').trim().toLowerCase(); continue; }
          if (wantSection && section !== wantSection) continue;
          var titleEl = r.querySelector('[class*="title"]');
          if (!titleEl) continue;
          var t = (titleEl.textContent || '').trim();
          var tl = t.toLowerCase();
          if (tl === want && !exact) exact = { row: r, title: t, section: section };
          if (tl.indexOf(want) !== -1 && !contains) contains = { row: r, title: t, section: section };
        }
        var pick = exact || contains;
        if (!pick) return { error: 'No result matching "' + want + '" found.' };
        pick.row.click();
        return { clicked: pick.title, section: pick.section };
      })()
    `);

    if (clicked?.error) throw new Error(clicked.error);

    await delay(1500);
    const after = await read('chart.getAllStudies().map(s => s.id)');
    const added = after.filter(id => !before.includes(id));

    return {
      success: added.length === 1,
      added_from_search: clicked?.clicked || null,
      section: clicked?.section || null,
      entity_id: added.length === 1 ? added[0] : null,
      added_count: added.length,
    };
  });
}

export async function setInputs({ entity_id, inputs: inputsRaw, _deps }) {
  const read = _deps?.evaluate || evaluate;
  const inputs = inputsRaw ? (typeof inputsRaw === 'string' ? JSON.parse(inputsRaw) : inputsRaw) : undefined;
  if (!entity_id) throw new Error('entity_id is required. Use chart_get_state to find study IDs.');
  if (!inputs || typeof inputs !== 'object' || Object.keys(inputs).length === 0) {
    throw new Error('inputs must be a non-empty object, e.g. { length: 50 }');
  }

  const inputsJson = JSON.stringify(inputs);

  const result = await read(`
    (function() {
      var chart = ${CHART_API};
      var study = chart.getStudyById(${safeString(entity_id)});
      if (!study) return { error: 'Study not found: ' + ${safeString(entity_id)} };
      var currentInputs = study.getInputValues().map(function(input) { return Object.assign({}, input); });
      var overrides = ${inputsJson};
      var updatedKeys = {};
      for (var i = 0; i < currentInputs.length; i++) {
        if (Object.hasOwn(overrides, currentInputs[i].id)) {
          currentInputs[i].value = overrides[currentInputs[i].id];
          updatedKeys[currentInputs[i].id] = overrides[currentInputs[i].id];
        }
      }
      if (Object.keys(updatedKeys).length) study.setInputValues(currentInputs);
      var after = study.getInputValues(), confirmed = {};
      for (var j = 0; j < after.length; j++) if (Object.prototype.hasOwnProperty.call(updatedKeys, after[j].id)) confirmed[after[j].id] = after[j].value;
      return { updated_inputs: confirmed };
    })()
  `);

  if (result && result.error) throw new Error(result.error);
  const confirmed = result?.updated_inputs || {};
  const success = Object.keys(inputs).every(k => Object.prototype.hasOwnProperty.call(confirmed, k) && JSON.stringify(confirmed[k]) === JSON.stringify(inputs[k]));
  return { success, entity_id, updated_inputs: confirmed, ...(!success && { error: 'Some requested inputs could not be verified.' }) };
}

export async function toggleVisibility({ entity_id, visible, _deps }) {
  const read = _deps?.evaluate || evaluate;
  if (!entity_id) throw new Error('entity_id is required. Use chart_get_state to find study IDs.');
  if (typeof visible !== 'boolean') throw new Error('visible must be a boolean (true or false)');

  const result = await read(`
    (function() {
      var chart = ${CHART_API};
      var study = chart.getStudyById(${safeString(entity_id)});
      if (!study) return { error: 'Study not found: ' + ${safeString(entity_id)} };
      study.setVisible(${visible});
      var actualVisible = study.isVisible();
      return { visible: actualVisible };
    })()
  `);

  if (result && result.error) throw new Error(result.error);
  return { success: result?.visible === visible, entity_id, visible: result?.visible, ...(result?.visible !== visible && { error: 'Visibility change could not be verified.' }) };
}
