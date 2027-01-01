/**
 * Core health/discovery/launch logic.
 */
import { getClient, getTargetInfo, evaluate, evaluateOn, isChartTarget, listTargets, CDP_HOST, CDP_PORT } from '../connection.js';
import { createRequire } from 'node:module';
import { existsSync, cpSync, rmSync, readdirSync } from 'fs';
import { execSync, spawn } from 'child_process';
import { win32 } from 'node:path';

const MCP_VERSION = createRequire(import.meta.url)('../../package.json').version;
const untested = () => ({ status: 'untested' });
const unavailable = () => ({ status: 'unavailable' });

// Runs in the page. Inspect the loader without calling it.
function replayStatus(tv) {
  const replay = tv?._replayApi;
  if (typeof replay?.isReplayAvailable === 'function' && typeof replay?.isReplayStarted === 'function') return 'checked';
  return replay == null && typeof tv?.replayApi === 'function' ? 'not_loaded' : 'unavailable';
}

export async function healthCheck({ detailed = false, _deps } = {}) {
  try {
    return detailed ? await readDetailedHealth(_deps) : await readChartHealth(_deps);
  } catch (err) {
    const code = /^CDP_/.test(err.code) ? err.code : 'CDP_EVALUATE';
    const hint = {
      CDP_REFUSED: 'Check the configured CDP port. If Desktop is running normally, quit it normally before launching with debugging.',
      CDP_TIMEOUT: 'The configured CDP endpoint timed out. Check the host and port.',
      CDP_TARGET_LIST: 'Check that the configured endpoint serves a CDP target list.',
      CDP_NO_CHART: 'Open a chart if needed. Use tab_list and tab_switch to select an available chart.',
      CDP_SELECTION_CHANGED: 'The selected tab changed. Verify it with tab_list before retrying.',
      CDP_ATTACH: 'The chart was found but attachment failed. Check whether the tab was closed.',
    }[code] || 'Could not read the chart. Check whether it is still loading.';
    return { success: false, code, cdp_connected: false, error: err.message, hint,
      ...(detailed && { details: { mcp_version: MCP_VERSION, selected_tab: unavailable(), chart: unavailable(),
        pane_focus: unavailable(), studies: unavailable(), pine_editor: unavailable(), replay_api: { status: 'unavailable', playback: 'untested' },
        screenshot: unavailable(), compile: untested() } }) };
  }
}

async function readChartHealth({ read = evaluate, targetInfo = getTargetInfo } = {}) {
  const state = await read(`
    (function() {
      var result = { url: window.location.href, title: document.title };
      try {
        var chart = window.TradingViewApi._activeChartWidgetWV.value();
        result.symbol = chart.symbol();
        result.resolution = chart.resolution();
        result.chartType = chart.chartType();
        result.apiAvailable = Boolean(result.symbol && result.resolution);
      } catch(e) {
        result.symbol = 'unknown';
        result.resolution = 'unknown';
        result.chartType = null;
        result.apiAvailable = false;
        result.apiError = e.message;
      }
      return result;
    })()
  `);

  const target = await targetInfo();

  return {
    success: state?.apiAvailable === true,
    cdp_connected: true,
    target_id: target.id,
    target_url: state?.url || target.url,
    target_title: state?.title || target.title,
    chart_symbol: state?.symbol || 'unknown',
    chart_resolution: state?.resolution || 'unknown',
    chart_type: state?.chartType ?? null,
    api_available: state?.apiAvailable ?? false,
    ...(!state?.apiAvailable && {
      code: 'CDP_CHART_NOT_READY', error: state?.apiError || 'Chart API unavailable.',
      hint: 'Wait for the chart to finish loading. Verify Desktop compatibility if this persists.',
    }),
  };
}

