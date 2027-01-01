import { z } from 'zod';
import { jsonResult } from './_format.js';
import * as core from '../core/health.js';
import { update } from '../core/update.js';

export function registerHealthTools(server) {
  server.tool('tv_health_check', 'Check CDP and current chart. Use detailed=true for one read-only compatibility report without capturing or compiling.', {
    detailed: z.boolean().optional().describe('Include a read-only diagnostics report'),
  }, async ({ detailed } = {}) => {
    const result = await core.healthCheck({ detailed });
    return jsonResult(result, !result.success);
  });

  server.tool('tv_discover', 'Report which known TradingView API paths are available and their methods', {}, async () => {
    try { return jsonResult(await core.discover()); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('tv_ui_state', 'Get current UI state: which panels are open, what buttons are visible/enabled/disabled', {}, async () => {
    try { return jsonResult(await core.uiState()); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('tv_launch', 'On Mac reuse an existing chart or launch TradingView with local debugging. Never restart without permission. Auto-detects install location on Mac, Windows, and Linux, including Windows MSIX/Store installs. If a Store install blocks the debug port, automatically relaunches from a local package copy (result then includes msix_local_copy: true; the first fallback launch copies ~330MB one time, so it can take a minute).', {
    port: z.coerce.number().optional().describe('CDP port (default 9222)'),
    kill_existing: z.boolean().optional().describe('Default false. Only with permission to interrupt work. On Mac, request a normal quit if a restart is needed.'),
  }, async ({ port, kill_existing }) => {
    try {
      const result = await core.launch({ port, kill_existing });
      return jsonResult(result, !result.success);
    }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('tv_update', 'Update this MCP server to the latest version: git fast-forward of origin/main + npm ci when dependencies changed. Safe by design — refuses on non-git installs, dirty working trees, non-main branches, or diverged history. After a successful update the MCP server must be restarted to load the new code.', {}, async () => {
    try { return jsonResult(await update({})); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });
}
