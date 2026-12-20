import {
  approvePairing,
  denyPairing,
  formatPendingUser,
} from '../access.js'
import type {
  ChatSessionState,
  GatewayBusyMode,
  GatewayPermissionMode,
} from '../types.js'
import type { GatewayCommand, GatewayCommandContext } from './types.js'

const EFFORT_LEVELS = ['low', 'medium', 'high', 'max', 'xhigh'] as const

function formatUserLabel(context: GatewayCommandContext): string {
  const name =
    context.displayName || context.username || context.userId
  const username = context.username ? ` @${context.username}` : ''
  return `${name}${username} (ID ${context.userId})`
}

function normalizePermissionMode(
  input: string,
): GatewayPermissionMode | null {
  switch (input.trim().toLowerCase()) {
    case 'interactive':
    case 'default':
    case 'ask':
      return 'interactive'
    case 'acceptedits':
    case 'accept-edits':
    case 'accept_edits':
      return 'acceptEdits'
    case 'plan':
      return 'plan'
    default:
      return null
  }
}

const startCommand: GatewayCommand = {
  name: 'start',
  description: 'Show the welcome message',
  run: context =>
    `GakrCLI gateway bot is ready.\nRole: ${context.role}\nSend /help to see commands, or send a message to start.`,
}

const pingCommand: GatewayCommand = {
  name: 'ping',
  description: 'Check that the bot is responsive',
  run: () => 'pong',
}

const whoamiCommand: GatewayCommand = {
  name: 'whoami',
  description: 'Show your user id, chat id, and role',
  run: context =>
    [
      `User: ${formatUserLabel(context)}`,
      `Role: ${context.role}`,
      `Platform: ${context.platform}`,
      `Chat ID: ${context.chatId}`,
    ].join('\n'),
}

const statusCommand: GatewayCommand = {
  name: 'status',
  description: 'Show this chat and gateway status',
  run: context => {
    const session = context.getSession()
    const approval = context.getApproval()
    const autoApprove = approval.autoApprove ?? context.config.autoApprove
    return [
      `Platform: ${context.platform}`,
      `Role: ${context.role}`,
      `Session: ${session?.sessionId ?? '(new on next message)'}`,
      `Model: ${session?.model ?? '(default)'}`,
      `Effort: ${session?.effort ?? 'auto'}`,
      `Permission mode: ${session?.permissionMode ?? context.config.permissionMode}`,
      `Auto-approve: ${autoApprove ? 'on' : 'off'}`,
      `Busy: ${context.active ? 'yes' : 'no'}`,
      `Busy mode: ${session?.busyMode ?? 'steer'}`,
      `Queued prompts: ${context.getQueue().length}`,
      `Working directory: ${session?.cwd ?? context.config.cwd}`,
    ].join('\n')
  },
}

const newCommand: GatewayCommand = {
  name: 'new',
  aliases: ['clear', 'reset'],
  description: 'Start a new session for this chat',
  run: context => {
    if (context.active) {
      return 'A turn is still running. Send /stop first.'
    }
    const session = context.clearSession()
    return `Started a new session: ${session.sessionId}`
  },
}

const stopCommand: GatewayCommand = {
  name: 'stop',
  description: 'Stop the current agent turn',
  run: context =>
    context.stopTurn()
      ? 'Stopped the current turn.'
      : 'No turn is running.',
}

