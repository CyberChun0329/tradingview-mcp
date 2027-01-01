/**
 * Core UI automation logic.
 */
import { evaluate, evaluateAsync, getClient } from '../connection.js';
import { ensurePineEditorOpen } from './pine.js';

export async function click({ by, value }) {
  const escaped = JSON.stringify(value);
  const result = await evaluate(`
    (function() {
      var by = ${JSON.stringify(by)};
      var value = ${escaped};
      var el = null;
      if (by === 'aria-label') el = document.querySelector('[aria-label="' + value.replace(/"/g, '\\\\"') + '"]');
      else if (by === 'data-name') el = document.querySelector('[data-name="' + value.replace(/"/g, '\\\\"') + '"]');
      else if (by === 'text') {
        var candidates = document.querySelectorAll('button, a, [role="button"], [role="menuitem"], [role="tab"]');
        for (var i = 0; i < candidates.length; i++) {
          var text = candidates[i].textContent.trim();
          if (text === value || text.toLowerCase() === value.toLowerCase()) { el = candidates[i]; break; }
        }
      } else if (by === 'class-contains') el = document.querySelector('[class*="' + value.replace(/"/g, '\\\\"') + '"]');
      if (!el) return { found: false };
      el.click();
      return { found: true, tag: el.tagName.toLowerCase(), text: (el.textContent || '').trim().substring(0, 80), aria_label: el.getAttribute('aria-label') || null, data_name: el.getAttribute('data-name') || null };
    })()
  `);
  if (!result || !result.found) throw new Error('No matching element found for ' + by + '="' + value + '"');
  return { success: true, clicked: result };
}

