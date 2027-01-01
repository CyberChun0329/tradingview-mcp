import CDP from 'chrome-remote-interface';

let client = null;
let targetInfo = null;
let selectedTargetId = null;
let selectionVersion = 0;
// Overridable via TV_CDP_HOST/TV_CDP_PORT (or CDP_HOST/CDP_PORT) env vars.
// Default is 127.0.0.1, not localhost: on some Windows machines localhost
// resolves to ::1 first, and Electron's --remote-debugging-port only listens on IPv4.
export const CDP_HOST = process.env.TV_CDP_HOST || process.env.CDP_HOST || '127.0.0.1';
export const CDP_PORT = Number(process.env.TV_CDP_PORT || process.env.CDP_PORT) || 9222;
const MAX_RETRIES = 5;
const BASE_DELAY = 500;

// Known direct API paths discovered via live probing (see PROBE_RESULTS.md)
const KNOWN_PATHS = {
  chartApi: 'window.TradingViewApi._activeChartWidgetWV.value()',
  chartWidgetCollection: 'window.TradingViewApi._chartWidgetCollection',
  bottomWidgetBar: 'window.TradingView.bottomWidgetBar',
  replayApi: 'window.TradingViewApi._replayApi',
  alertService: 'window.TradingViewApi._alertService',
  chartApiInstance: 'window.ChartApiInstance',
  mainSeriesBars: 'window.TradingViewApi._activeChartWidgetWV.value()._chartWidget.model().mainSeries().bars()',
  // Phase 1: Strategy data — model().dataSources() → find strategy → .performance().value(), .ordersData(), .reportData()
  strategyStudy: 'chart._chartWidget.model().model().dataSources()',
  // Phase 2: Layouts — getSavedCharts(cb), loadChartFromServer(id)
  layoutManager: 'window.TradingViewApi.getSavedCharts',
  // Phase 5: Symbol search — searchSymbols(query) returns Promise
  symbolSearchApi: 'window.TradingViewApi.searchSymbols',
  // Phase 6: Pine scripts — REST API at pine-facade.tradingview.com/pine-facade/list/?filter=saved
  pineFacadeApi: 'https://pine-facade.tradingview.com/pine-facade',
};

export { KNOWN_PATHS };

/**
 * Sanitize a string for safe interpolation into JavaScript code evaluated via CDP.
 * Uses JSON.stringify to produce a properly escaped JS string literal (with quotes).
 * Prevents injection via quotes, backticks, template literals, or control chars.
 */
export function safeString(str) {
  return JSON.stringify(String(str));
}

/**
 * Validate that a value is a finite number. Throws if NaN, Infinity, or non-numeric.
 * Prevents corrupt values from reaching TradingView APIs that persist to cloud state.
 */
export function requireFinite(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a finite number, got: ${value}`);
  return n;
}

let connecting;

export async function getClient(deps) {
  const version = selectionVersion;
  const cached = client;
  if (cached) {
    try {
      const location = await cached.Runtime.evaluate({ expression: 'location.href', returnByValue: true });
      if (!isChartTarget({ type: 'page', id: selectedTargetId, url: location?.result?.value })) {
        throw Object.assign(new Error('Selected tab is unavailable or no longer a chart.'), { code: 'CDP_NO_CHART' });
      }
      if (cached === client && version === selectionVersion) return cached;
    } catch (err) {
      if (cached === client && version === selectionVersion) {
        client = null;
        targetInfo = null;
        await cached.close().catch(() => {});
        if (err.code === 'CDP_NO_CHART') throw err;
      }
    }
  }
  if (version !== selectionVersion) throw Object.assign(new Error('Tab selection changed.'), { code: 'CDP_SELECTION_CHANGED' });
  if (!connecting || connecting.version !== version) {
    const promise = attach(selectedTargetId, version, deps);
    const entry = { version, promise };
    connecting = entry;
    promise.finally(() => { if (connecting === entry) connecting = null; }).catch(() => {});
  }
  return connecting.promise;
}

export function isChartTarget(target) {
  if (target?.type !== 'page' || !target.id) return false;
  try {
    const url = new URL(target.url);
    return /^https?:$/.test(url.protocol) && /(^|\.)tradingview\.com$/i.test(url.hostname)
      && /^\/chart(?:\/|$)/i.test(url.pathname);
  } catch { return false; }
}

export async function listTargets(port = CDP_PORT) {
  const url = `http://${CDP_HOST}:${port}/json/list`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(2000), redirect: 'error' });
  if (!resp.ok) throw new Error(`CDP target list returned HTTP ${resp.status}`);
  const targets = await resp.json();
  if (!Array.isArray(targets)) throw new Error('Invalid CDP target list');
  return targets;
}

// Explicit selection is recorded before any asynchronous work, including failure.
export async function selectTarget(targetId, expectedVersion) {
  if (expectedVersion !== undefined && expectedVersion !== selectionVersion) {
    throw Object.assign(new Error('Tab selection changed.'), { code: 'CDP_SELECTION_CHANGED' });
  }
  if (!targetId) throw new Error('A target ID is required.');
  selectedTargetId = targetId;
  const version = ++selectionVersion;
  const old = client;
  client = null;
  targetInfo = null;
  if (old) await old.close().catch(() => {});
  return version;
}

export async function connect(targetId = null, deps) {
  const version = targetId === null ? selectionVersion : await selectTarget(targetId);
  return attach(targetId ?? selectedTargetId, version, deps);
}

