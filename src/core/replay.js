/**
 * Core replay mode logic.
 */
import { getClient, evaluateOn, getReplayApi } from '../connection.js';

export const VALID_AUTOPLAY_DELAYS = [100, 143, 200, 300, 1000, 2000, 3000, 5000, 10000];

function wv(path) {
  return `(function(){ var v = ${path}; return (v && typeof v === 'object' && typeof v.value === 'function') ? v.value() : v; })()`;
}

async function _resolve(deps) {
  const client = deps?.evaluate ? null : await getClient();
  const evaluate = deps?.evaluate || (expr => evaluateOn(client, expr, { awaitPromise: true }));
  const rp = await (deps?.getReplayApi || getReplayApi)(evaluate);
  return { evaluate, rp };
}

export async function start({ date, _deps } = {}) {
  const ts = date ? new Date(date).getTime() : null;
  if (Number.isNaN(ts)) throw new Error(`Invalid date: "${date}". Use YYYY-MM-DD format.`);
  const { evaluate, rp } = await _resolve(_deps);
  const available = await evaluate(wv(`${rp}.isReplayAvailable()`));
  if (!available) throw new Error('Replay is not available for the current symbol/timeframe');

  const wasStarted = await evaluate(wv(`${rp}.isReplayStarted()`));
  const previous = wasStarted ? await evaluate(wv(`${rp}.currentDate()`)) : null;
  await evaluate(`${rp}.showReplayToolbar()`);
  // Await both selection paths on the same chart before checking the series.
  await evaluate(date ? `${rp}.selectDate(${ts})` : `${rp}.selectFirstAvailableDate()`);

  // Poll until replay is fully initialized: isReplayStarted AND currentDate is set.
  // selectDate()'s promise resolves before the data series is ready, so we need
  // to wait for currentDate to become non-null before stepping will work.
  for (let i = 0; i < 30; i++) {
    const started = await evaluate(wv(`${rp}.isReplayStarted()`));
    const currentDate = await evaluate(wv(`${rp}.currentDate()`));
    // A reselection can briefly report the previous clock. Desktop may
    // report the previous bar's final second at a day boundary.
    const ms = currentDate < 1e11 ? currentDate * 1000 : currentDate;
    const sameDay = /^\d{4}-\d{2}-\d{2}$/.test(date) && ms >= ts && ms < ts + 86400000;
    const matches = ts === null ? currentDate !== previous :
      Math.abs(ms - ts) <= 1000 || (sameDay && currentDate !== previous);
    if (started && Number.isFinite(currentDate) && matches) {
      return { success: true, replay_started: true, date: date || '(first available)', current_date: currentDate };
    }
    await new Promise(r => setTimeout(r, 250));
  }

  if (!wasStarted) {
    try { await evaluate(`${rp}.stopReplay()`); } catch {}
  }
  throw new Error('Replay failed to start. Check the selected date and timeframe.');
}

export async function step({ _deps } = {}) {
  const { evaluate, rp } = await _resolve(_deps);
  const started = await evaluate(wv(`${rp}.isReplayStarted()`));
  if (!started) throw new Error('Replay is not started. Use replay_start first.');
  const before = await evaluate(wv(`${rp}.currentDate()`));
  if (!Number.isFinite(before)) throw new Error('Replay date is not ready. Check replay_status before stepping.');
  await evaluate(`${rp}.doStep()`);
  // doStep() is async internally — currentDate takes ~500ms to update.
  // Poll until it changes or timeout after 3s.
  for (let i = 0; i < 12; i++) {
    await new Promise(r => setTimeout(r, 250));
    const currentDate = await evaluate(wv(`${rp}.currentDate()`));
    if (Number.isFinite(currentDate) && currentDate > before && await evaluate(wv(`${rp}.isReplayStarted()`))) {
      return { success: true, action: 'step', current_date: currentDate };
    }
  }
  throw new Error('Replay did not advance. Check replay_status before retrying.');
}

export async function autoplay({ speed, _deps } = {}) {
  // Validate BEFORE any CDP calls — invalid values corrupt cloud account state permanently
  if (speed > 0 && !VALID_AUTOPLAY_DELAYS.includes(speed))
    throw new Error(`Invalid autoplay delay ${speed}ms. Valid values: ${VALID_AUTOPLAY_DELAYS.join(', ')}`);

  const { evaluate, rp } = await _resolve(_deps);
  const started = await evaluate(wv(`${rp}.isReplayStarted()`));
  if (!started) throw new Error('Replay is not started. Use replay_start first.');
  if (speed > 0) {
    await evaluate(`${rp}.changeAutoplayDelay(${speed})`);
  }
  await evaluate(`${rp}.toggleAutoplay()`);
  const isAutoplay = await evaluate(wv(`${rp}.isAutoplayStarted()`));
  const currentDelay = await evaluate(wv(`${rp}.autoplayDelay()`));
  return { success: true, autoplay_active: !!isAutoplay, delay_ms: currentDelay };
}

export async function stop({ _deps } = {}) {
  const { evaluate, rp } = await _resolve(_deps);
  const started = await evaluate(wv(`${rp}.isReplayStarted()`));
  if (!started) {
    return { success: true, action: 'already_stopped' };
  }
  await evaluate(`${rp}.stopReplay()`);
  for (let i = 0; i < 12; i++) {
    if (await evaluate(wv(`${rp}.isReplayStarted()`)) === false) {
      return { success: true, action: 'replay_stopped' };
    }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('Replay did not stop. Check replay_status.');
}

export async function trade({ action, _deps }) {
  const { evaluate, rp } = await _resolve(_deps);
  const started = await evaluate(wv(`${rp}.isReplayStarted()`));
  if (!started) throw new Error('Replay is not started. Use replay_start first.');

  if (action === 'buy') await evaluate(`${rp}.buy()`);
  else if (action === 'sell') await evaluate(`${rp}.sell()`);
  else if (action === 'close') await evaluate(`${rp}.closePosition()`);
  else throw new Error('Invalid action. Use: buy, sell, or close');

  const position = await evaluate(wv(`${rp}.position()`));
  const pnl = await evaluate(wv(`${rp}.realizedPL()`));
  return { success: true, action, position, realized_pnl: pnl };
}

export async function status({ _deps } = {}) {
  const { evaluate, rp } = await _resolve(_deps);
  const st = await evaluate(`
    (function() {
      var r = ${rp};
      function unwrap(v) { return (v && typeof v === 'object' && typeof v.value === 'function') ? v.value() : v; }
      return {
        is_replay_available: unwrap(r.isReplayAvailable()),
        is_replay_started: unwrap(r.isReplayStarted()),
        is_autoplay_started: unwrap(r.isAutoplayStarted()),
        replay_mode: unwrap(r.replayMode()),
        current_date: unwrap(r.currentDate()),
        autoplay_delay: unwrap(r.autoplayDelay()),
      };
    })()
  `);
  const pos = await evaluate(wv(`${rp}.position()`));
  const pnl = await evaluate(wv(`${rp}.realizedPL()`));
  return { success: true, ...st, position: pos, realized_pnl: pnl };
}