export async function openPanel({ panel, action }) {
  if (!['pine-editor', 'strategy-tester', 'watchlist', 'alerts', 'trading'].includes(panel) || !['open', 'close', 'toggle'].includes(action)) throw new Error('Invalid panel or action');
  const state = async () => evaluate(`
    (function() {
      var panel = ${JSON.stringify(panel)};
      function visible(el) { return !!(el && el.getClientRects().length && el.offsetWidth !== 0 && el.offsetHeight !== 0); }
      if (panel === 'pine-editor') return Array.from(document.querySelectorAll('.monaco-editor.pine-editor-monaco')).some(visible);
      if (panel === 'strategy-tester') {
        var bar = window.TradingView?.bottomWidgetBar;
        if (!bar?.activeWidgetName || !bar.isVisible) return null;
        // Desktop 4 keeps the tab strip visible when the report is minimized.
        return bar.activeWidgetName() === 'backtesting' && bar.isVisible().value() === true &&
          bar.mode?.().value() !== 'minimized';
      }
      var selectors = {
        watchlist: '[data-name="base-watchlist-widget-button"], [data-name="base"], [aria-label="Watchlist"], [aria-label="Watchlist, details, and news"]',
        alerts: '[data-name="alerts-button"], [data-name="alerts"], [aria-label="Alerts"]',
        trading: '[data-name="trading-button"], [aria-label="Trading Panel"]'
      };
      var buttons = Array.from(document.querySelectorAll(selectors[panel])).filter(visible);
      if (buttons.length !== 1) return null;
      var btn = buttons[0];
      var pressed = btn.getAttribute('aria-pressed');
      var active = pressed === 'true' || btn.classList.contains('isActive') || /(?:^|\\s)(?:is)?active(?:-|\\s|$)/i.test(btn.className || '');
      var right = document.querySelector('[class*="layout__area--right"]');
      return !!(active && visible(right) && right.getBoundingClientRect().width > 50);
    })()
  `);
  const wasOpen = await state();
  if (wasOpen === null || wasOpen === undefined) throw new Error('Panel state cannot be identified.');
  const wantOpen = action === 'toggle' ? !wasOpen : action === 'open';
  if (wasOpen === wantOpen) return { success: true, panel, action, was_open: wasOpen, performed: wasOpen ? 'already_open' : 'already_closed' };
  if (panel === 'pine-editor' && wantOpen) {
    if (!await ensurePineEditorOpen()) throw new Error('Pine Editor could not be opened.');
  } else {
    const performed = await evaluate(`
      (function() {
        var panel = ${JSON.stringify(panel)}, open = ${JSON.stringify(wantOpen)};
        function visible(el) { return !!(el && el.getClientRects().length && el.offsetWidth !== 0 && el.offsetHeight !== 0); }
        if (panel === 'pine-editor') {
          var editors = Array.from(document.querySelectorAll('.monaco-editor.pine-editor-monaco')).filter(visible);
          if (editors.length !== 1) return false;
          var api = window.TradingViewApi?._pineEditorApi;
          var owners = [api?.getDialogFacade?.(), api?.getBottomFacade?.()].filter(f => f?._editorRef?.current?._editor?.getDomNode?.() === editors[0]);
          if (owners.length !== 1 || owners[0].isModified?.() !== false) return false;
          var container = editors[0].closest('[data-name="pine-dialog"], [role="dialog"], [data-name="pine-editor"], .pine-editor-container')
            || editors[0].closest('.tv-script-widget')?.closest('[class*="panel-"]');
          if (!container) return false;
          var buttons = Array.from(container.querySelectorAll('button[aria-label="关闭"], button[aria-label="Close"], [role="button"][aria-label="Close"]')).filter(visible);
          if (buttons.length !== 1) return false;
          buttons[0].click(); return true;
        }
        if (panel === 'strategy-tester') {
          var bwb = window.TradingView && window.TradingView.bottomWidgetBar;
          if (open && typeof bwb?.showWidget === 'function') { bwb.showWidget('backtesting'); return true; }
          if (!open && typeof bwb?.close === 'function' && typeof bwb.activeWidgetName === 'function' && bwb.activeWidgetName() === 'backtesting' && bwb.isVisible().value() === true) { bwb.close(); return true; }
          return false;
        }
        var selectors = {
          watchlist: '[data-name="base-watchlist-widget-button"], [data-name="base"], [aria-label="Watchlist"], [aria-label="Watchlist, details, and news"]',
          alerts: '[data-name="alerts-button"], [data-name="alerts"], [aria-label="Alerts"]',
          trading: '[data-name="trading-button"], [aria-label="Trading Panel"]'
        };
        var buttons = Array.from(document.querySelectorAll(selectors[panel])).filter(visible);
        if (buttons.length !== 1) return false;
        buttons[0].click(); return true;
      })()
    `);
    if (!performed) throw new Error('Panel control cannot be safely identified.');
  }
  for (let i = 0; i < 20; i++) {
    if (await state() === wantOpen) return { success: true, panel, action, was_open: wasOpen, performed: wantOpen ? 'opened' : 'closed' };
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('Panel state could not be verified after the action.');
}

export async function fullscreen() {
  const result = await evaluateAsync(`
    (async function() {
      var api = window.TradingViewApi, collection = api && api._chartWidgetCollection;
      if (!collection || typeof collection.fullscreen !== 'function' || typeof collection.fullscreenable !== 'function') throw new Error('Fullscreen state unavailable.');
      var before = collection.fullscreen().value();
      if (typeof before !== 'boolean' || !collection.fullscreenable().value()) throw new Error('Fullscreen is unavailable.');
      var method = before ? 'exitFullscreen' : 'startFullscreen';
      if (typeof api[method] !== 'function') throw new Error('Fullscreen control unavailable.');
      await api[method]();
      for (var i = 0; i < 20; i++) {
        if (collection.fullscreen().value() === !before) return { success: true, action: 'fullscreen_toggled' };
        await new Promise(function(resolve) { setTimeout(resolve, 100); });
      }
      throw new Error('Fullscreen state could not be verified.');
    })()
  `);
  return result;
}

export async function layoutList() {
  const layouts = await evaluateAsync(`
    new Promise(function(resolve) {
      var timer = setTimeout(function() { resolve({layouts: [], error: 'getSavedCharts timed out'}); }, 5000);
      try {
        window.TradingViewApi.getSavedCharts(function(charts) {
          clearTimeout(timer);
          try {
            if (!charts || !Array.isArray(charts)) { resolve({layouts: [], source: 'internal_api', error: 'getSavedCharts returned no data'}); return; }
            var result = charts.map(function(c) { return { id: c.id ?? c.chartId ?? c.url ?? null, layout_uid: c.url ?? c.image_url ?? null, name: c.name || c.title || 'Untitled', symbol: c.symbol || null, resolution: c.resolution || null, modified: c.timestamp || c.modified || null }; });
            resolve({layouts: result, source: 'internal_api'});
          } catch(e) { resolve({layouts: [], source: 'internal_api', error: e.message}); }
        });
      } catch(e) { clearTimeout(timer); resolve({layouts: [], source: 'internal_api', error: e.message}); }
    })
  `);
  if (layouts?.error || !Array.isArray(layouts?.layouts)) throw new Error(layouts?.error || 'Invalid layout list response');
  return { success: true, layout_count: layouts.layouts.length, source: layouts.source, layouts: layouts.layouts };
}

export async function layoutSwitch({ name }) {
  if (typeof name !== 'string' || !name.trim()) throw new Error('Layout name or ID is required.');
  const result = await evaluateAsync(`
    new Promise(function(resolve) {
      var done = false;
      function finish(value) { if (!done) { done = true; clearTimeout(timer); resolve(value); } }
      var timer = setTimeout(function() { finish({error: 'Layout switch timed out or could not be verified; check the current chart and any dialog.'}); }, 6000);
      try {
        var target = ${JSON.stringify(name)};
        var api = window.TradingViewApi;
        if (!api || typeof api.getSavedCharts !== 'function' || typeof api.loadChartFromServer !== 'function' || typeof api.hasChartChanges !== 'function' || typeof api.shouldBeSaved !== 'function' || typeof api.layoutId !== 'function') { finish({error: 'Layout API unavailable'}); return; }
        api.getSavedCharts(function(charts) {
          if (done) return;
          try {
            if (!Array.isArray(charts)) { finish({error: 'getSavedCharts returned no data'}); return; }
            var matches = charts.filter(function(c) { return String(c.id ?? c.chartId ?? '') === target || String(c.url ?? c.image_url ?? '') === target || String(c.name ?? c.title ?? '').toLowerCase() === target.toLowerCase(); });
            if (!matches.length && !/^\\d+$/.test(target)) {
              matches = charts.filter(c => String(c.name ?? c.title ?? '').toLowerCase().includes(target.toLowerCase()));
            }
            if (matches.length !== 1) { finish({error: matches.length ? 'Layout name or ID is ambiguous.' : 'Layout not found.'}); return; }
            var match = matches[0], id = match.id ?? match.chartId ?? match.url;
            var uid = match.url ?? match.image_url ?? id;
            if (id === null || id === undefined || String(id) === '') { finish({error: 'Layout has no ID.'}); return; }
            var changes = api.hasChartChanges();
            if ((typeof changes?.value === 'function' ? changes.value() : changes) !== false || api.shouldBeSaved() !== false) { finish({error: 'Current layout has unsaved changes or its state is unknown; save it before switching.'}); return; }
            if (String(api.layoutId()) === String(uid)) { finish({success: true, id: id, name: match.name || match.title, source: 'internal_api', unchanged: true}); return; }
            var loadResolved = false;
            function verify() {
              if (done) return;
              try {
                var dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(function(el) { return el.getClientRects().length; });
                if (dialogs.some(function(el) { return /unsaved|discard|don.t save|open anyway|未保存|放弃更改|不保存/i.test(el.textContent || ''); })) { finish({error: 'Unsaved changes require user action; dialog left open.'}); return; }
                var current = api.layoutId();
                if (loadResolved && String(current) === String(uid)) { finish({success: true, id: id, name: match.name || match.title, source: 'internal_api'}); return; }
                setTimeout(verify, 100);
              } catch (e) { finish({error: 'Layout readback failed: ' + (e && e.message || String(e))}); }
            }
            // Desktop 4 takes the saved-chart record and exposes its URL token via layoutId().
            var pending = api.loadChartFromServer(match.url ? match : id);
            Promise.resolve(pending).then(function() { loadResolved = true; }, function(e) { finish({error: 'Layout load failed: ' + (e && e.message || String(e))}); });
            setTimeout(verify, 100);
          } catch (e) { finish({error: e.message}); }
        });
      } catch (e) { finish({error: e.message}); }
    })
  `);
  if (!result?.success) throw new Error(result?.error || 'Unknown error switching layout');
  return { success: true, layout: result.name || name, layout_id: result.id, source: result.source, action: result.unchanged ? 'unchanged' : 'switched', unsaved_dialog_dismissed: false };
}

export async function keyboard({ key, modifiers }) {
  const c = await getClient();
  let mod = 0;
  if (modifiers) {
    if (modifiers.includes('alt')) mod |= 1;
    if (modifiers.includes('ctrl')) mod |= 2;
    if (modifiers.includes('meta')) mod |= 4;
    if (modifiers.includes('shift')) mod |= 8;
  }
  const keyMap = {
    'Enter': { code: 'Enter', vk: 13 }, 'Escape': { code: 'Escape', vk: 27 }, 'Tab': { code: 'Tab', vk: 9 },
    'Backspace': { code: 'Backspace', vk: 8 }, 'Delete': { code: 'Delete', vk: 46 },
    'ArrowUp': { code: 'ArrowUp', vk: 38 }, 'ArrowDown': { code: 'ArrowDown', vk: 40 },
    'ArrowLeft': { code: 'ArrowLeft', vk: 37 }, 'ArrowRight': { code: 'ArrowRight', vk: 39 },
    'Space': { code: 'Space', vk: 32 }, 'Home': { code: 'Home', vk: 36 }, 'End': { code: 'End', vk: 35 },
    'PageUp': { code: 'PageUp', vk: 33 }, 'PageDown': { code: 'PageDown', vk: 34 },
    'F1': { code: 'F1', vk: 112 }, 'F2': { code: 'F2', vk: 113 }, 'F5': { code: 'F5', vk: 116 },
  };
  const mapped = keyMap[key] || { code: 'Key' + key.toUpperCase(), vk: key.toUpperCase().charCodeAt(0) };
  await c.Input.dispatchKeyEvent({ type: 'keyDown', modifiers: mod, key, code: mapped.code, windowsVirtualKeyCode: mapped.vk });
  await c.Input.dispatchKeyEvent({ type: 'keyUp', key, code: mapped.code });
  return { success: true, key, modifiers: modifiers || [] };
}

export async function typeText({ text }) {
  const c = await getClient();
  await c.Input.insertText({ text });
  return { success: true, typed: text.substring(0, 100), length: text.length };
}

export async function hover({ by, value }) {
  const coords = await evaluate(`
    (function() {
      var by = ${JSON.stringify(by)};
      var value = ${JSON.stringify(value)};
      var el = null;
      if (by === 'aria-label') {
        el = document.querySelector('[aria-label="' + value.replace(/"/g, '\\\\"') + '"]');
        if (!el) el = document.querySelector('[aria-label*="' + value.replace(/"/g, '\\\\"') + '"]');
      }
      else if (by === 'data-name') el = document.querySelector('[data-name="' + value.replace(/"/g, '\\\\"') + '"]');
      else if (by === 'text') {
        var candidates = document.querySelectorAll('button, a, [role="button"], [role="menuitem"], [role="tab"], span, div');
        for (var i = 0; i < candidates.length; i++) { var text = candidates[i].textContent.trim(); if (text === value || text.toLowerCase() === value.toLowerCase()) { el = candidates[i]; break; } }
      } else if (by === 'class-contains') el = document.querySelector('[class*="' + value.replace(/"/g, '\\\\"') + '"]');
      if (!el) return null;
      var rect = el.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, tag: el.tagName.toLowerCase() };
    })()
  `);
  if (!coords) throw new Error('Element not found for ' + by + '="' + value + '"');
  const c = await getClient();
  await c.Input.dispatchMouseEvent({ type: 'mouseMoved', x: coords.x, y: coords.y });
  return { success: true, hovered: { by, value, tag: coords.tag, x: coords.x, y: coords.y } };
}

export async function scroll({ direction, amount }) {
  const c = await getClient();
  const px = amount || 300;
  const center = await evaluate(`
    (function() {
      var el = document.querySelector('[data-name="pane-canvas"]') || document.querySelector('[class*="chart-container"]') || document.querySelector('canvas');
      if (!el) return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
      var rect = el.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()
  `);
  let deltaX = 0, deltaY = 0;
  if (direction === 'up') deltaY = -px; else if (direction === 'down') deltaY = px;
  else if (direction === 'left') deltaX = -px; else if (direction === 'right') deltaX = px;
  await c.Input.dispatchMouseEvent({ type: 'mouseWheel', x: center.x, y: center.y, deltaX, deltaY });
  return { success: true, direction, amount: px };
}

export async function mouseClick({ x, y, button, double_click }) {
  const c = await getClient();
  const btn = button === 'right' ? 'right' : button === 'middle' ? 'middle' : 'left';
  const btnNum = btn === 'right' ? 2 : btn === 'middle' ? 1 : 0;
  await c.Input.dispatchMouseEvent({ type: 'mouseMoved', x, y });
  await c.Input.dispatchMouseEvent({ type: 'mousePressed', x, y, button: btn, buttons: btnNum, clickCount: 1 });
  await c.Input.dispatchMouseEvent({ type: 'mouseReleased', x, y, button: btn });
  if (double_click) {
    await new Promise(r => setTimeout(r, 50));
    await c.Input.dispatchMouseEvent({ type: 'mousePressed', x, y, button: btn, buttons: btnNum, clickCount: 2 });
    await c.Input.dispatchMouseEvent({ type: 'mouseReleased', x, y, button: btn });
  }
  return { success: true, x, y, button: btn, double_click: !!double_click };
}

export async function findElement({ query, strategy }) {
  const strat = strategy || 'text';
  const results = await evaluate(`
    (function() {
      var query = ${JSON.stringify(query)};
      var strategy = ${JSON.stringify(strat)};
      var results = [];
      if (strategy === 'css') {
        var els = document.querySelectorAll(query);
        for (var i = 0; i < Math.min(els.length, 20); i++) {
          var rect = els[i].getBoundingClientRect();
          results.push({ tag: els[i].tagName.toLowerCase(), text: (els[i].textContent || '').trim().substring(0, 80), aria_label: els[i].getAttribute('aria-label') || null, data_name: els[i].getAttribute('data-name') || null, x: rect.x, y: rect.y, width: rect.width, height: rect.height, visible: els[i].offsetParent !== null });
        }
      } else if (strategy === 'aria-label') {
        var els = document.querySelectorAll('[aria-label*="' + query.replace(/"/g, '\\\\"') + '"]');
        for (var i = 0; i < Math.min(els.length, 20); i++) {
          var rect = els[i].getBoundingClientRect();
          results.push({ tag: els[i].tagName.toLowerCase(), text: (els[i].textContent || '').trim().substring(0, 80), aria_label: els[i].getAttribute('aria-label') || null, data_name: els[i].getAttribute('data-name') || null, x: rect.x, y: rect.y, width: rect.width, height: rect.height, visible: els[i].offsetParent !== null });
        }
      } else {
        var all = document.querySelectorAll('button, a, [role="button"], [role="menuitem"], [role="tab"], input, select, label, span, div, h1, h2, h3, h4');
        for (var i = 0; i < all.length; i++) {
          var text = all[i].textContent.trim();
          if (text.toLowerCase().indexOf(query.toLowerCase()) !== -1 && text.length < 200) {
            var rect = all[i].getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
              results.push({ tag: all[i].tagName.toLowerCase(), text: text.substring(0, 80), aria_label: all[i].getAttribute('aria-label') || null, data_name: all[i].getAttribute('data-name') || null, x: rect.x, y: rect.y, width: rect.width, height: rect.height, visible: all[i].offsetParent !== null });
              if (results.length >= 20) break;
            }
          }
        }
      }
      return results;
    })()
  `);
  return { success: true, query, strategy: strat, count: results?.length || 0, elements: results || [] };
}

export async function uiEvaluate({ expression }) {
  const result = await evaluateAsync(expression);
  return { success: true, result };
}
