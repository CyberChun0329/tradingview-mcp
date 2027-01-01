/**
 * Core chart control logic.
 */
import { evaluate as _evaluate, safeString, requireFinite } from '../connection.js';
import { chartSession, serializeChart } from './chart-session.js';
import { waitForChartReady as _waitForChartReady } from '../wait.js';

const CHART_API = 'window.TradingViewApi._activeChartWidgetWV.value()';

function _resolve(deps) {
  return {
    evaluate: deps?.evaluate || _evaluate,
  };
}

export async function getState({ _deps } = {}) {
  const { evaluate } = _resolve(_deps);
  const state = await evaluate(`
    (function() {
      var chart = ${CHART_API};
      var studies = chart.getAllStudies().map(function(s) {
        return { id: s.id, name: s.name || s.title || 'unknown' };
      });
      return {
        symbol: chart.symbol(),
        resolution: chart.resolution(),
        chartType: chart.chartType(),
        studies: studies,
      };
    })()
  `);
  return { success: true, ...state };
}

function changeSeries(fields, deps) {
  const { symbol, timeframe } = fields;
  const value = symbol ?? timeframe;
  if (value == null || !String(value).trim()) throw new Error('A non-empty symbol or timeframe is required.');
  return serializeChart(async () => {
    const session = await (deps?.chartSession || chartSession)();
    const before = await session.snapshot();
    const method = symbol != null ? 'setSymbol' : 'setResolution';
    await session.guarded(before, `chart.${method}(${safeString(value)}, {})`);
    const wait = deps?.waitForChartReady || _waitForChartReady;
    const ready = await wait(symbol == null ? before.symbol : String(symbol), timeframe ?? before.resolution, undefined, session.read, before.paneId);
    return { success: ready, ...fields, chart_ready: ready,
      ...(!ready && { code: 'CHART_NOT_READY', error: 'Requested chart state could not be verified.' }) };
  });
}

export async function setSymbol({ symbol, _deps }) {
  return changeSeries({ symbol }, _deps);
}

export async function setTimeframe({ timeframe, _deps }) {
  return changeSeries({ timeframe }, _deps);
}

export async function setType({ chart_type, _deps }) {
  const { evaluate } = _resolve(_deps);
  const typeMap = {
    'Bars': 0, 'Candles': 1, 'Line': 2, 'Area': 3,
    'Renko': 4, 'Kagi': 5, 'PointAndFigure': 6, 'LineBreak': 7,
    'HeikinAshi': 8, 'HollowCandles': 9,
  };
  const typeNum = typeMap[chart_type] ?? Number(chart_type);
  if (isNaN(typeNum) || typeNum < 0 || typeNum > 9 || !Number.isInteger(typeNum)) {
    throw new Error(`Unknown chart type: ${chart_type}. Use a name (Candles, Line, etc.) or number (0-9).`);
  }
  await evaluate(`
    (function() {
      var chart = ${CHART_API};
      return chart.setChartType(${typeNum});
    })()
  `, { awaitPromise: true });
  let actual;
  for (let i = 0; i < 10; i++) {
    actual = await evaluate(`${CHART_API}.chartType()`);
    if (actual === typeNum) break;
    await new Promise(r => setTimeout(r, 100));
  }
  return { success: actual === typeNum, chart_type, type_num: typeNum, actual_type: actual, ...(actual !== typeNum && { error: 'Chart type change could not be verified.' }) };
}

export async function manageIndicator(args) {
  return serializeChart(() => manageIndicatorLocked(args));
}

