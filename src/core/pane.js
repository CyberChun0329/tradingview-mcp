/**
 * Core pane/layout management logic.
 * Controls multi-chart layouts (split panes) in TradingView.
 */
import { evaluate, evaluateAsync, safeString } from '../connection.js';
import { chartSession, serializeChart } from './chart-session.js';
import { waitForSeries } from '../wait.js';

const CWC = 'window.TradingViewApi._chartWidgetCollection';

const LAYOUT_NAMES = {
  's': '1 chart',
  '2h': '2 horizontal',
  '2v': '2 vertical',
  '2-1': '2 top, 1 bottom',
  '1-2': '1 top, 2 bottom',
  '3h': '3 horizontal',
  '3v': '3 vertical',
  '3s': '3 custom',
  '4': '2x2 grid',
  '4h': '4 horizontal',
  '4v': '4 vertical',
  '4s': '4 custom',
  '6': '6 charts',
  '8': '8 charts',
  '10': '10 charts',
  '12': '12 charts',
  '14': '14 charts',
  '16': '16 charts',
};

/**
 * List all panes in the current layout with their symbols and index.
 */
export async function list() {
  const result = await evaluate(`
    (function() {
      var cwc = ${CWC};
      var layoutType = cwc._layoutType;
      if (typeof layoutType === 'object' && layoutType && typeof layoutType.value === 'function') layoutType = layoutType.value();
      var count = cwc.inlineChartsCount;
      if (typeof count === 'object' && count && typeof count.value === 'function') count = count.value();

      var all = cwc.getAll();
      var panes = [];
      for (var i = 0; i < all.length; i++) {
        try {
          var c = all[i];
          var model = c.model ? c.model() : null;
          var mainSeries = model ? model.mainSeries() : null;
          var sym = mainSeries ? mainSeries.symbol() : 'unknown';
          var res = mainSeries ? mainSeries.interval() : null;
          panes.push({ index: i, symbol: sym, resolution: res || null });
        } catch(e) { panes.push({ index: i, error: e.message }); }
      }

      // Check which pane is active
      var activeChart = window.TradingViewApi._activeChartWidgetWV.value();
      var activeIndex = null;
      for (var j = 0; j < all.length; j++) {
        try {
          if (all[j].model && activeChart._chartWidget && all[j] === activeChart._chartWidget) { activeIndex = j; break; }
        } catch(e) {}
      }

      return { layout: layoutType, chart_count: count, active_index: activeIndex, panes: panes };
    })()
  `);

  return {
    success: true,
    layout: result.layout,
    layout_name: LAYOUT_NAMES[result.layout] || result.layout,
    chart_count: result.chart_count,
    active_index: result.active_index,
    panes: result.panes,
  };
}

/**
 * Set the chart layout grid.
 * @param {string} layout - Layout code: s, 2h, 2v, 2-1, 1-2, 3h, 3v, 4, 6, 8, etc.
 */
export async function setLayout({ layout }) {
  return serializeChart(() => applyLayout(layout));
}

async function applyLayout(layout) {
  const code = layout.toLowerCase().replace(/\s+/g, '');

  // Map friendly names to codes
  const aliases = {
    'single': 's', '1': 's', '1x1': 's',
    '2x1': '2h', '1x2': '2v',
    '2x2': '4', 'grid': '4', 'quad': '4',
    '3x1': '3h', '1x3': '3v',
  };
  const resolved = aliases[code] || code;

  if (!LAYOUT_NAMES[resolved]) {
    const available = Object.entries(LAYOUT_NAMES).map(([k, v]) => `  ${k} — ${v}`).join('\n');
    throw new Error(`Unknown layout "${layout}". Available layouts:\n${available}`);
  }

  await evaluateAsync(`${CWC}.setLayout(${safeString(resolved)})`);
  await new Promise(r => setTimeout(r, 500));

  const state = await list();
  if (state.layout !== resolved) throw new Error(`Layout ${resolved} could not be verified.`);
  return {
    success: true,
    layout: resolved,
    layout_name: LAYOUT_NAMES[resolved],
    chart_count: state.chart_count,
    panes: state.panes,
  };
}

async function focusPane(session, from, index, expectedId) {
  if (!Number.isInteger(index) || index < 0 || index >= from.panes) throw new Error('Pane index out of range.');
  if (from.pane === index) return from;
  const selectedId = await session.guarded(from, `(() => {
    const pane = ${CWC}.getAll()[${index}];
    const id = pane.id();
    const expected = ${JSON.stringify(expectedId ?? null)};
    if (expected != null && id !== expected) throw new Error('Original pane moved.');
    pane._mainDiv.click();
    return id;
  })()`);
  for (let i = 0; i < 10; i++) {
    const now = await session.snapshot();
    if (now.panes !== from.panes) break;
    if (now.pane === index && now.paneId === selectedId) return now;
    if (now.pane !== from.pane) break;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error('Could not verify pane focus.');
}

export async function focus({ index }) {
  return serializeChart(async () => {
    const session = await chartSession();
    const state = await focusPane(session, await session.snapshot(), Number(index));
    return { success: true, focused_index: state.pane, total_panes: state.panes };
  });
}

// Only focus is temporary. The requested symbol change on the target pane persists.
export async function setSymbol({ index, symbol }) {
  if (!symbol?.trim()) throw new Error('A non-empty symbol is required.');
  return serializeChart(async () => {
    const session = await chartSession();
    const before = await session.snapshot();
    const idx = Number(index);
    const result = { success: false, index: idx, symbol, restore: { before: before.pane } };
    let target;
    try {
      target = await focusPane(session, before, idx);
      await session.guarded(target, `chart.setSymbol(${safeString(symbol)}, {})`);
      const verified = await waitForSeries(symbol, target.resolution, undefined, session.read, target.paneId);
      if (!verified) throw new Error('Pane symbol not verified.');
      target = verified;
      result.success = true;
    } catch (err) {
      result.code = 'CHART_PANE_FAILED';
      result.error = err.message;
    } finally {
      try {
        const now = await session.snapshot();
        if (before.panes !== now.panes || (now.pane !== idx && now.pane !== before.pane)) {
          throw new Error('Pane selection changed during operation.');
        }
        if (now.pane !== before.pane && (!target || target.paneId !== now.paneId ||
            now.resolution !== target.resolution || now.symbol !== target.symbol)) {
          throw new Error('Target pane changed during operation.');
        }
        const restored = await focusPane(session, now, before.pane, before.paneId);
        if (restored.paneId !== before.paneId) throw new Error('Original pane identity changed.');
        result.restore.after = restored.pane;
        result.restore.status = now.pane === before.pane ? 'unchanged' : 'restored';
      } catch (err) {
        result.success = false;
        result.code = 'CHART_RESTORE_FAILED';
        result.error ||= err.message;
        result.restore.status = 'failed';
        result.restore.error = err.message;
        result.restore.after = (await session.snapshot().catch(() => null))?.pane ?? null;
      }
    }
    return result;
  });
}
