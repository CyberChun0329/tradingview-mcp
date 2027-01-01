/**
 * Core tab management logic.
 *
 * TradingView Desktop's tab bar lives in a separate Electron shell window
 * (app/window/index.html), not in the chart pages themselves. CDP-level
 * activation (/json/activate) and synthesized Ctrl+T/Ctrl+W key events do
 * not drive it (Electron accelerators don't fire from CDP input), so tab
 * switching, creation and closing use the shell window's DOM. Closing the CDP
 * target directly can leave an empty tab behind in Desktop 4.
 * (Shell approach from issue #155 and PR #163, verified on Desktop 3.1.0.)
 */
import CDP from 'chrome-remote-interface';
import { serializeChart } from './chart-session.js';
import { reconnectTo, selectTarget, getSelectedTargetId, isChartTarget, listTargets, CDP_HOST, CDP_PORT } from '../connection.js';

function isLanding(t) {
  return t.type === 'page' && t.id && /^file:\/\//i.test(t.url || '') &&
    (/\/new-tab\/index\.html(?:[?#]|$)/i.test(t.url) || t.title === 'New tab' || t.title === '新标签页');
}

/**
 * List all open chart tabs (CDP page targets).
 */
export async function list() {
  const targets = await listTargets();

  // Chart tabs plus new-tab landing pages (layout picker), so every tab in the
  // top bar is listable and switchable.
  const tabs = targets
    .filter(t => isChartTarget(t) || isLanding(t))
    .map((t, i) => ({
      index: i,
      id: t.id,
      title: (t.title || '').replace(/^Live stock.*charts on /, ''),
      url: t.url,
      chart_id: (t.url || '').match(/\/chart\/([^/?]+)/)?.[1] || null,
      is_chart: isChartTarget(t),
    }));

  return { success: true, tab_count: tabs.length, tabs };
}

/**
 * Run fn with a CDP client attached to the Electron shell window that owns
 * the tab bar. There can be several app/window/index.html targets; the shell
 * is the one whose DOM actually contains `.tabs-container .tab`.
 */
async function withShell(fn) {
  const targets = await listTargets();
  const candidates = targets.filter(t => t.type === 'page' && /\/window\/index\.html/i.test(t.url || ''));

  // Without a reliable target-to-window mapping, selecting the first shell
  // could mutate a different window. Treat an inaccessible shell as ambiguous.
  if (candidates.length !== 1) {
    throw new Error('Cannot identify a unique TradingView shell window.');
  }
  const c = await CDP({ host: CDP_HOST, port: CDP_PORT, target: candidates[0].id });
  try {
    const probe = await c.Runtime.evaluate({
      expression: `!!document.querySelector('.tabs-container .tab')`, returnByValue: true,
    });
    if (probe.exceptionDetails || probe.result?.value !== true) {
      throw new Error('TradingView shell tab bar is unavailable.');
    }
    return await fn(async (expression) => {
      const response = await c.Runtime.evaluate({ expression, returnByValue: true });
      if (response.exceptionDetails) throw new Error('Shell evaluation failed.');
      return response.result?.value;
    });
  } finally {
    await c.close().catch(() => {});
  }
}

/** Check whether a CDP page target is the visible one. */
async function isTargetVisible(targetId) {
  let c = null;
  try {
    c = await CDP({ host: CDP_HOST, port: CDP_PORT, target: targetId });
    const { result } = await c.Runtime.evaluate({ expression: 'document.visibilityState', returnByValue: true });
    return result?.value === 'visible';
  } catch {
    return false;
  } finally {
    try { if (c) await c.close(); } catch { /* already gone */ }
  }
}

/** Run fn with an eval helper attached to a specific target. */
async function withTarget(targetId, fn) {
  let c = null;
  try {
    c = await CDP({ host: CDP_HOST, port: CDP_PORT, target: targetId });
    return await fn(async (expression) => {
      const response = await c.Runtime.evaluate({ expression, returnByValue: true });
      if (response.exceptionDetails) throw new Error('Target evaluation failed.');
      return response.result?.value;
    });
  } finally {
    try { if (c) await c.close(); } catch { /* already gone */ }
  }
}

/**
 * Open a new chart tab by clicking the shell window's new-tab button.
 * With `layout`, also picks from the landing page's layout list:
 *   layout: 'new'    -> click "Create new layout" (blank chart, saved as Unnamed)
 *   layout: '<name>' -> open the saved layout whose title contains <name>
 * Always opens a new landing tab and verifies its target before using it.
 */
export function newTab(options = {}) {
  return serializeChart(() => openTab(options));
}

async function openTab({ layout, name }) {
  if (layout !== undefined && !String(layout).trim()) throw new Error('Layout name must not be empty.');
  const beforeTargets = await listTargets();
  const previousIds = new Set(beforeTargets.map(t => t.id));
  const shellCounts = await withShell(async (evalIn) => {
    const before = await evalIn(`document.querySelectorAll('.tabs-container .tab').length`);
    const clicked = await evalIn(`
      (function() {
        var buttons = document.querySelectorAll('button.create-new-tab-button, button[aria-label="New tab"]');
        if (buttons.length !== 1) return false;
        buttons[0].click();
        return true;
      })()
    `);
    if (!clicked) throw new Error('A unique new-tab button was not found.');
    const selectionVersion = await selectTarget('__new_tab_requires_selection__');
    await new Promise(r => setTimeout(r, 1500));
    const after = await evalIn(`document.querySelectorAll('.tabs-container .tab').length`);
    return { before, after, selectionVersion };
  });
  const newLandings = (await listTargets()).filter(t =>
    isLanding(t) && !previousIds.has(t.id));
  if (shellCounts.after !== shellCounts.before + 1 || newLandings.length !== 1 || !await isTargetVisible(newLandings[0].id)) {
    throw new Error('Could not verify the newly opened landing tab.');
  }
  const landing = newLandings[0];
  const landingVersion = await selectTarget(landing.id, shellCounts.selectionVersion);
  if (!layout) {
    const state = await list();
    return {
      ...state,
      success: true,
      action: 'new_tab_opened',
      note: 'The new tab is on the layout picker.',
    };
  }

  // Snapshot existing chart targets so we can spot the one the pick creates.
  const chartIdsBefore = new Set(
    (await listTargets())
      .filter(isChartTarget)
      .map(t => t.id)
  );

  const wantNew = String(layout).trim().toLowerCase() === 'new';
  const layoutName = name || 'New layout';
  const picked = await withTarget(landing.id, async (evalIn) => {
    if (wantNew) {
      // "Create new layout" opens a naming dialog; the Create button stays
      // disabled until the name input is filled (React controlled input, so
      // the native value setter + input event are required).
      const opened = await evalIn(`(function(){ var b = document.querySelectorAll('.create-new-layout-button'); if (b.length !== 1) return false; b[0].click(); return true; })()`);
      if (!opened) throw new Error('A unique create-layout button was not found.');
      await new Promise(r => setTimeout(r, 700));
      const filled = await evalIn(`
        (function() {
          // The dialog's name field (not the landing page's Search box).
          var inputs = document.querySelectorAll('input[placeholder="My layout"]');
          if (inputs.length !== 1) return 'no-unique-dialog-input';
          var inp = inputs[0];
          var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(inp, ${JSON.stringify(name || 'New layout')});
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          return 'filled';
        })()
      `);
      if (filled !== 'filled') throw new Error(`Create-layout dialog did not open as expected (${filled}).`);
      await new Promise(r => setTimeout(r, 400));
      const created = await evalIn(`
        (function() {
          var input = document.querySelector('input[placeholder="My layout"]');
          var scope = input && input.closest('[class*="dialog"], [role="dialog"]');
          if (!scope) return false;
          var buttons = Array.from(scope.querySelectorAll('button')).filter(b => (b.textContent || '').trim().toLowerCase() === 'create' && !b.disabled);
          if (buttons.length !== 1) return false;
          buttons[0].click();
          return true;
        })()
      `);
      if (!created) throw new Error('Create button not found or still disabled in the layout dialog.');
      return layoutName;
    }
    const clickByTitle = `
      (function() {
        var q = ${JSON.stringify(String(layout).toLowerCase())};
        var items = document.querySelectorAll('.layout-list-item');
        var matches = Array.from(items).filter(function(item) {
          var t = item.querySelector('.layout-list-item-title');
          return t && t.textContent.trim().toLowerCase().indexOf(q) !== -1;
        });
        if (matches.length > 1) return { ambiguous: true };
        if (matches.length === 0) return null;
        var title = matches[0].querySelector('.layout-list-item-title').textContent.trim();
        matches[0].click();
        return title;
      })()
    `;
    // Expand before matching so a recent match cannot hide another match.
    const expanded = await evalIn(`(function(){ var b = document.querySelectorAll('.layout-list-expand-button'); if (b.length !== 1) return false; b[0].click(); return true; })()`);
    if (!expanded) throw new Error('Cannot verify the full layout list.');
    await new Promise(r => setTimeout(r, 800));
    const foundTitle = await evalIn(clickByTitle);
    if (foundTitle?.ambiguous) throw new Error('Layout name matches multiple layouts.');
    return foundTitle;
  });

  if (!picked) throw new Error(`Layout matching "${layout}" not found in the layout list.`);

  // The chart loads under a NEW CDP target: the file:// landing -> https://
  // chart navigation swaps renderer processes, so the target id changes.
  // Wait for a chart target that wasn't there before the pick.
  let chartTarget = null;
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 500));
    const targets = await listTargets();
    const candidates = targets.filter(x => isChartTarget(x) && (!chartIdsBefore.has(x.id) || x.id === landing.id));
    if (candidates.length > 1) throw new Error('Multiple new chart targets appeared; select the intended tab explicitly.');
    chartTarget = candidates[0] || null;
    if (chartTarget && await isTargetVisible(chartTarget.id)) break;
    chartTarget = null;
  }
  if (!chartTarget) throw new Error(`Picked "${picked}" but no new chart target appeared.`);

  // Give the chart a moment to boot, then follow it.
  await new Promise(r => setTimeout(r, 2000));
  await reconnectTo(chartTarget.id, undefined, landingVersion);
  return {
    success: true,
    action: wantNew ? 'new_layout_created' : 'layout_opened_in_new_tab',
    layout: picked,
    chart_id: chartTarget.url.match(/\/chart\/([^/?]+)/)?.[1] || null,
  };
}

