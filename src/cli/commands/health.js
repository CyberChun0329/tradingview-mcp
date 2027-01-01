import { register } from '../router.js';
import * as core from '../../core/health.js';
import { update } from '../../core/update.js';

register('status', {
  description: 'Check CDP connection to TradingView',
  options: { detailed: { type: 'boolean', description: 'Include a read-only diagnostics report' } },
  handler: (opts) => core.healthCheck({ detailed: opts.detailed }),
});

register('launch', {
  description: 'Reuse or launch TradingView with CDP. Leave existing sessions open.',
  options: {
    port: { type: 'string', short: 'p', description: 'CDP port (default 9222)' },
    'no-kill': { type: 'boolean', description: 'Do not kill existing instances' },
  },
  handler: (opts) => core.launch({
    port: opts.port !== undefined ? Number(opts.port) : undefined,
    kill_existing: false,
  }),
});

register('update', {
  description: 'Update to the latest version (git fast-forward + npm ci if deps changed)',
  handler: () => update({}),
});
