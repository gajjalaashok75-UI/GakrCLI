import type { Command } from '../../commands.js'

const artifactsCommand = {
  type: 'local-jsx',
  name: 'artifacts',
  description:
    'List artifacts uploaded or published in this session',
  isEnabled: () => true,
  load: () => import('./artifacts.js'),
} satisfies Command

export default artifactsCommand
