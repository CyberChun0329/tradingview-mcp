/**
 * Core batch execution logic.
 */
import { waitForChartRender, matchesChart } from '../wait.js';
import { withTemporaryChart } from './chart-session.js';
import { ohlcvBarsJS, getStrategyResults } from './data.js';
import { writeFileSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCREENSHOT_DIR = join(dirname(dirname(__dirname)), 'screenshots');

export async function batchRun({ symbols, timeframes, action, delay_ms, ohlcv_count }) {
  const tfs = timeframes && timeframes.length > 0 ? timeframes : [null];
  if (!symbols.length || symbols.some(s => !s.trim()) || tfs.some(tf => tf !== null && !tf.trim())) {
    throw new Error('Provide non-empty symbols and timeframes.');
  }
  if (!['screenshot', 'get_ohlcv', 'get_strategy_results'].includes(action)) throw new Error('Unknown batch action.');
  return withTemporaryChart(async ({ client, read, move, guarded, check }) => {
    const results = [];
    const readStrategy = state => getStrategyResults(expression => guarded(state, expression), state);
    for (const symbol of symbols) {
      for (const tf of tfs) {
        const combo = { symbol, timeframe: tf };
        try {
          if (action === 'get_strategy_results') {
            const state = await check();
            if (!state.ready) throw new Error('Chart series is not ready.');
            // Establish that reports can identify their series before borrowing
            // the chart. Each result still has to match its own live series.
            if (!matchesChart(state, symbol, tf)) {
              const report = await readStrategy(state);
              if (!report.success) throw new Error(report.error);
            }
          }
          await move(symbol, tf ?? undefined);
          await new Promise(r => setTimeout(r, delay_ms ?? 2000));
          const state = await check();
          if (!state.ready) throw new Error('Chart series is not ready.');
          let actionResult;
          if (action === 'screenshot') {
            if (!await waitForChartRender(undefined, read, state.paneId)) throw new Error('Canvas did not stabilize.');
            await check();
            const { data } = await client.Page.captureScreenshot({ format: 'png' });
            await check();
            if (!data) throw new Error('Screenshot was empty.');
            const ts = new Date().toISOString().replace(/[:.]/g, '-');
            const fname = `batch_${symbol}_${tf || 'default'}_${ts}`.replace(/[\/\\]/g, '_') + '.png';
            const filePath = join(SCREENSHOT_DIR, fname);
            mkdirSync(SCREENSHOT_DIR, { recursive: true });
            writeFileSync(filePath, Buffer.from(data, 'base64'));
            actionResult = { file_path: filePath };
          } else if (action === 'get_ohlcv') {
            const limit = Math.min(ohlcv_count || 100, 500);
            const bars = await guarded(state, ohlcvBarsJS(limit));
            const last = bars?.bars?.at(-1);
            actionResult = { bar_count: bars?.bars?.length || 0, last_bar: last && [last.time, last.open, last.high, last.low, last.close, last.volume] };
            if (!actionResult.bar_count) throw new Error('No OHLCV bars returned.');
          } else {
            const report = await readStrategy(state);
            if (!report.success) throw new Error(report.error);
            actionResult = { metric_count: report.metric_count, metrics: report.metrics };
          }
          await check();
          results.push({ ...combo, success: true, result: actionResult });
        } catch (err) {
          results.push({ ...combo, success: false, error: err.message });
        }
      }
    }
    const successful = results.filter(r => r.success).length;
    const failed = results.length - successful;
    return { success: !failed, total_iterations: results.length, successful, failed, results,
      ...(failed && { code: 'CHART_BATCH_FAILED', error: 'One or more batch actions failed.' }) };
  });
}