async function manageIndicatorLocked({ action, indicator, entity_id, inputs: inputsRaw, _deps }) {
  const session = await (_deps?.chartSession || chartSession)();
  const pinned = await session.snapshot();
  const evaluate = expression => session.guarded(pinned, expression);
  const inputs = inputsRaw ? (typeof inputsRaw === 'string' ? JSON.parse(inputsRaw) : inputsRaw) : undefined;

  if (action === 'add') {
    const before = await evaluate(`chart.getAllStudies().map(function(s) { return s.id; })`);
    const create = name => evaluate(`chart.createStudy(${safeString(name)}, false, false, {})`);
    let created;
    try {
      created = await create(indicator);
    } catch (err) {
      // Desktop 4 renamed the EMA. Retry only a definite name lookup failure.
      if (!/^moving average exponential$/i.test(indicator) || !/unexpected study id:moving average exponential\b/i.test(err.message)) throw err;
      created = await create('Exponential moving average');
    }
    const after = await evaluate(`chart.getAllStudies().map(function(s) { return s.id; })`);
    const newIds = (after || []).filter(id => !(before || []).includes(id));
    const entityId = newIds.length === 1 && (created === undefined || created === newIds[0]) ? newIds[0] : null;

    // createStudy's inputs argument is unreliable across builds (#249): the
    // study is created with defaults regardless. Apply overrides afterward
    // via the study's own getInputValues/setInputValues, then read back to
    // report what actually took.
    let appliedInputs;
    if (entityId && inputs && Object.keys(inputs).length) {
      const result = await evaluate(`(function() {
          var study = chart.getStudyById(${safeString(entityId)});
          if (!study || typeof study.getInputValues !== 'function') return { error: 'inputs unsupported for this study' };
          var current = study.getInputValues().map(function(input) { return Object.assign({}, input); });
          var overrides = ${JSON.stringify(inputs)};
          var applied = {}, unknown = [];
          var byId = {};
          for (var i = 0; i < current.length; i++) byId[current[i].id] = true;
          for (var k in overrides) {
            if (Object.hasOwn(byId, k)) { for (var j = 0; j < current.length; j++) { if (current[j].id === k) current[j].value = overrides[k]; } applied[k] = overrides[k]; }
            else unknown.push(k);
          }
          study.setInputValues(current);
          var after = study.getInputValues();
          var confirmed = {};
          for (var m = 0; m < after.length; m++) { if (Object.hasOwn(applied, after[m].id)) confirmed[after[m].id] = after[m].value; }
          return { confirmed: confirmed, unknown: unknown };
        })()
      `);
      if (result?.error) appliedInputs = { error: result.error };
      else appliedInputs = { applied: result?.confirmed || {}, ...(result?.unknown?.length && { unknown_inputs: result.unknown }) };
    }

    const verified = Object.keys(inputs || {}).every(k =>
      Object.hasOwn(appliedInputs?.applied || {}, k) && JSON.stringify(appliedInputs.applied[k]) === JSON.stringify(inputs[k]));
    return {
      success: !!entityId && verified,
      ...(!entityId && { error: 'Could not identify a unique new study.' }),
      ...(entityId && !verified && { error: 'Study added, but some requested inputs were not confirmed.' }),
      action: 'add',
      indicator,
      entity_id: entityId,
      new_study_count: newIds.length,
      ...(appliedInputs && { inputs: appliedInputs }),
    };
  } else if (action === 'remove') {
    if (!entity_id) throw new Error('entity_id required for remove action. Use chart_get_state to find study IDs.');
    const found = await evaluate(`chart.getAllStudies().some(function(s) { return s.id === ${safeString(entity_id)}; })`);
    if (!found) return { success: false, action: 'remove', entity_id, error: 'Study not found.' };
    await evaluate(`chart.removeEntity(${safeString(entity_id)})`);
    let exists = true;
    for (let i = 0; i < 10 && exists; i++) {
      exists = await evaluate(`chart.getAllStudies().some(function(s) { return s.id === ${safeString(entity_id)}; })`);
      if (exists) await new Promise(r => setTimeout(r, 100));
    }
    return { success: exists === false, action: 'remove', entity_id, ...(exists !== false && { error: 'Study removal could not be verified.' }) };
  } else {
    throw new Error('action must be "add" or "remove"');
  }
}

