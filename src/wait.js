import { evaluate } from './connection.js';

const DEFAULT_TIMEOUT = 10000;
const POLL_INTERVAL = 200;

// Use the selected chart's own data. A header or spinner on another pane
// cannot establish that the requested series has loaded.
export const CHART_STATE = `(() => {
  const api = window.TradingViewApi;
  const chart = api._activeChartWidgetWV.value();
  const panes = api._chartWidgetCollection?.getAll?.() || [];
  let symbol = chart.symbol();
  if (symbol && !symbol.includes(':')) {
    const exchange = chart.symbolExt?.()?.exchange;
    if (exchange) symbol = exchange + ':' + symbol;
  }
  const series = chart._chartWidget?.model?.()?.mainSeries?.();
  const last = series?.bars?.()?.lastIndex?.();
  const resolution = chart.resolution();
  const paneId = chart._chartWidget?.id?.();
  const ready = Number.isFinite(last) && series.isLoading?.() === false && series.isCompleted?.() === true &&
    series.symbolInfo?.()?.full_name === symbol && series.interval?.() === resolution;
  return { symbol, resolution, pane: panes.indexOf(chart._chartWidget), paneId, panes: panes.length, ready };
})()`;

export function matchesChart(state, symbol, timeframe) {
  const normalize = v => String(v).toUpperCase().replace(/^1([DWM])$/, '$1');
  const actual = state?.symbol?.toUpperCase();
  const wanted = symbol?.toUpperCase();
  return Boolean(actual && state.resolution &&
    (!wanted || actual === wanted || (!wanted.includes(':') && actual.split(':').pop() === wanted)) &&
    (!timeframe || normalize(state.resolution) === normalize(timeframe)));
}

export async function waitForChartReady(...args) {
  return Boolean(await waitForSeries(...args));
}

export async function waitForSeries(symbol, timeframe, timeout = DEFAULT_TIMEOUT, read = evaluate, paneId) {
  const start = Date.now();
  let previous;
  while (Date.now() - start < timeout) {
    const state = await read(CHART_STATE);
    if (paneId != null && state?.paneId !== paneId) throw new Error('Active pane changed.');
    const matched = state?.ready && matchesChart(state, symbol, timeframe);
    if (matched && previous && state.symbol === previous.symbol &&
        state.resolution === previous.resolution && state.paneId === previous.paneId) return state;
    previous = matched ? state : null;
    await new Promise(r => setTimeout(r, POLL_INTERVAL));
  }
  return false;
}

/**
 * Wait for the chart to finish (re)rendering — used before screenshots so a
 * capture right after chart_set_symbol / chart_set_timeframe doesn't grab a
 * stale frame (issue #144). Waits for any loading spinner to clear, then for
 * the symbol/resolution/canvas signature to hold stable across 3 polls.
 */
export async function waitForChartRender(timeout = 5000, read = evaluate, paneId) {
  const start = Date.now();
  let lastSignature = null;
  let stableCount = 0;

  while (Date.now() - start < timeout) {
    const state = await read(`
      (function() {
        var widget = window.TradingViewApi._activeChartWidgetWV.value()._chartWidget;
        var expected = ${JSON.stringify(paneId ?? null)};
        if (expected != null && widget.id() !== expected) throw new Error('Active pane changed.');
        var root = widget?._mainDiv || document;
        var canvas = root.querySelector('[data-name="pane-canvas"] canvas')
          || root.querySelector('[data-name="pane-canvas"]')
          || root.querySelector('canvas');
        var rect = canvas ? canvas.getBoundingClientRect() : null;
        var symbol = '', resolution = '';
        try {
          var chart = window.TradingViewApi._activeChartWidgetWV.value();
          symbol = chart.symbol();
          resolution = chart.resolution();
        } catch(e) {}
        var spinner = document.querySelector('[class*="loader"]')
          || document.querySelector('[class*="loading"]')
          || document.querySelector('[data-name="loading"]');
        return {
          symbol: symbol,
          resolution: resolution,
          isLoading: !!(spinner && spinner.offsetParent !== null),
          canvasWidth: rect ? Math.round(rect.width) : 0,
          canvasHeight: rect ? Math.round(rect.height) : 0
        };
      })()
    `);

    if (!state || state.isLoading || !state.canvasWidth || !state.canvasHeight) {
      stableCount = 0;
      await new Promise(r => setTimeout(r, POLL_INTERVAL));
      continue;
    }

    const signature = [state.symbol, state.resolution, state.canvasWidth, state.canvasHeight].join('|');
    if (signature === lastSignature) stableCount++;
    else { stableCount = 0; lastSignature = signature; }

    if (stableCount >= 3) return true;
    await new Promise(r => setTimeout(r, POLL_INTERVAL));
  }

  return false;
}