// Read all page observations in one evaluation on the same attached client.
async function readDetailedHealth({ client: get = getClient, readOn = evaluateOn } = {}) {
  const client = await get();
  let target = null;
  try { target = (await client.Target.getTargetInfo()).targetInfo; } catch { /* identity unavailable */ }
  const state = await readOn(client, `
    (function() {
      var unavailable = function() { return { status: 'unavailable' }; };
      var r = { url: window.location.href, title: document.title, chart: unavailable(),
        pane_focus: unavailable(), studies: unavailable(), pine_editor: unavailable(), replay_api: { status: 'unavailable', playback: 'untested' } };
      var chart;
      try {
        chart = window.TradingViewApi._activeChartWidgetWV.value();
        var symbol = chart.symbol(), resolution = chart.resolution(), type = chart.chartType();
        if (symbol && resolution) r.chart = { status: 'checked', symbol: symbol, resolution: resolution, chart_type: type };
      } catch(e) { /* API may be loading */ }
      try {
        var all = window.TradingViewApi._chartWidgetCollection.getAll();
        if (chart && chart._chartWidget && Array.isArray(all)) {
          var index = all.indexOf(chart._chartWidget);
          if (index >= 0) r.pane_focus = { status: 'checked', active_index: index, pane_count: all.length };
        }
      } catch(e) { /* focus unavailable */ }
      try {
        var studies = chart.getAllStudies();
        if (Array.isArray(studies)) r.studies = { status: 'checked', count: studies.length };
      } catch(e) { /* studies unavailable */ }
      try {
        var editors = Array.from(document.querySelectorAll('.monaco-editor.pine-editor-monaco'));
        r.pine_editor = { status: 'checked', present: editors.some(el => el.getClientRects().length && el.offsetWidth > 0 && el.offsetHeight > 0) };
      } catch(e) { /* DOM unavailable */ }
      try {
        r.replay_api.status = (${replayStatus})(window.TradingViewApi);
        if (r.replay_api.status === 'checked') r.replay_api.present = true;
      } catch(e) { /* API unavailable */ }
      return r;
    })()
  `);
  const chart = state?.chart || unavailable();
  const ready = chart.status === 'checked';
  const screenshotPresent = typeof client.Page?.captureScreenshot === 'function';
  return {
    success: ready, cdp_connected: true, target_id: target?.targetId ?? null,
    target_url: state?.url || target?.url, target_title: state?.title || target?.title,
    chart_symbol: chart.symbol || 'unknown', chart_resolution: chart.resolution || 'unknown',
    chart_type: chart.chart_type ?? null, api_available: ready,
    ...(!ready && { code: 'CDP_CHART_NOT_READY', error: 'Chart API unavailable.',
      hint: 'Wait for the chart to finish loading. Verify Desktop compatibility if this persists.' }),
    details: {
      mcp_version: MCP_VERSION,
      selected_tab: target?.targetId ? { status: 'checked', target_id: target.targetId } : unavailable(),
      chart, pane_focus: state?.pane_focus || unavailable(), studies: state?.studies || unavailable(),
      pine_editor: state?.pine_editor || unavailable(), replay_api: state?.replay_api || { status: 'unavailable', playback: 'untested' },
      screenshot: screenshotPresent ? { status: 'checked', cdp_method_present: true, capture: 'untested' } : unavailable(),
      compile: untested(),
    },
  };
}

