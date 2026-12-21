import type { Command } from '../../commands.js'

const artifactsCommand = {
  type: 'local-jsx',
  name: 'artifacts',
  description:
    'View session artifacts and configure publish backends',
  isEnabled: () => true,
  load: () => import('./artifacts.js'),
} satisfies Command

export default artifactsCommand
