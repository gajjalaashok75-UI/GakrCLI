import type { Command } from '../../commands.js'
import { feature } from 'bun:bundle'

const gateway = {
  type: 'local-jsx',
  name: 'gateway',
  description: 'Manage messaging platform gateway',
  argumentHint: '[status|start|stop|configure]',
  isEnabled: () => feature('MESSAGING_GATEWAY'),
  load: () => import('./gateway.js'),
} satisfies Command

export default gateway