export async function discover({ _deps } = {}) {
  const paths = await (_deps?.read || evaluate)(`
    (function() {
      var results = {};
      try {
        var chart = window.TradingViewApi._activeChartWidgetWV.value();
        var methods = [];
        for (var k in chart) { if (typeof chart[k] === 'function') methods.push(k); }
        results.chartApi = { available: true, path: 'window.TradingViewApi._activeChartWidgetWV.value()', methodCount: methods.length, methods: methods.slice(0, 50) };
      } catch(e) { results.chartApi = { available: false, error: e.message }; }
      try {
        var col = window.TradingViewApi._chartWidgetCollection;
        var colMethods = [];
        for (var k in col) { if (typeof col[k] === 'function') colMethods.push(k); }
        results.chartWidgetCollection = { available: !!col, path: 'window.TradingViewApi._chartWidgetCollection', methodCount: colMethods.length, methods: colMethods.slice(0, 30) };
      } catch(e) { results.chartWidgetCollection = { available: false, error: e.message }; }
      try {
        var ws = window.ChartApiInstance;
        var wsMethods = [];
        for (var k in ws) { if (typeof ws[k] === 'function') wsMethods.push(k); }
        results.chartApiInstance = { legacy: true, available: !!ws, path: 'window.ChartApiInstance', methodCount: wsMethods.length, methods: wsMethods.slice(0, 30) };
      } catch(e) { results.chartApiInstance = { legacy: true, available: false, error: e.message }; }
      try {
        var bwb = window.TradingView && window.TradingView.bottomWidgetBar;
        var bwbMethods = [];
        if (bwb) { for (var k in bwb) { if (typeof bwb[k] === 'function') bwbMethods.push(k); } }
        results.bottomWidgetBar = { available: !!bwb, path: 'window.TradingView.bottomWidgetBar', methodCount: bwbMethods.length, methods: bwbMethods.slice(0, 20) };
      } catch(e) { results.bottomWidgetBar = { available: false, error: e.message }; }
      try {
        var status = (${replayStatus})(window.TradingViewApi);
        results.replayApi = { available: status === 'checked', path: 'window.TradingViewApi._replayApi', status, playback: 'untested' };
      } catch(e) { results.replayApi = { available: false, status: 'unavailable', playback: 'untested', error: e.message }; }
      try {
        results.pineEditorApi = { available: typeof window.TradingViewApi?.pineEditorApi === 'function', path: 'window.TradingViewApi.pineEditorApi' };
        var alerts = window.TradingViewApi._alertService;
        results.alertService = { legacy: true, available: !!alerts, path: 'window.TradingViewApi._alertService' };
      } catch(e) { results.alertService = { legacy: true, available: false, error: e.message }; }
      return results;
    })()
  `);

  const available = Object.values(paths).filter(v => v.available).length;
  const total = Object.keys(paths).length;

  return { success: true, apis_available: available, apis_total: total, apis: paths };
}

export async function uiState({ _deps } = {}) {
  const state = await (_deps?.read || evaluate)(`
    (function() {
      var ui = {};
      var bottom = document.querySelector('[class*="layout__area--bottom"]');
      ui.bottom_panel = { open: !!(bottom && bottom.offsetHeight > 50), height: bottom ? bottom.offsetHeight : 0 };
      var right = document.querySelector('[class*="layout__area--right"]');
      ui.right_panel = { open: !!(right && right.offsetWidth > 50), width: right ? right.offsetWidth : 0 };
      var monacoEl = Array.from(document.querySelectorAll('.monaco-editor.pine-editor-monaco')).find(el => el.getClientRects().length && el.offsetWidth !== 0 && el.offsetHeight !== 0);
      ui.pine_editor = { open: !!monacoEl, width: monacoEl ? monacoEl.offsetWidth : 0, height: monacoEl ? monacoEl.offsetHeight : 0 };
      var stratPanel = document.querySelector('[data-name="backtesting"]') || document.querySelector('[class*="strategyReport"]');
      ui.strategy_tester = { open: !!(stratPanel && stratPanel.offsetParent) };
      var widgetbar = document.querySelector('[data-name="widgetbar-wrap"]');
      ui.widgetbar = { open: !!(widgetbar && widgetbar.offsetWidth > 50) };
      ui.buttons = {};
      var btns = document.querySelectorAll('button');
      var seen = {};
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (b.offsetParent === null || b.offsetWidth < 15) continue;
        var text = b.textContent.trim();
        var aria = b.getAttribute('aria-label') || '';
        var dn = b.getAttribute('data-name') || '';
        var label = text || aria || dn;
        if (!label || label.length > 60) continue;
        var key = label.replace(/[^a-zA-Z0-9 ]/g, '').substring(0, 40);
        if (seen[key]) continue;
        seen[key] = true;
        var rect = b.getBoundingClientRect();
        var region = 'other';
        if (rect.y < 50) region = 'top_bar';
        else if (rect.y < 90 && rect.x < 650) region = 'toolbar';
        else if (rect.x < 45) region = 'left_sidebar';
        else if (rect.x > 650 && rect.y < 100) region = 'pine_header';
        else if (rect.y > 750) region = 'bottom_bar';
        if (!ui.buttons[region]) ui.buttons[region] = [];
        ui.buttons[region].push({ label: label.substring(0, 40), disabled: b.disabled, x: Math.round(rect.x), y: Math.round(rect.y) });
      }
      ui.key_buttons = {};
      var keyLabels = {
        'add_to_chart': /add to chart/i, 'save_and_add': /save and add/i,
        'update_on_chart': /update on chart/i, 'save': /^Save(Save)?$/,
        'saved': /^Saved/, 'publish_script': /publish script/i,
        'compile_errors': /error/i, 'unsaved_version': /unsaved version/i,
      };
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (b.offsetParent === null) continue;
        var text = b.textContent.trim();
        for (var k in keyLabels) {
          if (keyLabels[k].test(text)) {
            ui.key_buttons[k] = { text: text.substring(0, 40), disabled: b.disabled, visible: b.offsetWidth > 0 };
          }
        }
      }
      try {
        var chart = window.TradingViewApi._activeChartWidgetWV.value();
        ui.chart = { symbol: chart.symbol(), resolution: chart.resolution(), chartType: chart.chartType(), study_count: chart.getAllStudies().length };
      } catch(e) { ui.chart = { error: e.message }; }
      try {
        ui.replay = { status: (${replayStatus})(window.TradingViewApi), playback: 'untested' };
        if (ui.replay.status === 'checked') {
          var replay = window.TradingViewApi._replayApi;
          function unwrap(v) { return typeof v?.value === 'function' ? v.value() : v; }
          ui.replay.available = unwrap(replay.isReplayAvailable());
          ui.replay.started = unwrap(replay.isReplayStarted());
        }
      } catch(e) { ui.replay = { status: 'unavailable', playback: 'untested', error: e.message }; }
      return ui;
    })()
  `);

  return { success: true, ...state };
}