export async function getVisibleRange({ _deps } = {}) {
  const { evaluate } = _resolve(_deps);
  const result = await evaluate(`
    (function() {
      var chart = ${CHART_API};
      return { visible_range: chart.getVisibleRange(), bars_range: chart.getVisibleBarsRange() };
    })()
  `);
  return { success: true, visible_range: result.visible_range, bars_range: result.bars_range };
}

function secondsPerBar(resolution, start) {
  const res = String(resolution);
  const match = res.match(/^(\d+)?([SDWM])$/);
  if (match) {
    const n = Number(match[1] || 1);
    if (match[2] === 'M' && Number.isFinite(start)) {
      const date = new Date(start * 1000);
      return date.setUTCMonth(date.getUTCMonth() + n) / 1000 - start;
    }
    return n * ({ S: 1, D: 86400, W: 604800, M: 2592000 })[match[2]];
  }
  if (/^\d+$/.test(res) && Number(res) > 0) return Number(res) * 60;
  return 0;
}

export async function setVisibleRange({ from, to, _deps }) {
  const { evaluate } = _resolve(_deps);
  const f = requireFinite(from, 'from');
  const t = requireFinite(to, 'to');
  if (f >= t) throw new Error('from must be earlier than to.');

  // Ensure enough history is loaded to cover `from`. The chart lazy-loads bars
  // (~300 initially), so without this a multi-year range clamps to whatever is
  // already loaded. Page back via requestMoreData until the earliest loaded bar
  // reaches `from`, the feed runs out, or a guard trips.
  for (let i = 0; i < 25; i++) {
    const state = await evaluate(`(function() {
      var ms = ${CHART_API}._chartWidget.model().mainSeries();
      var b = ms.bars(); var fv = b.valueAt(b.firstIndex());
      var more = true; try { more = ms.requestMoreDataAvailable(); } catch (e) {}
      return { firstTime: fv && fv[0], more: more };
    })()`);
    if (!state || state.firstTime == null || state.firstTime <= f || !state.more) break;
    await evaluate(`(function() { try { ${CHART_API}._chartWidget.model().mainSeries().requestMoreData(1000); } catch (e) {} })()`);
    await new Promise(r => setTimeout(r, 1800));
  }

  const now = Math.floor(Date.now() / 1000);
  const selected = await evaluate(`
    (function() {
      var chart = ${CHART_API}, m = chart._chartWidget.model();
      var bars = m.mainSeries().bars(), first = bars.firstIndex(), last = bars.lastIndex();
      var fromIdx = null, toIdx = null, fromTime = null, toTime = null;
      var firstBar = bars.valueAt(first), lastBar = bars.valueAt(last);
      var duration = (${secondsPerBar})(chart.resolution(), lastBar?.[0]);
      if (!firstBar || !lastBar || ${f} < firstBar[0] ||
          (${t} > lastBar[0] && (${t} >= lastBar[0] + duration || ${t} > ${now}))) {
        return { error: 'Requested range extends outside loaded history.' };
      }
      for (var i = first; i <= last; i++) {
        var v = bars.valueAt(i);
        if (v && v[0] <= ${t} && (v[0] >= ${f} || i === last)) {
          if (fromIdx === null) { fromIdx = i; fromTime = v[0]; }
          toIdx = i; toTime = v[0];
        }
      }
      if (fromIdx === null) return { error: 'No loaded bars in requested range.' };
      m.timeScale().zoomToBarsRange(fromIdx, toIdx);
      return { from: fromTime, to: toTime };
    })()
  `);
  if (!selected || selected.error) return { success: false, requested: { from, to }, error: selected?.error || 'Could not select bars.' };
  let actual;
  for (let i = 0; i < 10; i++) {
    actual = await evaluate(`${CHART_API}.getVisibleRange()`);
    if (actual && Number.isFinite(actual.from) && Number.isFinite(actual.to) && actual.from <= selected.from && actual.to >= selected.to) break;
    await new Promise(r => setTimeout(r, 100));
  }
  const verified = !!actual && Number.isFinite(actual.from) && Number.isFinite(actual.to) && actual.from <= selected.from && actual.to >= selected.to;
  return { success: verified, requested: { from, to }, actual, ...(!verified && { error: 'Visible range change could not be verified.' }) };
}

