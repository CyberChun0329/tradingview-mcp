import { z } from 'zod';
import { jsonResult } from './_format.js';
import * as core from '../core/tab.js';

export function registerTabTools(server) {
  server.tool('tab_list', 'List all open TradingView chart tabs', {}, async () => {
    try { return jsonResult(await core.list()); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('tab_new', 'Open a new chart tab. Optionally pick what to load in it: layout "new" creates a named blank layout, or pass a saved layout name to open it.', {
    layout: z.string().optional().describe('"new" for a blank new layout, or a saved layout name (substring match). Omit to leave the tab on the layout picker.'),
    name: z.string().optional().describe('Name for the new layout (used with layout: "new"; default "New layout")'),
  }, async ({ layout, name }) => {
    try {
      const result = await core.newTab({ layout, name });
      return jsonResult(result, !result.success);
    }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('layout_new', 'Create a new named blank chart layout (opens in a new tab)', {
    name: z.string().optional().describe('Layout name (default "New layout")'),
  }, async ({ name }) => {
    try {
      const result = await core.newTab({ layout: 'new', name });
      return jsonResult(result, !result.success);
    }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('tab_close', 'Close the current chart tab', {}, async () => {
    try {
      const result = await core.closeTab();
      return jsonResult(result, !result.success);
    }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('tab_switch', 'Switch to a tab by index or stable tab ID', {
    index: z.coerce.number().int().nonnegative().optional().describe('Tab index (0-based, from tab_list)'),
    tab_id: z.string().optional().describe('Stable target ID from tab_list; provide either index or tab_id'),
  }, async ({ index, tab_id }) => {
    try { return jsonResult(await core.switchTab({ index, tab_id })); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });
}