const WINDOWS_APPS_RE = /\\WindowsApps\\/i;

function _resolveLaunchDeps(deps) {
  return {
    listTargets: deps?.listTargets || listTargets,
    spawn: deps?.spawn || spawn,
    execSync: deps?.execSync || execSync,
    existsSync: deps?.existsSync || existsSync,
    cpSync: deps?.cpSync || cpSync,
    rmSync: deps?.rmSync || rmSync,
    readdirSync: deps?.readdirSync || readdirSync,
    delay: deps?.delay || ((ms) => new Promise((r) => setTimeout(r, ms))),
    probeCdp: deps?.probeCdp || _probeCdp,
  };
}

async function _probeCdp(cdpPort) {
  const http = await import('http');
  return new Promise((resolve) => {
    const req = http.get(`http://${CDP_HOST}:${cdpPort}/json/version`, (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => resolve(data));
    });
    req.on('error', () => resolve(null));
    req.setTimeout(2000, () => { req.destroy(); resolve(null); });
  });
}

function _spawnDetached(spawnFn, exe, args) {
  const child = spawnFn(exe, args, { detached: true, stdio: 'ignore' });
  child.unref();
  return child;
}

// Resolves once with an error string if the process fails/exits within graceMs,
// or with null if it survives that long.
function _spawnFailedEarly(child, graceMs = 1500) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { cleanup(); resolve(null); }, graceMs);
    const onError = (e) => { cleanup(); resolve(e.code || e.message || 'spawn error'); };
    const onExit = (code) => { cleanup(); resolve(`exited immediately (code ${code})`); };
    const cleanup = () => { clearTimeout(timer); child.off?.('error', onError); child.off?.('exit', onExit); };
    child.on('error', onError);
    child.on('exit', onExit);
  });
}

async function _waitForCdp({ cdpPort, attempts, delay, probeCdp }) {
  for (let i = 0; i < attempts; i++) {
    await delay(1000);
    try {
      const ready = await probeCdp(cdpPort);
      if (ready) return JSON.parse(ready);
    } catch { /* retry */ }
  }
  return null;
}

/**
 * Some Windows builds block CDP for MSIX-packaged apps: direct spawn from
 * WindowsApps gets EACCES, and even COM activation passes the flag but the
 * debug port never binds (issues #42, #75, #128). Running the same files from
 * a plain directory outside WindowsApps works and keeps the user's session,
 * so copy the package into LOCALAPPDATA once per version and launch that.
 */
