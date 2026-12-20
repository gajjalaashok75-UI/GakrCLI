import type { EffortValue } from '../../../utils/effort.js'
import { OWNER_COMMANDS } from './owner.js'
import type { GatewayCommand, GatewayCommandContext } from './types.js'
import { USER_COMMANDS } from './user.js'

export const BUILTIN_COMMANDS: GatewayCommand[] = [
  ...USER_COMMANDS,
  ...OWNER_COMMANDS,
  {
    name: 'help',
    aliases: ['commands'],
    description: 'Show available commands',
    run: context => getHelpText(context),
  },
]

function formatCommandLine(command: GatewayCommand): string {
  const names = [command.name, ...(command.aliases ?? [])]
    .map(name => `/${name}`)
    .join(', ')
  const args = command.argumentHint ? ` ${command.argumentHint}` : ''
  return `${names}${args} - ${command.description}`
}

export function getHelpText(context: GatewayCommandContext): string {
  const userCommands = BUILTIN_COMMANDS.filter(
    command => !command.ownerOnly,
  ).map(formatCommandLine)
  const sections = [
    'GakrCLI gateway commands',
    '',
    'User commands',
    ...userCommands,
  ]
  if (context.role === 'owner') {
    const ownerCommands = BUILTIN_COMMANDS.filter(
      command => command.ownerOnly,
    ).map(formatCommandLine)
    sections.push('', 'Owner commands', ...ownerCommands)
  }
  sections.push(
    '',
    'Send any other text to talk to the agent.',
    'Skills and prompt commands: send /<name>. Owners can use /skills to list them.',
    'Send /approve or /deny to answer a tool permission request.',
  )
  return sections.join('\n')
}