const sessionsCommand: GatewayCommand = {
  name: 'sessions',
  description: 'List your sessions',
  run: context => {
    const entries = context
      .listSessions()
      .filter(session => session.userId === context.userId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    if (entries.length === 0) return 'No sessions yet.'
    const currentId = context.getSession()?.sessionId
    const lines = entries.map((session, index) => {
      const current = session.sessionId === currentId ? ' (current)' : ''
      const title = session.title ? ` - ${session.title}` : ''
      const model = session.model ? `, model ${session.model}` : ''
      return `${index + 1}. ${session.sessionId}${current}${title}\n   updated ${session.updatedAt}${model}`
    })
    return `Your sessions:\n${lines.join('\n')}`
  },
}

const resumeCommand: GatewayCommand = {
  name: 'resume',
  description: 'Resume one of your sessions',
  argumentHint: '<number|session-id>',
  run: (context, args) => {
    const arg = args.trim()
    if (!arg) return 'Usage: /resume <number|session-id>. Send /sessions to list them.'
    if (context.active) {
      return 'A turn is still running. Send /stop first.'
    }
    const entries = context
      .listSessions()
      .filter(session => session.userId === context.userId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

    let match: ChatSessionState | undefined
    if (/^\d+$/.test(arg)) {
      match = entries[Number(arg) - 1]
    } else {
      match =
        entries.find(session => session.sessionId === arg) ??
        entries.find(session => session.sessionId.startsWith(arg))
    }
    if (!match) {
      return 'Session not found. Send /sessions to list your sessions.'
    }
    context.updateSession({
      sessionId: match.sessionId,
      model: match.model,
      effort: match.effort,
      permissionMode: match.permissionMode,
      busyMode: match.busyMode,
      cwd: match.cwd,
      title: match.title,
    })
    return `Resumed session ${match.sessionId}.`
  },
}

const modelCommand: GatewayCommand = {
  name: 'model',
  description: 'Show or set the model for this chat',
  argumentHint: '[model-name|default]',
  run: async (context, args) => {
    const arg = args.trim()
    if (!arg) {
      const current = context.getSession()?.model ?? '(default)'
      const options = await context.deps.listModels()
      const list =
        options.length > 0 ? options.join(', ') : '(none configured)'
      return `Model: ${current}\nAvailable: ${list}\nUse /model <name> or /model default.`
    }
    if (arg.toLowerCase() === 'default' || arg.toLowerCase() === 'reset') {
      context.updateSession({ model: undefined })
      return 'Model reset to default for this chat.'
    }
    context.updateSession({ model: arg })
    return `Model set to ${arg} for this chat.`
  },
}

const effortCommand: GatewayCommand = {
  name: 'effort',
  description: 'Show or set reasoning effort for this chat',
  argumentHint: '[low|medium|high|max|xhigh|auto]',
  run: (context, args) => {
    const arg = args.trim().toLowerCase()
    if (!arg) {
      return `Effort: ${context.getSession()?.effort ?? 'auto'}`
    }
    if (arg === 'auto' || arg === 'unset') {
      context.updateSession({ effort: undefined })
      return 'Effort reset to auto for this chat.'
    }
    if ((EFFORT_LEVELS as readonly string[]).includes(arg)) {
      context.updateSession({ effort: arg })
      return `Effort set to ${arg} for this chat.`
    }
    return `Invalid effort: ${args.trim()}. Use: low, medium, high, max, xhigh, auto.`
  },
}

const modeCommand: GatewayCommand = {
  name: 'mode',
  description: 'Show or set the permission mode for this chat',
  argumentHint: '[interactive|acceptEdits|plan]',
  run: (context, args) => {
    const arg = args.trim()
    if (!arg) {
      return `Permission mode: ${
        context.getSession()?.permissionMode ?? context.config.permissionMode
      }`
    }
    const mode = normalizePermissionMode(arg)
    if (!mode) {
      return `Invalid mode: ${arg}. Use: interactive, acceptEdits, plan.`
    }
    context.updateSession({ permissionMode: mode })
    return `Permission mode set to ${mode} for this chat.`
  },
}

const approvalsCommand: GatewayCommand = {
  name: 'approvals',
  description: 'Show or change tool approval settings for this chat',
  argumentHint: '[auto on|off|clear]',
  run: (context, args) => {
    const parts = args.trim().split(/\s+/).filter(Boolean)
    if (parts[0] === 'auto' && parts[1]) {
      const value = parts[1].toLowerCase()
      const on = ['on', 'yes', 'true', '1'].includes(value)
      const off = ['off', 'no', 'false', '0'].includes(value)
      if (!on && !off) return 'Usage: /approvals auto on|off'
      context.updateApproval(previous => ({
        ...previous,
        autoApprove: on,
      }))
      return `Auto-approve ${on ? 'enabled' : 'disabled'} for this chat.`
    }
    if (parts[0] === 'clear') {
      context.updateApproval(previous => ({ ...previous, allowedTools: [] }))
      return 'Cleared always-allowed tools for this chat.'
    }
    const state = context.getApproval()
    const autoApprove = state.autoApprove ?? context.config.autoApprove
    const source =
      state.autoApprove === undefined ? ' (gateway default)' : ' (this chat)'
    return [
      `Auto-approve: ${autoApprove ? 'on' : 'off'}${source}`,
      `Always-allowed tools: ${
        state.allowedTools.length > 0
          ? state.allowedTools.join(', ')
          : '(none)'
      }`,
      '',
      'Use /approvals auto on|off or /approvals clear.',
    ].join('\n')
  },
}

const approveCommand: GatewayCommand = {
  name: 'approve',
  description:
    'Approve a pending tool request, or approve a pairing code (owner)',
  argumentHint: '[once|always|<pairing-code>]',
  run: async (context, args) => {
    const arg = args.trim()
    const lower = arg.toLowerCase()
    const pending = context.pendingPermission()

    if (arg && lower !== 'once' && lower !== 'always') {
      if (context.role !== 'owner') {
        return 'Pairing approval is owner-only. Use /approve or /approve always for a tool request.'
      }
      const result = approvePairing(context.platform, arg)
      if (!result.request) {
        return result.error ?? 'No pending pairing request found.'
      }
      const request = result.request
      await context.notifyUser(
        request.userId,
        'Your access request has been approved. Send /help to list commands.',
      )
      return `Approved access for ${formatPendingUser(request)}.`
    }

    if (!pending) {
      return 'No permission request is waiting for approval. An owner can approve a pairing request with /approve <code>.'
    }
    if (lower === 'always') {
      return context.respondToPermission('allow', true)
    }
    return context.respondToPermission('allow', false)
  },
}

const denyCommand: GatewayCommand = {
  name: 'deny',
  description:
    'Deny a pending tool request, or deny a pairing code (owner)',
  argumentHint: '[<pairing-code>]',
  run: async (context, args) => {
    const arg = args.trim()
    const pending = context.pendingPermission()
    if (arg && context.role === 'owner') {
      const result = denyPairing(context.platform, arg)
      if (result.request) {
        const request = result.request
        await context.notifyUser(
          request.userId,
          'Your access request was denied.',
        )
        return `Denied access for ${formatPendingUser(request)}.`
      }
      if (!pending) {
        return result.error ?? 'No pending pairing request found.'
      }
    }
    if (!pending) {
      return 'No permission request is waiting for denial.'
    }
    return context.respondToPermission('deny', false)
  },
}

const busyCommand: GatewayCommand = {
  name: 'busy',
  description: 'Show or set what happens to messages sent during a turn',
  argumentHint: '[steer|queue|interrupt]',
  run: (context, args) => {
    const current = context.getSession()?.busyMode ?? 'steer'
    const arg = args.trim().toLowerCase()
    if (!arg) {
      return [
        `Busy mode: ${current}`,
        'steer - add to the active turn without cancelling running tools',
        'queue - wait and run as the next turn',
        'interrupt - cancel the active turn and run the new prompt',
      ].join('\n')
    }
    if (arg !== 'steer' && arg !== 'queue' && arg !== 'interrupt') {
      return 'Invalid busy mode. Use: steer, queue, interrupt.'
    }
    context.updateSession({ busyMode: arg as GatewayBusyMode })
    return `Busy mode set to ${arg} for this chat.`
  },
}

const queueCommand: GatewayCommand = {
  name: 'queue',
  aliases: ['q'],
  description: 'Queue a prompt, or list or clear queued prompts',
  argumentHint: '[<prompt>|list|clear]',
  run: (context, args) => {
    const trimmed = args.trim()
    if (!trimmed || trimmed.toLowerCase() === 'list') {
      const queued = context.getQueue()
      if (queued.length === 0) return 'Queue is empty.'
      const lines = queued.map(
        (prompt, index) => `${index + 1}. ${prompt.slice(0, 120)}`,
      )
      return `Queued prompts (${queued.length}):\n${lines.join('\n')}`
    }
    if (trimmed.toLowerCase() === 'clear') {
      return `Cleared ${context.clearQueue()} queued prompt(s).`
    }
    return { type: 'prompt', prompt: trimmed, mode: 'queue' }
  },
}

const steerCommand: GatewayCommand = {
  name: 'steer',
  aliases: ['s', 'inject'],
  description: 'Add guidance to the active turn without cancelling its tools',
  argumentHint: '<prompt>',
  run: (_context, args) => {
    const prompt = args.trim()
    if (!prompt) return 'Usage: /steer <prompt>'
    return { type: 'prompt', prompt, mode: 'steer' }
  },
}

const versionCommand: GatewayCommand = {
  name: 'version',
  description: 'Show the GakrCLI version',
  run: context => `GakrCLI ${context.deps.version()}`,
}

export const USER_COMMANDS: GatewayCommand[] = [
  startCommand,
  pingCommand,
  whoamiCommand,
  statusCommand,
  newCommand,
  stopCommand,
  sessionsCommand,
  resumeCommand,
  modelCommand,
  effortCommand,
  modeCommand,
  busyCommand,
  queueCommand,
  steerCommand,
  approvalsCommand,
  approveCommand,
  denyCommand,
  versionCommand,
]
