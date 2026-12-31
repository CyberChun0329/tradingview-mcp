/**
 * Tests for launch() in src/core/health.js.
 * Covers Windows MSIX handling: direct WindowsApps spawn, local-copy fallback
 * when spawn fails or CDP never binds, copy reuse, and classic-path launches.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { launch } from '../src/core/health.js';

const MSIX_EXE = 'C:\\Program Files\\WindowsApps\\TradingView.Desktop_3.1.0.7818_x64__n534cwy3pjxzj\\TradingView.exe';
const LOCAL_COPY_EXE = `${process.env.LOCALAPPDATA ? process.env.LOCALAPPDATA + '\\' : ''}tradingview-mcp\\TradingView.Desktop_3.1.0.7818_x64__n534cwy3pjxzj\\TradingView.exe`;
const CDP_VERSION = JSON.stringify({ Browser: 'Chrome/140', 'User-Agent': 'TVDesktop/3.1.0' });

// ── Mock helpers ─────────────────────────────────────────────────────────

function mockChild({ failWith } = {}) {
  const child = new EventEmitter();
  child.pid = 12345;
  child.unref = () => {};
  if (failWith) queueMicrotask(() => child.emit('error', Object.assign(new Error(failWith), { code: failWith })));
  return child;
}

/**
 * Build a _deps bundle simulating a win32 MSIX environment.
 * @param {object} opts
 *   spawnFailures — spawn paths (substring) that emit EACCES
 *   cdpBindsFor  — spawn paths (substring) after which probeCdp starts succeeding
 *   copyExists   — local copy already present
 */
function msixDeps({ spawnFailures = [], cdpBindsFor = [], copyExists = false } = {}) {
  const state = { spawned: [], copies: [], removed: [], killed: 0, cdpUp: false };
  const deps = {
    platform: 'win32',
    existsSync: (p) => {
      if (p === MSIX_EXE) return true;
      if (p.includes('tradingview-mcp')) return copyExists || state.copies.length > 0;
      return false;
    },
    execSync: (cmd) => {
      if (cmd.includes('Get-AppxPackage')) {
        return 'C:\\Program Files\\WindowsApps\\TradingView.Desktop_3.1.0.7818_x64__n534cwy3pjxzj\n';
      }
      if (cmd.includes('taskkill')) { state.killed++; return ''; }
      throw new Error(`unexpected execSync: ${cmd}`);
    },
    spawn: (exe) => {
      state.spawned.push(exe);
      const fail = spawnFailures.some((s) => exe.includes(s));
      if (!fail && cdpBindsFor.some((s) => exe.includes(s))) state.cdpUp = true;
      return mockChild(fail ? { failWith: 'EACCES' } : {});
    },
    cpSync: (src, dst) => { state.copies.push({ src, dst }); },
    rmSync: (p) => { state.removed.push(p); },
    readdirSync: () => ['TradingView.Desktop_3.0.0.7652_x64__n534cwy3pjxzj'],
    delay: async () => {},
    probeCdp: async () => (state.cdpUp ? CDP_VERSION : null),
  };
  return { deps, state };
}

describe('launch() — MSIX WindowsApps handling', () => {
  it('direct WindowsApps spawn that binds CDP does not copy', async () => {
    const { deps, state } = msixDeps({ cdpBindsFor: ['WindowsApps'] });
    const result = await launch({ _deps: deps });
    assert.equal(result.success, true);
    assert.equal(result.binary, MSIX_EXE);
    assert.equal(result.msix_local_copy, undefined);
    assert.equal(state.copies.length, 0);
    assert.equal(result.cdp_url, 'http://127.0.0.1:9222');
  });

  it('EACCES on direct spawn falls back to local copy', async () => {
    const { deps, state } = msixDeps({ spawnFailures: ['WindowsApps'], cdpBindsFor: ['tradingview-mcp'] });
    const result = await launch({ _deps: deps });
    assert.equal(result.success, true);
    assert.equal(result.msix_local_copy, true);
    assert.equal(result.binary, LOCAL_COPY_EXE);
    assert.equal(state.copies.length, 1);
    assert.match(state.copies[0].src, /WindowsApps/);
    // stale cached version of another release is cleaned up first
    assert.equal(state.removed.length, 1);
    assert.match(state.removed[0], /3\.0\.0\.7652/);
    assert.equal(state.killed, 0);
  });

  it('CDP never binding on direct spawn falls back to local copy', async () => {
    const { deps, state } = msixDeps({ cdpBindsFor: ['tradingview-mcp'] });
    const result = await launch({ _deps: deps });
    assert.equal(result.success, true);
    assert.equal(result.msix_local_copy, true);
    assert.equal(state.spawned.length, 2);
    assert.match(state.spawned[0], /WindowsApps/);
    assert.match(state.spawned[1], /tradingview-mcp/);
  });

  it('reuses an existing local copy without re-copying', async () => {
    const { deps, state } = msixDeps({ spawnFailures: ['WindowsApps'], cdpBindsFor: ['tradingview-mcp'], copyExists: true });
    const result = await launch({ _deps: deps });
    assert.equal(result.success, true);
    assert.equal(result.msix_local_copy, true);
    assert.equal(state.copies.length, 0);
  });

  it('returns cdp_ready:false warning when nothing binds', async () => {
    const { deps } = msixDeps({});
    const result = await launch({ _deps: deps });
    assert.equal(result.success, true);
    assert.equal(result.cdp_ready, false);
    assert.equal(result.msix_local_copy, true);
    assert.ok(result.warning);
  });
});