function _copyMsixPackageLocal(tvPath, { cpSync, rmSync, readdirSync, existsSync }) {
  const { dirname, basename, join } = win32;
  const srcDir = dirname(tvPath);
  const pkgName = basename(srcDir);
  const cacheRoot = join(process.env.LOCALAPPDATA || '', 'tradingview-mcp');
  const dstDir = join(cacheRoot, pkgName);
  const dstExe = join(dstDir, 'TradingView.exe');
  if (!existsSync(dstExe)) {
    try {
      for (const entry of readdirSync(cacheRoot)) {
        if (entry !== pkgName && /^TradingView\./i.test(entry)) {
          rmSync(join(cacheRoot, entry), { recursive: true, force: true });
        }
      }
    } catch { /* cache root may not exist yet */ }
    cpSync(srcDir, dstDir, { recursive: true });
  }
  return dstExe;
}

// On macOS a second launch can be forwarded to a non-debug instance.
// Only a refused connection permits starting a new app. Leave an occupied
// port, a loading chart and unsaved work alone.
async function macSession(port, deps) {
  try {
    const targets = await deps.listTargets(port);
    if (targets.some(t => isChartTarget(t) && t.webSocketDebuggerUrl)) return { success: true, cdp_ready: true };
    if (targets.some(isChartTarget)) return { success: false, code: 'CDP_ATTACH', error: 'Chart target has no debugger endpoint.' };
    return { success: false, code: 'CDP_NO_CHART', error: 'CDP is responding but no TradingView chart was found. Check the port or open a chart.' };
  } catch (err) {
    if (err.cause?.code === 'ECONNREFUSED') return null;
    const timedOut = err.name === 'TimeoutError' || err.cause?.code === 'ETIMEDOUT';
    return { success: false, code: timedOut ? 'CDP_TIMEOUT' : 'CDP_TARGET_LIST', error: `Cannot verify CDP port ${port}: ${err.message}` };
  }
}

function macRunning(deps) {
  try {
    deps.execSync('/usr/bin/pgrep -x TradingView', { timeout: 2000, stdio: 'ignore' });
    return true;
  } catch (err) {
    if (err.status === 1) return false;
    throw new Error('Cannot determine whether TradingView is running. No application was closed.');
  }
}

async function launchMac(port, restart, deps) {
  const address = { platform: 'darwin', cdp_port: port, cdp_url: `http://${CDP_HOST}:${port}` };
  const existing = await macSession(port, deps);
  if (existing) return { ...address, ...existing, reused: existing.success };
  if (!['127.0.0.1', 'localhost'].includes(CDP_HOST)) {
    return { ...address, success: false, code: 'CDP_REFUSED', error: 'Cannot launch a local app for a remote CDP host.' };
  }
  if (macRunning(deps)) {
    if (!restart) return { ...address, success: false, code: 'CDP_RESTART_REQUIRED', error: 'TradingView is running without the requested CDP port. Quit normally and retry when ready.' };
    deps.execSync(`/usr/bin/osascript -e 'tell application "TradingView" to quit'`, { timeout: 12000 });
    for (let i = 0; i < 20 && macRunning(deps); i++) await deps.delay(250);
    if (macRunning(deps)) throw new Error('TradingView is still running. Check for an unsaved work prompt.');
  }
  deps.execSync(`/usr/bin/open -a TradingView --args --remote-debugging-address=127.0.0.1 --remote-debugging-port=${port}`, { timeout: 10000 });
  let result;
  for (let i = 0; i < 15; i++) {
    await deps.delay(1000);
    result = await macSession(port, deps);
    if (result?.success) break;
  }
  return { ...address, reused: false, cdp_ready: false, ...(result ?? { success: false, code: 'CDP_TIMEOUT', error: 'TradingView launch requested but CDP did not respond. Check Desktop before retrying.' }) };
}

