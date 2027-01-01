import { getClient, evaluateOn, safeString, KNOWN_PATHS } from '../connection.js';
import { CHART_STATE, matchesChart, waitForSeries } from '../wait.js';

// Only one operation in this server may borrow or change chart selection at a time.
let tail = Promise.resolve();
export function serializeChart(work) {
  const run = tail.then(work);
  tail = run.then(() => {}, () => {});
  return run;
}

function sameChart(a, b) {
  return a.paneId === b.paneId && a.pane === b.pane && a.panes === b.panes &&
    a.symbol === b.symbol && a.resolution === b.resolution;
}

export async function chartSession() {
  const client = await getClient();
  const read = expression => evaluateOn(client, expression, { awaitPromise: true });
  const snapshot = async () => {
    const state = await read(CHART_STATE);
    if (!state?.symbol || !state.resolution || !state.paneId || !(state.pane >= 0)) throw new Error('Cannot identify the active chart and pane.');
    return state;
  };
  // Compare again in the same page evaluation as the write, including during cleanup.
  const guarded = (state, expression) => read(`(() => {
    const actual = ${CHART_STATE};
    if (!(${sameChart})(actual, ${JSON.stringify(state)}) || (${state.ready} && !actual.ready)) throw new Error('Chart changed during operation.');
    const chart = ${KNOWN_PATHS.chartApi};
    return ${expression.trim()};
  })()`);
  return { client, read, snapshot, guarded };
}

export async function withTemporaryChart(work) {
  return serializeChart(async () => {
    const session = await chartSession();
    const { read, snapshot, guarded } = session;
    const before = await snapshot();
    if (!before.ready) throw new Error('Original chart series is not ready.');
    let expected = before;
    let changed = false;
    let result;
    const check = async () => {
      const now = await snapshot();
      if (!sameChart(now, expected)) throw new Error('Chart changed during operation.');
      return now;
    };
    const move = async (symbol, resolution = before.resolution) => {
      let now = await check();
      for (const [key, value, method] of [['symbol', symbol, 'setSymbol'], ['resolution', resolution, 'setResolution']]) {
        if (key === 'symbol' ? matchesChart(now, value) : matchesChart(now, null, value)) continue;
        expected = { ...now, [key]: value };
        changed = true;
        await guarded(now, `chart.${method}(${safeString(value)}, {})`);
        now = await waitForSeries(expected.symbol, expected.resolution, undefined, read, before.paneId);
        if (!now) throw new Error('Chart change was not verified before timeout.');
        if (now.pane !== before.pane || now.panes !== before.panes) throw new Error('Layout changed while loading.');
        expected = now;
      }
      if (!now.ready) throw new Error('Chart series is not ready.');
    };
    const restore = { before };
    try {
      result = await work({ ...session, move, check });
    } catch (err) {
      result = { success: false, code: 'CHART_OPERATION_FAILED', error: err.message };
    } finally {
      try {
        const actual = await snapshot();
        if (!sameChart(actual, before)) {
          if (!changed || !sameChart(actual, expected)) {
            throw new Error('Unexpected chart change. Original state was not reapplied.');
          }
          await move(before.symbol, before.resolution);
        }
        restore.after = await snapshot();
        if (!sameChart(restore.after, before) || (changed && !restore.after.ready)) throw new Error('Restore could not be verified.');
        restore.status = changed ? 'restored' : 'unchanged';
      } catch (err) {
        restore.status = 'failed';
        restore.error = err.message;
        restore.after = await snapshot().catch(() => null);
        result = { ...result, success: false, code: 'CHART_RESTORE_FAILED', error: result.error || err.message };
      }
    }
    return { ...result, restore };
  });
}