describe('launch() — classic install path', () => {
  it('launches classic LOCALAPPDATA install without MSIX logic', async t => {
    const old = process.env.LOCALAPPDATA;
    t.after(() => { if (old === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = old; });
    process.env.LOCALAPPDATA = 'C:\\Users\\test\\AppData\\Local';
    const classicExe = `${process.env.LOCALAPPDATA}\\TradingView\\TradingView.exe`;
    const state = { spawned: [], cdpUp: false };
    const deps = {
      platform: 'win32',
      existsSync: (p) => p === classicExe,
      execSync: (cmd) => { if (cmd.includes('taskkill')) return ''; throw new Error(`unexpected: ${cmd}`); },
      spawn: (exe) => { state.spawned.push(exe); state.cdpUp = true; return mockChild(); },
      cpSync: () => { throw new Error('should not copy'); },
      rmSync: () => {},
      readdirSync: () => [],
      delay: async () => {},
      probeCdp: async () => (state.cdpUp ? CDP_VERSION : null),
    };
    const result = await launch({ _deps: deps });
    assert.equal(result.success, true);
    assert.equal(result.binary, classicExe);
    assert.equal(result.msix_local_copy, undefined);
    assert.deepEqual(state.spawned, [classicExe]);
  });

  it('throws a helpful error when TradingView is not found', async () => {
    const deps = {
      platform: 'win32',
      existsSync: () => false,
      execSync: () => { throw new Error('not found'); },
      spawn: () => { throw new Error('should not spawn'); },
      cpSync: () => {}, rmSync: () => {}, readdirSync: () => [],
      delay: async () => {}, probeCdp: async () => null,
    };
    await assert.rejects(() => launch({ _deps: deps }), /TradingView not found/);
  });
});

describe('launch() — macOS', () => {
  const chart = { id: 'a', type: 'page', url: 'https://www.tradingview.com/chart/abc/', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/a' };
  function mac({ running = false, targets, cancel = false, ready = true } = {}) {
    const commands = [];
    const deps = {
      platform: 'darwin', delay: async () => {},
      listTargets: async () => {
        if (targets) return targets;
        throw new Error('fetch failed', { cause: { code: 'ECONNREFUSED' } });
      },
      execSync(cmd) {
        if (cmd.startsWith('/usr/bin/pgrep')) {
          if (!running) throw Object.assign(new Error(), { status: 1 });
          return '123';
        }
        commands.push(cmd);
        if (cmd.startsWith('/usr/bin/osascript')) running = cancel;
        else if (cmd.startsWith('/usr/bin/open') && ready) targets = [chart];
      },
    };
    return { commands, run: options => launch({ ...options, _deps: deps }) };
  }

  it('reuses a ready chart without spawning or quitting', async () => {
    const { commands, run } = mac({ running: true, targets: [chart] });
    assert.equal((await run()).reused, true);
    assert.deepEqual(commands, []);
  });

  it('keeps an ordinary session open until explicitly allowed to restart', async () => {
    const { commands, run } = mac({ running: true });
    for (const kill_existing of [undefined, false, 'false']) {
      assert.equal((await run({ kill_existing })).code, 'CDP_RESTART_REQUIRED');
      assert.deepEqual(commands, []);
    }
    const result = await run({ kill_existing: true, port: 9233 });
    assert.equal(result.cdp_ready, true);
    assert.equal(commands.length, 2);
    assert.match(commands[0], /osascript.*to quit/);
    assert.match(commands[1], /open .*--remote-debugging-address=127\.0\.0\.1 --remote-debugging-port=9233$/);
  });

  it('stops if a normal quit is cancelled or awaiting input', async () => {
    const { commands, run } = mac({ running: true, cancel: true });
    await assert.rejects(run({ kill_existing: true }), /still running/);
    assert.equal(commands.length, 1);
    assert.match(commands[0], /osascript/);
  });

  it('never replaces a responding endpoint without a chart', async () => {
    const { commands, run } = mac({ targets: [] });
    assert.equal((await run({ kill_existing: true })).code, 'CDP_NO_CHART');
    assert.deepEqual(commands, []);
  });

  it('leaves a chart without a debugger endpoint alone', async () => {
    const { commands, run } = mac({ targets: [{ ...chart, webSocketDebuggerUrl: undefined }] });
    assert.equal((await run()).code, 'CDP_ATTACH');
    assert.deepEqual(commands, []);
  });

  it('does not report success on an unresponsive launch', async () => {
    const { commands, run } = mac({ ready: false });
    const result = await run();
    assert.equal(commands.length, 1);
    assert.equal(result.cdp_ready, false);
    assert.equal(result.success, false);
    assert.equal(result.code, 'CDP_TIMEOUT');
  });

  it('validates the port before invoking any command', async () => {
    const { commands, run } = mac();
    for (const port of [0, -1, 65536, 1.5, NaN, '9222']) await assert.rejects(run({ port }), /Invalid CDP port/);
    assert.deepEqual(commands, []);
  });
});