export async function launch({ port, kill_existing, _deps } = {}) {
  const deps = _resolveLaunchDeps(_deps);
  const cdpPort = port ?? CDP_PORT;
  if (!Number.isInteger(cdpPort) || cdpPort < 1 || cdpPort > 65535) throw new Error('Invalid CDP port (expected 1..65535).');
  const killFirst = kill_existing === true;
  const platform = _deps?.platform ?? process.platform;
  if (platform === 'darwin') return launchMac(cdpPort, killFirst, deps);

  const pathMap = {
    win32: [
      `${process.env.LOCALAPPDATA}\\TradingView\\TradingView.exe`,
      `${process.env.PROGRAMFILES}\\TradingView\\TradingView.exe`,
      `${process.env['PROGRAMFILES(X86)']}\\TradingView\\TradingView.exe`,
    ],
    linux: [
      '/opt/TradingView/tradingview',
      '/opt/TradingView/TradingView',
      `${process.env.HOME}/.local/share/TradingView/TradingView`,
      '/usr/bin/tradingview',
      '/snap/tradingview/current/tradingview',
    ],
  };

  let tvPath = null;
  const candidates = pathMap[platform] || pathMap.linux;
  for (const p of candidates) {
    if (p && deps.existsSync(p)) { tvPath = p; break; }
  }

  if (!tvPath && platform === 'win32') {
    // MSIX/Windows Store install — InstallLocation is in WindowsApps, which is ACL-restricted
    // for normal `dir` enumeration but readable via Get-AppxPackage without elevation.
    try {
      const ps = 'powershell -NoProfile -Command "(Get-AppxPackage -Name \'TradingView.Desktop\' -ErrorAction SilentlyContinue).InstallLocation"';
      const installDir = deps.execSync(ps, { timeout: 5000 }).toString().trim();
      if (installDir) {
        const candidate = `${installDir}\\TradingView.exe`;
        if (deps.existsSync(candidate)) tvPath = candidate;
      }
    } catch { /* ignore */ }
  }

  if (!tvPath) {
    try {
      const cmd = platform === 'win32' ? 'where TradingView.exe' : 'which tradingview';
      tvPath = deps.execSync(cmd, { timeout: 3000 }).toString().trim().split('\n')[0];
      if (tvPath && !deps.existsSync(tvPath)) tvPath = null;
    } catch { /* ignore */ }
  }

  if (!tvPath) {
    throw new Error(`TradingView not found on ${platform}. Searched: ${candidates.join(', ')}. Launch manually with: /path/to/TradingView --remote-debugging-port=${cdpPort}`);
  }

  const killExisting = async () => {
    try {
      if (platform === 'win32') deps.execSync('taskkill /F /IM TradingView.exe', { timeout: 5000 });
      else deps.execSync('pkill -f TradingView', { timeout: 5000 });
      await deps.delay(1500);
    } catch { /* may not be running */ }
  };

  if (killFirst) await killExisting();

  const cdpArgs = [`--remote-debugging-port=${cdpPort}`];
  let child = _spawnDetached(deps.spawn, tvPath, cdpArgs);
  let info = null;
  let usedLocalCopy = false;

  if (platform === 'win32' && WINDOWS_APPS_RE.test(tvPath)) {
    const earlyFailure = await _spawnFailedEarly(child);
    if (!earlyFailure) {
      info = await _waitForCdp({ cdpPort, attempts: 15, delay: deps.delay, probeCdp: deps.probeCdp });
    }
    if (!info) {
      // Direct WindowsApps launch was blocked or CDP never bound — fall back to
      // a local copy of the package (see _copyMsixPackageLocal).
      const localExe = _copyMsixPackageLocal(tvPath, deps);
      if (killFirst) await killExisting();
      child = _spawnDetached(deps.spawn, localExe, cdpArgs);
      tvPath = localExe;
      usedLocalCopy = true;
    }
  }

  if (!info) {
    info = await _waitForCdp({ cdpPort, attempts: 15, delay: deps.delay, probeCdp: deps.probeCdp });
  }

  if (info) {
    return {
      success: true, platform, binary: tvPath, pid: child.pid,
      cdp_port: cdpPort, cdp_url: `http://${CDP_HOST}:${cdpPort}`,
      browser: info.Browser, user_agent: info['User-Agent'],
      ...(usedLocalCopy && { msix_local_copy: true }),
    };
  }

  return {
    success: true, platform, binary: tvPath, pid: child.pid, cdp_port: cdpPort, cdp_ready: false,
    ...(usedLocalCopy && { msix_local_copy: true }),
    warning: 'TradingView launched but CDP not responding yet. It may still be loading. Try tv_health_check in a few seconds.',
  };
}