/**
 * Pin the active shell tab across the final chart visibility check.
 */
export function closeTab() {
  return serializeChart(closeActiveTab);
}

async function closeActiveTab() {
  const selected = getSelectedTargetId();
  const pages = (await listTargets()).filter(t => isChartTarget(t) || isLanding(t));
  const visible = [];
  for (const page of pages) {
    // An inaccessible target is unknown, not evidence that it is hidden.
    const state = await withTarget(page.id, evalIn => evalIn('document.visibilityState'));
    if (state !== 'visible' && state !== 'hidden') throw new Error('Cannot verify tab visibility.');
    if (state === 'visible') visible.push(page.id);
  }
  if (visible.length !== 1 || (selected && selected !== visible[0])) {
    throw new Error('Cannot verify that the active tab is the selected target.');
  }
  const target = visible[0];
  const result = await withShell(async (evalIn) => {
    const before = await evalIn(`document.querySelectorAll('.tabs-container .tab').length`);
    if (!Number.isInteger(before) || before <= 1) throw new Error('Cannot close the last tab.');
    const tabId = await evalIn(`document.querySelector('.tabs-container .tab.active')?.id`);
    if (!tabId) throw new Error('Active tab has no stable ID.');
    if (getSelectedTargetId() !== selected || !(await isTargetVisible(target))) {
      throw new Error('Tab selection or visibility changed.');
    }
    // Compare the original shell ID and click in the same event turn.
    const clicked = await evalIn(`(() => {
      const active = document.querySelectorAll('.tabs-container .tab.active');
      if (active.length !== 1 || active[0].id !== ${JSON.stringify(tabId)} ||
          document.querySelectorAll('.tabs-container .tab').length !== ${before}) return false;
      const buttons = active[0].querySelectorAll('[class*="close"] button, button[class*="close"]');
      if (buttons.length !== 1) return false;
      buttons[0].click();
      return true;
    })()`);
    if (!clicked) throw new Error('Active tab changed or close control unavailable.');
    await selectTarget('__closed_tab_requires_selection__');
    await new Promise(r => setTimeout(r, 1000));
    const after = await evalIn(`document.querySelectorAll('.tabs-container .tab').length`);
    return { before, after };
  });
  const remains = (await listTargets()).some(t => t.id === target);
  if (result.after !== result.before - 1 || remains) throw new Error('Could not verify that the selected tab closed.');
  return { success: true, action: 'tab_closed', tabs_before: result.before, tabs_after: result.after,
    note: 'Use tab_switch to select a tab before further chart operations.' };
}