export async function scrollToDate({ date, _deps } = {}) {
  const { evaluate } = _resolve(_deps);
  let timestamp;
  if (/^\d+$/.test(date)) timestamp = Number(date);
  else timestamp = Math.floor(new Date(date).getTime() / 1000);
  if (isNaN(timestamp)) throw new Error(`Could not parse date: ${date}. Use ISO format (2024-01-15) or unix timestamp.`);

  const resolution = await evaluate(`${CHART_API}.resolution()`);
  const secsPerBar = secondsPerBar(resolution);
  if (!secsPerBar) return { success: false, date, error: 'Unsupported chart resolution.' };
  const halfWindow = 25 * secsPerBar;
  const from = timestamp - halfWindow;
  const latest = await evaluate(`(function() {
    const bars = ${CHART_API}._chartWidget.model().mainSeries().bars();
    return bars.valueAt(bars.lastIndex())?.[0];
  })()`);
  if (Number.isFinite(latest) && (timestamp >= latest + secondsPerBar(resolution, latest) || timestamp > Math.floor(Date.now() / 1000))) return { success: false, date, error: 'Date is after the latest loaded bar.' };
  const to = Number.isFinite(latest) ? Math.min(Math.max(latest, timestamp), timestamp + halfWindow) : timestamp + halfWindow;

  const result = await setVisibleRange({ from, to, _deps });
  const visible = result.success && result.actual.from <= timestamp && (result.actual.to >= timestamp || (Number.isFinite(latest) && timestamp >= latest && result.actual.to >= latest));
  return { success: !!visible, date, centered_on: timestamp, resolution, window: { from, to }, actual: result.actual,
    ...(!visible && { error: result.error || 'Date is not visible in the resulting range.' }) };
}

export async function symbolInfo({ _deps } = {}) {
  const { evaluate } = _resolve(_deps);
  const result = await evaluate(`
    (function() {
      var chart = ${CHART_API};
      var info = chart.symbolExt();
      return {
        symbol: info.symbol, full_name: info.full_name, exchange: info.exchange,
        description: info.description, type: info.type, pro_name: info.pro_name,
        typespecs: info.typespecs, resolution: chart.resolution(), chart_type: chart.chartType()
      };
    })()
  `);
  if (!result?.symbol || !result.resolution || !(result.full_name || result.exchange)) throw Error('Symbol metadata unavailable.');
  return { success: true, ...result };
}

export async function symbolSearch({ query, type }) {
  // Use TradingView's public symbol search REST API (works without auth)
  const params = new URLSearchParams({
    text: query,
    hl: '1',
    exchange: '',
    lang: 'en',
    search_type: type || '',
    domain: 'production',
  });

  const resp = await fetch(`https://symbol-search.tradingview.com/symbol_search/v3/?${params}`, {
    headers: { 'Origin': 'https://www.tradingview.com', 'Referer': 'https://www.tradingview.com/' },
  });
  if (!resp.ok) throw new Error(`Symbol search API returned ${resp.status}`);
  const data = await resp.json();

  const strip = s => (s || '').replace(/<\/?em>/g, '');
  const results = (data.symbols || data || []).slice(0, 15).map(r => ({
    symbol: strip(r.symbol),
    description: strip(r.description),
    exchange: r.exchange || r.prefix || '',
    type: r.type || '',
    full_name: r.exchange ? `${r.exchange}:${strip(r.symbol)}` : strip(r.symbol),
  }));

  return { success: true, query, source: 'rest_api', results, count: results.length };
}
