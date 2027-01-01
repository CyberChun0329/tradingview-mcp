import { z } from 'zod';
import { jsonResult } from './_format.js';
import * as core from '../core/batch.js';

export function registerBatchTools(server) {
  server.tool('batch_run', 'Run an action across symbols and/or timeframes, then verify restoration. Check results and restore for partial failures. Batch strategy reports must identify their own symbol and interval. Use data_get_strategy_results to read metrics without verified series attribution.', {
    symbols: z.array(z.string()).describe('Array of symbols to iterate (e.g., ["BTCUSD", "ETHUSD", "AAPL"])'),
    timeframes: z.array(z.string()).optional().describe('Array of timeframes (e.g., ["D", "60", "15"])'),
    action: z.string().describe('Action to run: screenshot, get_ohlcv, get_strategy_results'),
    delay_ms: z.coerce.number().optional().describe('Delay between iterations in ms (default 2000)'),
    ohlcv_count: z.coerce.number().optional().describe('Bar count for get_ohlcv action (default 100)'),
  }, async ({ symbols, timeframes, action, delay_ms, ohlcv_count }) => {
    try {
      const result = await core.batchRun({ symbols, timeframes, action, delay_ms, ohlcv_count });
      return jsonResult(result, !result.success);
    }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });
}