/**
 * Switch to a chart tab by index (from tab_list). Clicks the corresponding
 * tab in the shell window so the switch is visible, verifies the desired
 * chart target actually became visible, then re-attaches the CDP client so
 * subsequent reads follow it.
 */
export function switchTab(options) {
  return serializeChart(() => selectTab(options));
}

async function selectTab({ index, tab_id }) {
  if ((index === undefined) === (tab_id === undefined)) throw new Error('Provide exactly one of index or tab_id.');
  const tabs = await list();
  const idx = tab_id === undefined ? Number(index) : tabs.tabs.findIndex(t => t.id === tab_id);

  if (!Number.isInteger(idx) || idx < 0 || idx >= tabs.tab_count) {
    if (tab_id !== undefined) throw new Error('Tab ID not found. Refresh tab_list and select a current ID.');
    throw new Error(`Tab index ${idx} out of range (have ${tabs.tab_count} tabs)`);
  }

  const target = tabs.tabs[idx];
  await withShell(async () => {}); // Refuse ambiguous window ownership even if the target appears visible.
  const selectionVersion = await selectTarget('__switch_pending__');

  if (!(await isTargetVisible(target.id))) {
    const clicked = await withShell(async (evalIn) => {
      const count = await evalIn(`document.querySelectorAll('.tabs-container .tab').length`);
      // Try the same ordinal first (shell order usually matches), then the rest.
      const order = [...new Set([Math.min(idx, count - 1), ...Array.from({ length: count }, (_, k) => k)])];
      for (const k of order) {
        await evalIn(`document.querySelectorAll('.tabs-container .tab')[${k}].click()`);
        await new Promise(r => setTimeout(r, 400));
        if (await isTargetVisible(target.id)) return k;
      }
      return null;
    });
    if (clicked === null) {
      throw new Error(`Clicked through all shell tabs but chart ${target.chart_id} never became visible.`);
    }
  }

  // Landing pages are selectable but cannot serve chart operations.
  if (!target.is_chart) {
    await selectTarget(target.id, selectionVersion);
    return { success: true, action: 'switched', index: idx, tab_id: target.id, chart_id: null, visually_switched: true };
  }

  // Re-attach the cached CDP client so subsequent reads follow the switch.
  try {
    await reconnectTo(target.id, undefined, selectionVersion);
  } catch (e) {
    throw new Error(`Tab is visible but failed to re-attach CDP to it: ${e.message}`);
  }

  return { success: true, action: 'switched', index: idx, tab_id: target.id, chart_id: target.chart_id, visually_switched: true };
}
