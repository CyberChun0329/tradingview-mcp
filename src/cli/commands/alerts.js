import { register } from '../router.js';
import * as core from '../../core/alerts.js';

register('alert', {
  description: 'Alert tools (list, create, delete)',
  subcommands: new Map([
    ['list', {
      description: 'List active alerts',
      handler: () => core.list(),
    }],
    ['create', {
      description: 'Create a price alert',
      options: {
        price: { type: 'string', short: 'p', description: 'Price level' },
        condition: { type: 'string', short: 'c', description: 'Condition: crossing, greater_than, less_than' },
        message: { type: 'string', short: 'm', description: 'Alert message' },
      },
      handler: (opts) => core.create({
        price: Number(opts.price),
        condition: opts.condition || 'crossing',
        message: opts.message,
      }),
    }],
    ['delete', {
      description: 'Delete alerts',
      options: {
        all: { type: 'boolean', description: 'Delete all active alerts' },
        id: { type: 'string', description: 'Alert id to delete (from alert list)' },
      },
      handler: (opts, args) => {
        // parseArgs treats "--all false" as true plus a positional argument.
        if (args.length || Object.keys(opts).length !== 1 || (opts.all !== true && !/^\d+$/.test(opts.id))) {
          throw new Error('Specify either --id ID or --all alone.');
        }
        return core.deleteAlerts({ delete_all: opts.all, alert_id: opts.id ? Number(opts.id) : undefined });
      },
    }],
  ]),
});
