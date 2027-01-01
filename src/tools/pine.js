import { z } from 'zod';
import { jsonResult } from './_format.js';
import * as core from '../core/pine.js';

const compileOptions = {
  expected_source_sha256: z.string().regex(/^[0-9a-fA-F]{64}$/).optional()
    .describe('SHA-256 from pine_set_source or pine_get_source. Checks text only. Apply targets the chart active at compile time.'),
};

async function checkedResult(action) {
  try {
    const result = await action();
    return jsonResult(result, !result.success);
  } catch (err) {
    return jsonResult({ success: false, error: err.message }, true);
  }
}

export function registerPineTools(server) {
  server.tool('pine_get_source', 'Get current Pine Script source code from the editor', {}, async () => {
    try { return jsonResult(await core.getSource()); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('pine_set_source', 'Replace editor text and verify full readback. Returns source_sha256 for Apply. Does not request Save.', {
    source: z.string().describe('Pine Script source code to inject'),
  }, ({ source }) => checkedResult(() => core.setSource({ source })));

  server.tool('pine_compile', 'Apply the current Pine source once without requesting Save. Verify diagnostics and study identity. Inspect unknown results before retrying.', compileOptions,
    options => checkedResult(() => core.compile(options)));

  server.tool('pine_get_errors', 'Read current Monaco errors and warnings separately. Empty markers do not establish compilation success.', {},
    () => checkedResult(() => core.getErrors()));

  server.tool('pine_save', 'Save changes to a named Pine script and verify its ID and version. Drafts require manual naming.', {}, async () => {
    try { return jsonResult(await core.save()); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('pine_get_console', 'Read Pine Script console/log output (compile messages, log.info(), errors)', {}, async () => {
    try { return jsonResult(await core.getConsole()); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('pine_smart_compile', 'Apply once and verify source, diagnostics and study identity without requesting Save. Same operation as pine_compile. Do not call both.', compileOptions,
    options => checkedResult(() => core.smartCompile(options)));

  server.tool('pine_new', 'Open a native Pine template. Refuse to replace unsaved edits.', {
    type: z.enum(['indicator', 'strategy', 'library']).describe('Type of script to create'),
  }, async ({ type }) => {
    try { return jsonResult(await core.newScript({ type })); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('pine_open', 'Open a uniquely matched saved Pine script and verify its ID. Refuse to replace unsaved edits.', {
    name: z.string().describe('Name of the saved script to open (case-insensitive match)'),
  }, async ({ name }) => {
    try { return jsonResult(await core.openScript({ name })); }
    catch (err) { return jsonResult({ success: false, source: 'internal_api', error: err.message }, true); }
  });

  server.tool('pine_list_scripts', 'List saved Pine Scripts', {}, async () => {
    try { return jsonResult(await core.listScripts()); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('pine_analyze', 'Run limited offline Pine Script heuristics without compiling: some literal array bounds, empty first/last calls, strategy declaration and old-version checks. Dynamic values, control flow, mutations and multiline calls are not fully analyzed.', {
    source: z.string().describe('Pine Script source code to analyze'),
  }, async ({ source }) => {
    try { return jsonResult(core.analyze({ source })); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('pine_check', 'Compile Pine Script via TradingView\'s server API without needing the chart open. Returns compilation errors/warnings. Useful for validating code before injecting into the chart.', {
    source: z.string().describe('Pine Script source code to compile/validate'),
  }, ({ source }) => checkedResult(() => core.check({ source })));
}
