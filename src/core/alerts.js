/**
 * Core alert logic.
 *
 * Alerts are created / listed / deleted through TradingView's pricealerts REST API
 * (https://pricealerts.tradingview.com) using the desktop app's authenticated session.
 * Requests are sent as text/plain so the browser does not issue a CORS preflight that
 * the endpoint rejects. The create/delete bodies must be wrapped in a `payload` object.
 */
import { evaluate, evaluateAsync, safeString, requireFinite } from '../connection.js';

// Map the tool's friendly condition names to TradingView's alert condition types.
const CONDITION_TYPE_MAP = {
  crossing: 'cross', cross: 'cross',
  greater_than: 'greater', greater: 'greater', above: 'greater', '>': 'greater',
  less_than: 'less', less: 'less', below: 'less', '<': 'less',
};

export async function create({ condition, price, message }) {
  const p = requireFinite(price, 'price');
  const key = String(condition ?? 'crossing').trim().toLowerCase();
  const condType = Object.hasOwn(CONDITION_TYPE_MAP, key) && CONDITION_TYPE_MAP[key];
  if (!condType) throw new Error('Unsupported alert condition: ' + condition);

  const before = await list();
  if (!before.success) return { success: false, error: 'Cannot verify alert creation: ' + before.error };
  const created = await evaluate(`
    (function() {
      try {
        var ms = window.TradingViewApi._activeChartWidgetWV.value()._chartWidget.model().mainSeries();
        var sym = (ms.proSymbol && ms.proSymbol()) || (ms.symbol && ms.symbol());
        if (!sym) return { success: false, error: 'Could not read current chart symbol from TradingView' };
        var price = ${JSON.stringify(p)};
        var condType = ${safeString(condType)};
        var msg = ${safeString(message || '')};
        if (!msg) {
          var verb = condType === 'greater' ? 'above' : (condType === 'less' ? 'below' : 'crossing');
          msg = sym.split(':').pop() + ' ' + verb + ' ' + price;
        }
        var cond = { type: condType, frequency: 'on_first_fire', series: [{ type: 'barset' }, { type: 'value', value: price }], resolution: '1' };
        var payload = {
          conditions: [cond],
          symbol: '={"symbol":"' + sym + '"}',
          resolution: '1',
          message: msg,
          sound_file: 'alert/fired', sound_duration: 0,
          popup: true, auto_deactivate: true,
          email: false, sms_over_email: false, mobile_push: true,
          web_hook: null, name: null,
          expiration: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
          active: true, ignore_warnings: true
        };
        var x = new XMLHttpRequest();
        x.open('POST', 'https://pricealerts.tradingview.com/create_alert', false);
        x.withCredentials = true;
        x.setRequestHeader('Content-Type', 'text/plain;charset=UTF-8');
        x.send(JSON.stringify({ payload: payload }));
        var data = {};
        try { data = JSON.parse(x.responseText); } catch (e) {}
        if (data.s === 'ok') {
          return { success: true, source: 'internal_api', symbol: sym, price: price, condition: condType, message: msg, alert_id: (data.r && data.r.alert_id) || null };
        }
        return { success: false, source: 'internal_api', error: (data.err && data.err.code) || data.errmsg || ('HTTP ' + x.status), response: (x.responseText || '').slice(0, 200) };
      } catch (e) {
        return { success: false, source: 'internal_api', error: e.message };
      }
    })()
  `);
  if (!created?.success) return created;
  if (created.alert_id == null) return { ...created, success: false, verified: false, error: 'Alert creation returned no id; outcome not verified' };
  try {
    const listed = await list();
    const verified = listed.success && !before.alerts.some(a => String(a.alert_id) === String(created.alert_id)) && listed.alerts.some(a => String(a.alert_id) === String(created.alert_id));
    return { ...created, success: !!verified, verified: !!verified, ...(!verified && { error: listed.error || 'Created alert not found in readback' }) };
  } catch (err) {
    return { ...created, success: false, verified: false, error: 'Alert readback failed: ' + err.message };
  }
}

