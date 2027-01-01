import { register } from '../router.js';
import * as core from '../../core/tab.js';

register('tab', {
  description: 'Tab management (list, new, close, switch)',
  subcommands: new Map([
    ['list', {
      description: 'List all open chart tabs',
      handler: () => core.list(),
    }],
    ['new', {
      description: 'Open a new chart tab',
      handler: () => core.newTab(),
    }],
    ['close', {
      description: 'Close the current tab',
      handler: () => core.closeTab(),
    }],
    ['switch', {
      description: 'Switch to a tab by index or stable ID',
      options: { 'tab-id': { type: 'string', description: 'Target ID from tv tab list' } },
      handler: (opts, positionals) => core.switchTab({ index: positionals[0], tab_id: opts['tab-id'] }),
    }],
  ]),
});