async function attach(targetId, version, { open = CDP, delay = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    let socket;
    let code = 'CDP_TARGET_LIST';
    try {
      if (version !== selectionVersion) throw Object.assign(new Error('Tab selection changed.'), { code: 'CDP_SELECTION_CHANGED' });
      const targets = await listTargets();
      const target = targetId ? targets.find(t => t.id === targetId && isChartTarget(t)) : targets.find(isChartTarget);
      if (!target) {
        code = 'CDP_NO_CHART';
        throw new Error(targetId ? 'Selected tab is unavailable or no longer a chart.' : 'Open a TradingView chart tab.');
      }
      code = 'CDP_ATTACH';
      socket = await open({ host: CDP_HOST, port: CDP_PORT, target: target.id });
      await socket.Runtime.enable();
      await socket.Page.enable();
      await socket.DOM.enable();
      // Validate the attached page after the handshake without a second target-list request.
      const location = await socket.Runtime.evaluate({ expression: 'location.href', returnByValue: true });
      if (version !== selectionVersion) throw Object.assign(new Error('Tab selection changed.'), { code: 'CDP_SELECTION_CHANGED' });
      if (!isChartTarget({ type: 'page', id: target.id, url: location?.result?.value })) {
        code = 'CDP_NO_CHART';
        throw new Error('Selected tab is unavailable or no longer a chart.');
      }
      if (client && client !== socket) {
        await socket.close().catch(() => {});
        socket = null;
        if (version !== selectionVersion) throw Object.assign(new Error('Tab selection changed.'), { code: 'CDP_SELECTION_CHANGED' });
      } else {
        client = socket;
        targetInfo = target;
        selectedTargetId = target.id;
      }
      return client;
    } catch (err) {
      if (socket && socket !== client) await socket.close().catch(() => {});
      if (err.code === 'CDP_SELECTION_CHANGED' || version !== selectionVersion) {
        throw Object.assign(new Error('Tab selection changed.'), { code: 'CDP_SELECTION_CHANGED' });
      }
      if (attempt < MAX_RETRIES) {
        await delay(BASE_DELAY * 2 ** (attempt - 1));
        continue;
      }
      const reason = err.cause?.code || err.name;
      if (code === 'CDP_TARGET_LIST') {
        if (reason === 'ECONNREFUSED') code = 'CDP_REFUSED';
        if (reason === 'TimeoutError' || reason === 'ETIMEDOUT') code = 'CDP_TIMEOUT';
      }
      const detail = err.cause?.code || err.message;
      throw Object.assign(new Error(`CDP ${CDP_HOST}:${CDP_PORT} failed after ${attempt} attempts: ${detail}`), { code });
    }
  }
}

export async function reconnectTo(targetId, deps, expectedVersion) {
  const version = await selectTarget(targetId, expectedVersion);
  return attach(targetId, version, deps);
}

// Read the current selection without implicitly attaching to the first chart.
export function getSelectedTargetId() {
  return selectedTargetId;
}

export async function getTargetInfo() {
  if (!targetInfo) {
    await getClient();
  }
  return targetInfo;
}

export async function evaluate(expression, opts = {}) {
  return evaluateOn(await getClient(), expression, opts);
}

// A multi-step editor operation must not reconnect to a different chart halfway through.
export async function evaluateOn(c, expression, opts = {}) {
  const result = await c.Runtime.evaluate({
    expression,
    returnByValue: true,
    awaitPromise: opts.awaitPromise ?? false,
    ...opts,
  });
  if (result.exceptionDetails) {
    const msg = result.exceptionDetails.exception?.description
      || result.exceptionDetails.text
      || 'Unknown evaluation error';
    throw new Error(`JS evaluation error: ${msg}`);
  }
  return result.result?.value;
}

export async function evaluateAsync(expression) {
  return evaluate(expression, { awaitPromise: true });
}

export async function disconnect() {
  const old = client;
  client = null;
  targetInfo = null;
  selectedTargetId = null;
  selectionVersion++;
  if (old) await old.close().catch(() => {});
}

// --- Direct API path helpers ---
// Each returns the STRING expression path after verifying it exists.
// Callers use the returned string in their own evaluate() calls.

async function verifyAndReturn(path, name) {
  const exists = await evaluate(`typeof (${path}) !== 'undefined' && (${path}) !== null`);
  if (!exists) {
    throw new Error(`${name} not available at ${path}`);
  }
  return path;
}

export async function getChartApi() {
  return verifyAndReturn(KNOWN_PATHS.chartApi, 'Chart API');
}

export async function getChartCollection() {
  return verifyAndReturn(KNOWN_PATHS.chartWidgetCollection, 'Chart Widget Collection');
}

export async function getBottomBar() {
  return verifyAndReturn(KNOWN_PATHS.bottomWidgetBar, 'Bottom Widget Bar');
}

// Desktop loads the controller on demand. Passive diagnostics must not initialize it.
export async function getReplayApi(read = evaluateAsync) {
  const ready = await read(`(async () => {
    const tv = window.TradingViewApi;
    if (tv && tv._replayApi == null && typeof tv.replayApi === 'function') await tv.replayApi();
    const replay = tv?._replayApi;
    return typeof replay?.isReplayAvailable === 'function' && typeof replay?.isReplayStarted === 'function';
  })()`);
  if (!ready) throw new Error('Replay API not available on this chart.');
  return KNOWN_PATHS.replayApi;
}

export async function getMainSeriesBars() {
  return verifyAndReturn(KNOWN_PATHS.mainSeriesBars, 'Main Series Bars');
}