export async function list() {
  // Use pricealerts REST API — returns structured data with alert_id, symbol, price, conditions
  const result = await evaluateAsync(`
    fetch('https://pricealerts.tradingview.com/list_alerts', { credentials: 'include' })
      .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function(data) {
        if (data.s !== 'ok' || !Array.isArray(data.r)) return { alerts: [], error: data.errmsg || 'Unexpected response' };
        return {
          alerts: data.r.map(function(a) {
            var sym = '';
            try { sym = JSON.parse(a.symbol.replace(/^=/, '')).symbol || a.symbol; } catch(e) { sym = a.symbol; }
            return {
              alert_id: a.alert_id,
              symbol: sym,
              type: a.type,
              message: a.message,
              active: a.active,
              condition: a.condition,
              resolution: a.resolution,
              created: a.create_time,
              last_fired: a.last_fire_time,
              expiration: a.expiration,
            };
          })
        };
      })
      .catch(function(e) { return { alerts: [], error: e.message }; })
  `);
  if (!result || result.error || !Array.isArray(result.alerts)) return { success: false, source: 'internal_api', error: result?.error || 'Invalid alert list response' };
  return { success: true, alert_count: result.alerts.length, source: 'internal_api', alerts: result.alerts };
}

export async function deleteAlerts({ delete_all, alert_ids, alert_id } = {}) {
  // Reject ambiguous requests and never interpret non-booleans as consent.
  if (delete_all != null && typeof delete_all !== 'boolean') return { success: false, error: 'delete_all must be a boolean' };
  if (delete_all === true && (alert_id != null || (Array.isArray(alert_ids) && alert_ids.length))) {
    return { success: false, error: 'Specify delete_all or alert IDs, not both' };
  }
  // Resolve the set of alert ids to delete.
  let ids = [];
  if (Array.isArray(alert_ids)) ids = ids.concat(alert_ids);
  if (alert_id != null) ids.push(alert_id);
  const listed = await list();
  if (!listed.success) return { success: false, source: 'internal_api', error: 'Cannot list alerts: ' + listed.error };
  if (delete_all === true) ids = listed.alerts.filter(a => a.active === true).map(a => a.alert_id);
  ids = [...new Map(ids.filter(x => x != null).map(x => [String(x), x])).values()];
  const missing = ids.filter(id => !listed.alerts.some(a => String(a.alert_id) === String(id)));
  ids = ids.filter(id => !missing.includes(id));
  if (!ids.length) {
    return { success: false, source: 'internal_api', error: missing.length ? 'No requested alerts found.' : delete_all ? 'No alerts to delete.' : 'Provide delete_all: true or an alert_id to delete.', missing };
  }

  const result = await evaluate(`
    (function() {
      try {
        var x = new XMLHttpRequest();
        x.open('POST', 'https://pricealerts.tradingview.com/delete_alerts', false);
        x.withCredentials = true;
        x.setRequestHeader('Content-Type', 'text/plain;charset=UTF-8');
        x.send(JSON.stringify({ payload: { alert_ids: ${JSON.stringify(ids)} } }));
        var data = {}; try { data = JSON.parse(x.responseText); } catch (e) {}
        return { ok: data.s === 'ok', status: x.status, response: (x.responseText || '').slice(0, 200) };
      } catch (e) { return { ok: false, error: e.message }; }
    })()
  `);
  if (result && result.ok) {
    try {
      const listed = await list();
      if (!listed.success) return { success: false, source: 'internal_api', alert_ids: ids, verified: false, error: 'Delete readback failed: ' + listed.error };
      const remaining = ids.filter(id => listed.alerts.some(a => String(a.alert_id) === String(id)));
      const deleted = ids.filter(id => !remaining.includes(id));
      return { success: remaining.length === 0 && missing.length === 0, source: 'internal_api', deleted_count: deleted.length, alert_ids: ids, remaining, missing, verified: remaining.length === 0 };
    } catch (err) {
      return { success: false, source: 'internal_api', alert_ids: ids, verified: false, error: 'Delete readback failed: ' + err.message };
    }
  }
  return { success: false, source: 'internal_api', alert_ids: ids, error: (result && (result.error || result.response)) || 'delete failed' };
}
