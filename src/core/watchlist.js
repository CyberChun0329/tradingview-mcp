/**
 * Core watchlist logic.
 * Reads via DOM rows (panel auto-opened when needed). Removal uses
 * TradingView's symbols_list REST API from the page context (cookie auth),
 * mirroring the proven alerts REST pattern. Add drives the Add-symbol
 * search UI so bare tickers resolve the same way they do for a human.
 */
import { evaluate, evaluateAsync, getClient } from '../connection.js';

// TV renamed the right-rail button: current builds use data-name="base" with
// aria-label "Watchlist, details, and news"; older builds used
// data-name="base-watchlist-widget-button" / aria-label "Watchlist".
const WL_BUTTON_JS = `(document.querySelector('[data-name="base-watchlist-widget-button"], button[data-name="base"]')
  || document.querySelector('[aria-label="Watchlist, details, and news"]')
  || document.querySelector('[aria-label^="Watchlist"]'))`;

// The watchlist widget lazy-loads after the panel opens; a fixed 500ms wait
// raced it (issue #164). Poll until its Add-symbol button or rows exist.
async function ensureWatchlistOpen(maxWaitMs = 5000) {
  const state = await evaluate(`
    (function() {
      var btn = ${WL_BUTTON_JS};
      if (!btn) return { error: 'Watchlist button not found' };
      var pressed = btn.getAttribute('aria-pressed') === 'true';
      var widgetReady = !!(document.querySelector('[data-name="add-symbol-button"]')
        || document.querySelector('[class*="layout__area--right"] [data-symbol-full]'));
      if (!pressed || !widgetReady) { if (!pressed) btn.click(); return { opened: !pressed }; }
      return { opened: false, ready: true };
    })()
  `);
  if (state?.error) throw new Error(state.error);
  if (state?.ready) return { opened: false };

  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const ready = await evaluate(`
      !!(document.querySelector('[data-name="add-symbol-button"]')
        || document.querySelector('[class*="layout__area--right"] [data-symbol-full]'))
    `);
    if (ready) return { opened: !!state?.opened };
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('Watchlist panel did not become ready. Is a watchlist widget configured in the right panel?');
}

// Active watchlist metadata (id, name, symbols) read from the React fiber
// tree — needed for the REST endpoints. Approach from PR #65.
async function getActiveListInfo() {
  return evaluate(`
    (function() {
      var panel = document.querySelector('[class*="layout__area--right"]');
      if (!panel) return null;
      // Rows can be absent when the list is empty. Anchor each probe in the
      // active panel, including its add button and container.
      var candidates = Array.from(panel.querySelectorAll('[data-symbol-full], [data-name="add-symbol-button"]'));
      candidates.push(panel);
      for (var i = 0; i < candidates.length; i++) {
        var node = candidates[i];
        var reactKey = Object.keys(node).find(function(k) { return k.indexOf('__reactFiber') === 0; });
        var fiber = reactKey && node[reactKey];
        var count = 0;
        while (fiber && count < 45) {
          var cur = fiber.memoizedProps && fiber.memoizedProps.current;
          if (cur && cur.id != null && Array.isArray(cur.symbols)
              && cur.symbols.every(function(s) { return typeof s === 'string'; })) {
            return { id: cur.id, name: cur.name, symbols: cur.symbols };
          }
          fiber = fiber.return;
          count++;
        }
      }
      return null;
    })()
  `);
}

export async function get() {
  await ensureWatchlistOpen();

  // Positional cell mapping (name, last, change, change%, volume) with
  // Unicode-minus normalization. The old regex classifier dropped every
  // negative value (TV renders U+2212, not ASCII '-') and all tick-notation
  // prices like 106'28'7 — issue #111.
  const data = await evaluate(`
    (function() {
      function norm(t) { return t.replace(/\\u2212/g, '-').trim(); }
      var container = document.querySelector('[class*="layout__area--right"]');
      if (!container) return { symbols: [], source: 'no_container' };
      var results = [];
      var seen = {};
      var symbolEls = container.querySelectorAll('[data-symbol-full]');
      for (var i = 0; i < symbolEls.length; i++) {
        var sym = symbolEls[i].getAttribute('data-symbol-full');
        if (!sym || seen[sym]) continue;
        seen[sym] = true;
        var row = symbolEls[i].closest('[class*="row"]') || symbolEls[i].parentElement;
        var cells = row ? row.querySelectorAll('[class*="cell"], [class*="column"]') : [];
        var texts = [];
        for (var j = 0; j < cells.length; j++) texts.push(norm(cells[j].textContent));
        results.push({
          symbol: sym,
          last: texts[1] || null,
          change: texts[2] || null,
          change_percent: texts[3] || null,
          volume: texts[4] || null,
        });
      }
      return { symbols: results, source: results.length ? 'dom_rows' : 'empty' };
    })()
  `);

  if (!data || data.source === 'no_container' || !Array.isArray(data.symbols)) return { success: false, error: 'Watchlist container unavailable' };
  const listInfo = await getActiveListInfo();
  // Metadata holds the complete list even when DOM rows are virtualized.
  const rows = new Map(data.symbols.map(row => [row.symbol, row]));
  const symbols = listInfo ? listInfo.symbols.map(symbol => rows.get(symbol) || { symbol, last: null, change: null, change_percent: null, volume: null }) : data.symbols;
  return {
    success: true,
    count: symbols.length,
    source: listInfo ? 'list_metadata' : data.source,
    ...(listInfo && { list_id: listInfo.id, list_name: listInfo.name }),
    symbols,
  };
}

