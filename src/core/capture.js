/**
 * Core screenshot/capture logic.
 */
import { getClient, evaluateOn, KNOWN_PATHS } from '../connection.js';
import { serializeChart } from './chart-session.js';
import { waitForChartRender } from '../wait.js';
import { writeFileSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCREENSHOT_DIR = join(dirname(dirname(__dirname)), 'screenshots');

export function captureScreenshot(options = {}) {
  return serializeChart(() => capture(options));
}

async function capture({ region, filename, method, waitForRender = false }) {
  if (region !== undefined && !['full', 'chart', 'strategy_tester'].includes(region)) throw new Error('Invalid screenshot region.');
  if (method !== undefined && !['cdp', 'api'].includes(method)) throw new Error('Invalid screenshot method.');
  if (method === 'api' && region && region !== 'full') throw new Error('API capture does not support a specified region.');
  const client = await getClient();
  const evaluate = expression => evaluateOn(client, expression);
  if (waitForRender && !await waitForChartRender(undefined, evaluate)) throw new Error('Canvas did not stabilize. No screenshot taken.');

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const fname = (filename || `tv_${region || 'full'}_${ts}`).replace(/[\/\\]/g, '_').replace(/\.\./g, '_');
  const filePath = join(SCREENSHOT_DIR, `${fname}.png`);

  if (method === 'api') {
    const colPath = KNOWN_PATHS.chartWidgetCollection;
    await evaluateOn(client, `${colPath}.takeScreenshot()`, { awaitPromise: true });
    return {
      success: true, method: 'api', waited_for_render: !!waitForRender,
      note: 'takeScreenshot() triggered — TradingView will save/show the screenshot via its own UI',
    };
  }

  let clip = undefined;

  if (region === 'chart') {
    const bounds = await evaluate(`
      (function() {
        var root = window.TradingViewApi._activeChartWidgetWV.value()._chartWidget._mainDiv;
        var el = root.querySelector('[data-name="pane-canvas"]') || root.querySelector('canvas');
        if (!el) return null;
        var rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      })()
    `);
    if (bounds) clip = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, scale: 1 };
  } else if (region === 'strategy_tester') {
    const bounds = await evaluate(`
      (function() {
        var el = document.querySelector('[data-name="backtesting"]')
          || document.querySelector('[class*="strategyReport"]');
        if (!el) return null;
        var rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      })()
    `);
    if (bounds) clip = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, scale: 1 };
  }

  if ((region === 'chart' || region === 'strategy_tester') && (!clip || !Number.isFinite(clip.x) || !Number.isFinite(clip.y) || !Number.isFinite(clip.width) || !Number.isFinite(clip.height) || clip.width <= 0 || clip.height <= 0)) {
    throw new Error('Requested screenshot region is unavailable.');
  }
  const params = { format: 'png' };
  if (clip) params.clip = clip;

  const { data } = await client.Page.captureScreenshot(params);
  if (!data) throw new Error('Screenshot was empty.');
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  writeFileSync(filePath, Buffer.from(data, 'base64'));

  return {
    success: true, method: 'cdp', file_path: filePath, region,
    waited_for_render: !!waitForRender,
    size_bytes: Buffer.from(data, 'base64').length,
  };
}
