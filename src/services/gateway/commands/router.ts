import type { EffortValue } from '../../../utils/effort.js'
import type { GatewayBusyMode } from '../types.js'
import { BUILTIN_COMMANDS } from './index.js'
import type {
  GatewayCommand,
  GatewayCommandContext,
  GatewayDeps,
} from './types.js'

export interface ParsedCommand {
  name: string
  args: string
}

export type RoutedAction =
  | { type: 'reply'; text: string }
  | {
      type: 'prompt'
      prompt: string
      mode?: GatewayBusyMode
      model?: string
      effort?: EffortValue
    }

export interface RouterOptions {
  commands?: GatewayCommand[]
  deps?: GatewayDeps
}

/**
 * Parses a slash command. Returns null when the text is not command-shaped
 * (for example a plain message or a file path like /tmp/file.txt).
 */
export function parseCommand(text: string): ParsedCommand | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('/')) return null
  const match =
    /^\/([A-Za-z0-9:_-]+)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(
      trimmed,
    )
  if (!match) return null
  return {
    name: match[1]!.toLowerCase(),
    args: (match[2] ?? '').trim(),
  }
}

export function findBuiltinCommand(
  name: string,
  commands: GatewayCommand[],
): GatewayCommand | undefined {
  const needle = name.toLowerCase()
  return commands.find(
    command =>
      command.name.toLowerCase() === needle ||
      command.aliases?.some(alias => alias.toLowerCase() === needle),
  )
}

export async function handleGatewayText(
  context: GatewayCommandContext,
  text: string,
  options: RouterOptions = {},
): Promise<RoutedAction> {
  const parsed = parseCommand(text)
  if (!parsed) {
    return { type: 'prompt', prompt: text }
  }

  const commands = options.commands ?? BUILTIN_COMMANDS
  const command = findBuiltinCommand(parsed.name, commands)
  if (command) {
    if (command.ownerOnly && context.role !== 'owner') {
      return { type: 'reply', text: 'This command is owner-only.' }
    }
    const outcome = await command.run(context, parsed.args)
    if (typeof outcome === 'string') {
      return { type: 'reply', text: outcome }
    }
    return {
      type: 'prompt',
      prompt: outcome.prompt,
      mode: outcome.mode,
    }
  }

  const deps = options.deps ?? context.deps
  const promptCommand = await deps.findPromptCommand(
    context.config.cwd,
    parsed.name,
  )
  if (promptCommand) {
    const expanded = (await promptCommand.expand(parsed.args)).trim()
    if (!expanded) {
      return {
        type: 'reply',
        text: `/${promptCommand.name} returned no prompt content.`,
      }
    }
    return {
      type: 'prompt',
      prompt: expanded,
      model: promptCommand.model,
      effort: promptCommand.effort,
    }
  }

  return {
    type: 'reply',
    text: `Unknown command: /${parsed.name}. Send /help for the command list.`,
  }
}