export async function add({ symbol }) {
  const c = await getClient();
  await ensureWatchlistOpen();

  const before = await getActiveListInfo();
  if (!before) return { success: false, symbol, action: 'not_verified', error: 'Cannot read active watchlist metadata before adding' };
  const matches = s => symbol.includes(':') ? s.toUpperCase() === symbol.toUpperCase() : s.split(':').pop().toUpperCase() === symbol.toUpperCase();
  const existing = before.symbols.find(matches);
  if (existing) return { success: true, symbol, added_as: existing, action: 'already_present' };

  const addClicked = await evaluate(`
    (function() {
      var btn = document.querySelector('[data-name="add-symbol-button"]')
        || document.querySelector('[aria-label="Add symbol"]')
        || document.querySelector('[aria-label*="Add symbol"]');
      if (!btn || btn.offsetParent === null) return { found: false };
      btn.click();
      return { found: true };
    })()
  `);
  if (!addClicked?.found) throw new Error('Add symbol button not found in watchlist panel');
  await new Promise(r => setTimeout(r, 400));

  await c.Input.insertText({ text: symbol });
  await new Promise(r => setTimeout(r, 700));
  await c.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await c.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter' });
  await new Promise(r => setTimeout(r, 400));
  await c.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await c.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape' });
  await new Promise(r => setTimeout(r, 400));

  // Read the same list's complete metadata, not just a potentially virtualized row.
  const after = await getActiveListInfo();
  const verified = after && String(after.id) === String(before.id) && after.symbols.find(matches);
  return { success: !!verified, symbol, added_as: verified || null, action: verified ? 'added' : 'not_verified' };
}

export async function addBulk({ symbols }) {
  const results = [];
  for (const symbol of symbols) {
    try {
      const r = await add({ symbol });
      results.push({ symbol, success: r.success, added_as: r.added_as, action: r.action });
    } catch (err) {
      results.push({ symbol, success: false, error: err.message });
    }
  }
  const added = results.filter(r => r.success && r.action === 'added').length;
  const failed = results.filter(r => !r.success).length;
  return { success: results.length > 0 && failed === 0, added, failed, results };
}

export async function remove({ symbols }) {
  await ensureWatchlistOpen();
  const listInfo = await getActiveListInfo();
  if (!listInfo) throw new Error('Cannot read active watchlist metadata (React fiber probe failed)');

  // Match requested symbols (bare or EXCHANGE:SYMBOL) against the list.
  const toRemove = [];
  const skipped = [];
  for (const sym of symbols) {
    if (sym.includes(':')) {
      const match = listInfo.symbols.find(s => s.toUpperCase() === sym.toUpperCase());
      if (match) toRemove.push(match);
      else skipped.push(sym);
    } else {
      const matches = listInfo.symbols.filter(s => s.split(':').pop().toUpperCase() === sym.toUpperCase());
      if (matches.length === 1) toRemove.push(matches[0]);
      else skipped.push(sym);
    }
  }
  const unique = [...new Set(toRemove)];
  toRemove.splice(0, toRemove.length, ...unique);
  if (!toRemove.length) {
    return { success: false, removed: [], skipped, error: 'No matching symbols in the active watchlist' };
  }

  // Page-context fetch — browser attaches session cookies automatically.
  const resp = await evaluateAsync(`
    fetch('https://www.tradingview.com/api/v1/symbols_list/custom/' + ${JSON.stringify(listInfo.id)} + '/remove/', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify(${JSON.stringify(toRemove)}),
    })
      .then(function(r) { return r.text().then(function(t) { return { status: r.status, ok: r.ok, body: t.substring(0, 300) }; }); })
      .catch(function(e) { return { status: 0, ok: false, body: String(e) }; })
  `);

  if (!resp?.ok) {
    throw new Error(`Watchlist remove REST call failed (HTTP ${resp?.status}): ${resp?.body}`);
  }

  // The desktop widget doesn't live-sync API removals — remount it by
  // toggling the panel, then verify the rows are actually gone.
  await evaluate(`(function() { var btn = ${WL_BUTTON_JS}; if (btn) btn.click(); })()`);
  await new Promise(r => setTimeout(r, 400));
  await evaluate(`(function() { var btn = ${WL_BUTTON_JS}; if (btn) btn.click(); })()`);

  // Require complete metadata from the same list after remount.
  let after = null;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 500));
    after = await getActiveListInfo();
    if (after && String(after.id) === String(listInfo.id) && Array.isArray(after.symbols)
        && !toRemove.some(s => after.symbols.includes(s))) break;
  }
  const valid = after && String(after.id) === String(listInfo.id) && Array.isArray(after.symbols);
  const removed = valid ? toRemove.filter(s => !after.symbols.includes(s)) : [];
  const remaining = valid ? toRemove.filter(s => after.symbols.includes(s)) : toRemove;
  const verified = !!valid && remaining.length === 0;
  return {
    success: verified && skipped.length === 0, removed, remaining, skipped, verified,
    ...(!verified && { error: 'Removal could not be fully verified' }),
    list_id: listInfo.id, list_name: listInfo.name, api: 'rest',
  };
}
