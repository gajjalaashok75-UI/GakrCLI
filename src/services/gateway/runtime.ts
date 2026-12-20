import { randomUUID } from 'crypto'
import type { QueryPermissionMode } from '../../entrypoints/sdk/shared.js'
import type { EffortValue } from '../../utils/effort.js'
import {
  enqueue as enqueueCommand,
  removeByFilter,
} from '../../utils/messageQueueManager.js'
import {
  getSenderRole,
  submitPairingRequest,
} from './access.js'
import {
  createPlatformAdapter,
} from './adapters/index.js'
import type { PlatformAdapter } from './adapters/types.js'
import {
  runGatewayTurn,
  type GatewayTurnOptions,
} from './backend.js'
import {
  BUILTIN_COMMANDS,
} from './commands/index.js'
import { defaultGatewayDeps } from './commands/deps.js'
import { handleGatewayText, type RoutedAction } from './commands/router.js'
import type {
  GatewayCommandContext,
  GatewayDeps,
} from './commands/types.js'
import {
  listConfiguredPlatforms,
  loadApprovals,
  loadPlatformConfig,
  loadSessions,
  removeGatewayState,
  saveApprovals,
  saveGatewayState,
  saveSessions,
} from './config.js'
import type {
  ChatApprovalState,
  ChatSessionState,
  GatewayBusyMode,
  IncomingMessage,
  PlatformConfig,
  SenderRole,
} from './types.js'

interface PendingEntry {
  toolUseId: string
  toolName: string
  respond: (behavior: 'allow' | 'deny', message?: string) => void
}

type PromptAction = Extract<RoutedAction, { type: 'prompt' }>

interface QueuedTurn {
  message: IncomingMessage
  action: PromptAction
}

interface ActiveTurn {
  chatKey: string
  abortController: AbortController
  pending: Map<string, PendingEntry>
  queue: QueuedTurn[]
  steering: Map<string, QueuedTurn>
  stopRequested: boolean
  /** Session id used to isolate mid-turn queue entries from other chats. */
  queueScope: string
}

export interface GatewayRuntimeOptions {
  /** Restrict worker to these platforms. Defaults to all configured ones. */
  platforms?: string[]
  /** Test seam: replace adapter construction. */
  createAdapter?: (config: PlatformConfig) => PlatformAdapter | null
  /** Test seam: replace the SDK turn runner. */
  runTurn?: (options: GatewayTurnOptions) => Promise<{
    sessionId: string
    text: string
    isError: boolean
    errorMessage?: string
  }>
  deps?: GatewayDeps
  log?: (message: string) => void
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function toQueryPermissionMode(
  mode: PlatformConfig['permissionMode'],
): QueryPermissionMode {
  if (mode === 'acceptEdits') return 'acceptEdits'
  if (mode === 'plan') return 'plan'
  return 'default'
}

function formatInputPreview(input: Record<string, unknown>): string {
  let rendered: string
  try {
    rendered = JSON.stringify(input, null, 2) ?? String(input)
  } catch {
    rendered = String(input)
  }
  if (rendered.length > 800) {
    rendered = `${rendered.slice(0, 800)}\n...`
  }
  return rendered
}

function formatPermissionPrompt(
  toolName: string,
  input: Record<string, unknown>,
): string {
  return [
    'Permission needed',
    `Tool: ${toolName}`,
    'Input:',
    formatInputPreview(input),
    '',
    'Reply:',
    '/approve - allow once',
    '/approve always - always allow this tool in this chat',
    '/deny - deny',
  ].join('\n')
}

export class GatewayRuntime {
  private adapters = new Map<string, PlatformAdapter>()
  private activeTurns = new Map<string, ActiveTurn>()
  private configs = new Map<string, PlatformConfig>()
  private readonly deps: GatewayDeps
  private readonly log: (message: string) => void
  private readonly runTurn: NonNullable<GatewayRuntimeOptions['runTurn']>

  constructor(private options: GatewayRuntimeOptions = {}) {
    this.deps = options.deps ?? defaultGatewayDeps
    this.log =
      options.log ??
      (message => {
        // eslint-disable-next-line no-console
        console.log(`[gateway] ${message}`)
      })
    this.runTurn = options.runTurn ?? runGatewayTurn
  }

  loadConfigs(): PlatformConfig[] {
    const requested = this.options.platforms?.filter(Boolean)
    const names =
      requested && requested.length > 0
        ? requested
        : listConfiguredPlatforms()
    const configs: PlatformConfig[] = []
    for (const name of names) {
      const config = loadPlatformConfig(name)
      if (config && config.enabled) configs.push(config)
    }
    this.configs = new Map(
      configs.map(config => [config.platform, config]),
    )
    return configs
  }

  async run(): Promise<void> {
    if (this.configs.size === 0) this.loadConfigs()
    const configs = [...this.configs.values()]
    if (configs.length === 0) {
      throw new Error('No enabled gateway platform is configured.')
    }
    const createAdapter =
      this.options.createAdapter ??
      ((config: PlatformConfig) => {
        const adapter = createPlatformAdapter(config, {
          onLog: line => this.log(`${config.platform}: ${line}`),
        })
        if (!adapter) {
          this.log(`No adapter registered for platform: ${config.platform}`)
        }
        return adapter
      })
    const starts: Promise<void>[] = []
    for (const config of configs) {
      const adapter = createAdapter(config)
      if (!adapter) continue
      this.adapters.set(config.platform, adapter)
      starts.push(
        adapter.start(message => this.handleMessage(message)).catch(error => {
          this.log(
            `${config.platform} adapter stopped: ${errorMessage(error)}`,
          )
        }),
      )
    }
    if (starts.length === 0) {
      throw new Error('No gateway adapter could be created.')
    }
    await Promise.allSettled(starts)
  }

  async stop(): Promise<void> {
    for (const turn of this.activeTurns.values()) {
      turn.stopRequested = true
      turn.queue.length = 0
      turn.steering.clear()
      turn.abortController.abort()
      turn.pending.clear()
      this.removeQueueEntries(turn.queueScope)
    }
    this.activeTurns.clear()
    const adapters = [...this.adapters.values()]
    this.adapters.clear()
    await Promise.allSettled(adapters.map(adapter => adapter.stop()))
  }

  async handleMessage(message: IncomingMessage): Promise<void> {
    const config =
      this.configs.get(message.platform) ??
      loadPlatformConfig(message.platform)
    if (!config || !config.enabled) return
    const adapter = this.adapters.get(message.platform)
    if (!adapter) return

    const role = getSenderRole(message.platform, message.userId)
    if (role === 'unknown') {
      await this.handleUnknownSender(config, message, adapter)
      return
    }

    const chatKey = `${message.platform}:${message.chatId}`
    const context = this.createCommandContext(
      config,
      message,
      chatKey,
      adapter,
      role,
    )

    let action: RoutedAction
    try {
      action = await handleGatewayText(context, message.text, {
        commands: BUILTIN_COMMANDS,
        deps: this.deps,
      })
    } catch (error) {
      await adapter.sendMessage(
        message.chatId,
        `Command failed: ${errorMessage(error)}`,
      )
      return
    }

    if (action.type === 'reply') {
      await adapter.sendMessage(message.chatId, action.text)
      return
    }

    const active = this.activeTurns.get(chatKey)
    if (active) {
      await this.handleActiveChatPrompt(config, message, chatKey, adapter, active, action)
      return
    }

    void this.runChatTurns(config, message, chatKey, adapter, action).catch(
      error => {
        this.log(`turn failed: ${errorMessage(error)}`)
        void adapter
          .sendMessage(
            message.chatId,
            `Agent error: ${errorMessage(error)}`,
          )
          .catch(() => {})
      },
    )
  }

  private removeQueueEntries(queueScope: string): number {
    return removeByFilter(command => command.queueScope === queueScope).length
  }

  private async handleActiveChatPrompt(
    config: PlatformConfig,
    message: IncomingMessage,
    chatKey: string,
    adapter: PlatformAdapter,
    active: ActiveTurn,
    action: PromptAction,
  ): Promise<void> {
    const session = this.getSessionState(config.platform, chatKey)
    const mode: GatewayBusyMode =
      action.mode ?? session?.busyMode ?? 'steer'

    if (mode === 'queue') {
      active.queue.push({ message, action })
      await adapter.sendMessage(
        message.chatId,
        `Queued (#${active.queue.length}). Use /queue to list or /stop to cancel.`,
      )
      return
    }

    if (mode === 'steer') {
      const uuid = randomUUID()
      enqueueCommand({
        value: action.prompt,
        mode: 'prompt',
        priority: 'next',
        uuid,
        skipSlashCommands: true,
        queueScope: active.queueScope,
      })
      active.steering.set(uuid, { message, action })
      await adapter.sendMessage(
        message.chatId,
        'Steering the active turn. Send /stop to cancel.',
      )
      return
    }

    this.removeQueueEntries(active.queueScope)
    active.steering.clear()
    active.queue.length = 0
    active.queue.push({ message, action })
    active.pending.clear()
    active.abortController.abort()
    await adapter.sendMessage(
      message.chatId,
      'Interrupted the active turn. Starting your new message.',
    )
  }

  private async handleUnknownSender(
    config: PlatformConfig,
    message: IncomingMessage,
    adapter: PlatformAdapter,
  ): Promise<void> {
    const outcome = submitPairingRequest(config.platform, {
      userId: message.userId,
      username: message.username,
      displayName: message.displayName,
    })
    if (!outcome) return

    if (!outcome.code) {
      await adapter.sendMessage(
        message.chatId,
        'This bot is not taking new access requests right now. Try again later.',
      )
      return
    }

    if (!outcome.created) {
      await adapter.sendMessage(
        message.chatId,
        [
          'Your access request is still pending.',
          `Your user ID: ${message.userId}`,
          `Pairing code: ${outcome.code}`,
          'Send this code to the bot owner.',
        ].join('\n'),
      )
      return
    }

    const name =
      message.displayName || message.username || message.userId
    const username = message.username ? ` @${message.username}` : ''
    if (outcome.owners.length === 0) {
      this.log(
        `Access request from ${name}${username} (ID ${message.userId}, code ${outcome.code}) but no owner is configured. Run: gakrcli gateway configure`,
      )
      await adapter.sendMessage(
        message.chatId,
        [
          'You need approval to use this bot, but no owner is configured yet.',
          `Your user ID: ${message.userId}`,
          `Pairing code: ${outcome.code}`,
          'Ask the bot owner to run: gakrcli gateway configure',
        ].join('\n'),
      )
      return
    }

    for (const ownerId of outcome.owners) {
      try {
        await adapter.sendToUser(
          ownerId,
          [
            `Access request on ${config.platform}`,
            `From: ${name}${username}`,
            `User ID: ${message.userId}`,
            `Pairing code: ${outcome.code}`,
            '',
            'Approve: /approve ' + outcome.code,
            'Deny: /deny ' + outcome.code,
          ].join('\n'),
        )
      } catch (error) {
        this.log(
          `Failed to notify owner ${ownerId}: ${errorMessage(error)}`,
        )
      }
    }

    await adapter.sendMessage(
      message.chatId,
      [
        'You need approval to use this bot.',
        `Your user ID: ${message.userId}`,
        `Pairing code: ${outcome.code}`,
        'Send this code to the bot owner. You will get a message after approval.',
      ].join('\n'),
    )
  }

  private createCommandContext(
    config: PlatformConfig,
    message: IncomingMessage,
    chatKey: string,
    adapter: PlatformAdapter,
    role: Exclude<SenderRole, 'unknown'>,
  ): GatewayCommandContext {
    const platform = config.platform
    const runtime = this
    const currentTurn = () => runtime.activeTurns.get(chatKey)
    const firstPending = (): PendingEntry | undefined => {
      const turn = currentTurn()
      if (!turn) return undefined
      const first = turn.pending.values().next()
      return first.done ? undefined : first.value
    }

    return {
      platform,
      chatId: message.chatId,
      chatKey,
      userId: message.userId,
      username: message.username,
      displayName: message.displayName,
      role,
      config,
      get active() {
        return runtime.activeTurns.has(chatKey)
      },
      getSession: () => runtime.getSessionState(platform, chatKey),
      updateSession: patch =>
        runtime.updateSessionState(
          platform,
          chatKey,
          message.userId,
          patch,
        ),
      clearSession: () =>
        runtime.clearSessionState(platform, chatKey, message.userId),
      listSessions: () => runtime.listSessionsForChat(platform, chatKey),
      getApproval: () => runtime.getApprovalState(platform, chatKey),
      updateApproval: updater =>
        runtime.updateApprovalState(platform, chatKey, updater),
      stopTurn: () => {
        const turn = currentTurn()
        if (!turn) return false
        turn.stopRequested = true
        turn.queue.length = 0
        turn.steering.clear()
        runtime.removeQueueEntries(turn.queueScope)
        turn.pending.clear()
        turn.abortController.abort()
        return true
      },
      getQueue: () =>
        currentTurn()?.queue.map(item => item.action.prompt) ?? [],
      clearQueue: () => {
        const turn = currentTurn()
        if (!turn) return 0
        const cleared = turn.queue.length
        turn.queue.length = 0
        runtime.removeQueueEntries(turn.queueScope)
        turn.steering.clear()
        return cleared
      },
      pendingPermission: () => {
        const entry = firstPending()
        return entry
          ? { toolUseId: entry.toolUseId, toolName: entry.toolName }
          : undefined
      },
      respondToPermission: (behavior, always = false) => {
        const turn = currentTurn()
        const entry = firstPending()
        if (!turn || !entry) {
          return 'No permission request is waiting.'
        }
        turn.pending.delete(entry.toolUseId)
        if (behavior === 'allow') {
          if (always) {
            runtime.updateApprovalState(platform, chatKey, previous => ({
              ...previous,
              allowedTools: previous.allowedTools.includes(entry.toolName)
                ? previous.allowedTools
                : [...previous.allowedTools, entry.toolName],
            }))
            entry.respond('allow')
            return `Approved ${entry.toolName} for this chat. It will be allowed automatically.`
          }
          entry.respond('allow')
          return `Approved ${entry.toolName} once.`
        }
        entry.respond('deny', 'Denied by user in chat')
        return `Denied ${entry.toolName}.`
      },
      notifyUser: async (userId, text) => {
        try {
          await adapter.sendToUser(userId, text)
        } catch (error) {
          runtime.log(
            `Failed to send message to user ${userId}: ${errorMessage(error)}`,
          )
        }
      },
      deps: this.deps,
    }
  }

  private getSessionState(
    platform: string,
    chatKey: string,
  ): ChatSessionState | undefined {
    return loadSessions(platform).chats[chatKey]
  }

  private archiveSession(
    sessions: ReturnType<typeof loadSessions>,
    chatKey: string,
    session: ChatSessionState,
  ): void {
    const existing = sessions.history[chatKey] ?? []
    const next = [
      ...existing.filter(item => item.sessionId !== session.sessionId),
      session,
    ]
    sessions.history[chatKey] = next.slice(-50)
  }

  private listSessionsForChat(
    platform: string,
    chatKey: string,
  ): ChatSessionState[] {
    const sessions = loadSessions(platform)
    const byId = new Map<string, ChatSessionState>()
    for (const session of sessions.history[chatKey] ?? []) {
      byId.set(session.sessionId, session)
    }
    const current = sessions.chats[chatKey]
    if (current) byId.set(current.sessionId, current)
    return [...byId.values()]
  }

  private updateSessionState(
    platform: string,
    chatKey: string,
    userId: string,
    patch: Partial<ChatSessionState>,
  ): ChatSessionState {
    const sessions = loadSessions(platform)
    const existing = sessions.chats[chatKey]
    if (
      existing &&
      patch.sessionId &&
      patch.sessionId !== existing.sessionId
    ) {
      this.archiveSession(sessions, chatKey, existing)
      sessions.history[chatKey] = (sessions.history[chatKey] ?? []).filter(
        item => item.sessionId !== patch.sessionId,
      )
    }
    const next: ChatSessionState = {
      sessionId: existing?.sessionId ?? randomUUID(),
      userId: existing?.userId ?? userId,
      model: existing?.model,
      effort: existing?.effort,
      permissionMode: existing?.permissionMode,
      busyMode: existing?.busyMode,
      cwd: existing?.cwd,
      title: existing?.title,
      ...patch,
      updatedAt: new Date().toISOString(),
    }
    sessions.chats[chatKey] = next
    saveSessions(platform, sessions)
    return next
  }

  private clearSessionState(
    platform: string,
    chatKey: string,
    userId: string,
  ): ChatSessionState {
    const sessions = loadSessions(platform)
    const existing = sessions.chats[chatKey]
    if (existing) this.archiveSession(sessions, chatKey, existing)
    const next: ChatSessionState = {
      sessionId: randomUUID(),
      userId: existing?.userId ?? userId,
      model: existing?.model,
      effort: existing?.effort,
      permissionMode: existing?.permissionMode,
      busyMode: existing?.busyMode,
      updatedAt: new Date().toISOString(),
    }
    sessions.chats[chatKey] = next
    saveSessions(platform, sessions)
    return next
  }

  private getApprovalState(
    platform: string,
    chatKey: string,
  ): ChatApprovalState {
    const state = loadApprovals(platform).chats[chatKey]
    return {
      autoApprove: state?.autoApprove,
      allowedTools: Array.isArray(state?.allowedTools)
        ? state.allowedTools
        : [],
    }
  }

  private updateApprovalState(
    platform: string,
    chatKey: string,
    updater: (previous: ChatApprovalState) => ChatApprovalState,
  ): ChatApprovalState {
    const approvals = loadApprovals(platform)
    const previous = approvals.chats[chatKey]
    const normalized: ChatApprovalState = {
      autoApprove: previous?.autoApprove,
      allowedTools: Array.isArray(previous?.allowedTools)
        ? previous.allowedTools
        : [],
    }
    const next = updater(normalized)
    approvals.chats[chatKey] = next
    saveApprovals(platform, approvals)
    return next
  }

  private async runChatTurns(
    config: PlatformConfig,
    message: IncomingMessage,
    chatKey: string,
    adapter: PlatformAdapter,
    initialAction: PromptAction,
  ): Promise<void> {
    const platform = config.platform
    const existingSession = this.getSessionState(platform, chatKey)
    const session = this.updateSessionState(
      platform,
      chatKey,
      message.userId,
      {
        userId: message.userId,
        cwd: existingSession?.cwd ?? config.cwd,
        title:
          existingSession?.title ?? message.text.trim().slice(0, 60),
      },
    )
    const active: ActiveTurn = {
      chatKey,
      abortController: new AbortController(),
      pending: new Map(),
      queue: [],
      steering: new Map(),
      stopRequested: false,
      queueScope: session.sessionId,
    }
    this.activeTurns.set(chatKey, active)

    let currentMessage = message
    let currentAction = initialAction
    try {
      while (currentAction) {
        active.abortController = new AbortController()
        active.pending = new Map()
        active.queueScope =
          this.getSessionState(platform, chatKey)?.sessionId ??
          session.sessionId

        await this.runSingleChatTurn(
          config,
          currentMessage,
          chatKey,
          adapter,
          currentAction,
          active,
        )

        // Steering entries not consumed by the turn must not leak to a later
        // turn. Run them next so the message is never lost or duplicated.
        const leftover = removeByFilter(
          command => command.queueScope === active.queueScope,
        )
        for (const command of leftover) {
          const entry = command.uuid
            ? active.steering.get(command.uuid)
            : undefined
          if (entry && !active.stopRequested) active.queue.push(entry)
        }
        active.steering.clear()

        if (active.stopRequested) break
        const next = active.queue.shift()
        if (!next) break
        currentMessage = next.message
        currentAction = next.action
      }
    } finally {
      this.removeQueueEntries(active.queueScope)
      active.steering.clear()
      if (this.activeTurns.get(chatKey) === active) {
        this.activeTurns.delete(chatKey)
      }
    }
  }

  private async runSingleChatTurn(
    config: PlatformConfig,
    message: IncomingMessage,
    chatKey: string,
    adapter: PlatformAdapter,
    action: PromptAction,
    active: ActiveTurn,
  ): Promise<void> {
    const platform = config.platform
    const session = this.updateSessionState(
      platform,
      chatKey,
      message.userId,
      {
        userId: message.userId,
        cwd: this.getSessionState(platform, chatKey)?.cwd ?? config.cwd,
      },
    )
    const approval = this.getApprovalState(platform, chatKey)
    const autoApprove = approval.autoApprove ?? config.autoApprove
    const permissionMode = session.permissionMode ?? config.permissionMode

    const result = await this.runTurn({
      cwd: session.cwd ?? config.cwd,
      prompt: action.prompt,
      sessionId: session.sessionId,
      model: action.model ?? session.model,
      effort: action.effort ?? (session.effort as EffortValue | undefined),
      permissionMode: toQueryPermissionMode(permissionMode),
      autoApprove,
      allowedTools: approval.allowedTools,
      isToolAllowed: toolName =>
        this.getApprovalState(platform, chatKey).allowedTools.includes(
          toolName,
        ),
      abortSignal: active.abortController.signal,
      onSessionId: sessionId => {
        this.updateSessionState(platform, chatKey, message.userId, {
          sessionId,
        })
      },
      onPermissionRequest: request => {
        active.pending.set(request.toolUseId, {
          toolUseId: request.toolUseId,
          toolName: request.toolName,
          respond: request.respond,
        })
        void adapter
          .sendMessage(
            message.chatId,
            formatPermissionPrompt(request.toolName, request.input),
          )
          .catch(error => {
            this.log(
              `Failed to send permission prompt: ${errorMessage(error)}`,
            )
          })
      },
      onPermissionTimeout: toolName => {
        active.pending.clear()
        void adapter
          .sendMessage(
            message.chatId,
            `Permission request for ${toolName} timed out. It was denied.`,
          )
          .catch(() => {})
      },
    })

    if (result.sessionId) {
      this.updateSessionState(platform, chatKey, message.userId, {
        sessionId: result.sessionId,
      })
    }
    if (active.abortController.signal.aborted) return
    if (result.isError) {
      await adapter.sendMessage(
        message.chatId,
        `Agent error: ${result.errorMessage ?? 'Unknown error'}`,
      )
    } else if (result.text) {
      await adapter.sendMessage(message.chatId, result.text)
    } else {
      await adapter.sendMessage(
        message.chatId,
        'The agent finished with no text response.',
      )
    }
  }
}

export async function runGatewayWorker(platform?: string): Promise<void> {
  const runtime = new GatewayRuntime({
    platforms: platform ? [platform] : undefined,
    log: message => {
      // eslint-disable-next-line no-console
      console.log(`[gateway] ${message}`)
    },
  })
  const configs = runtime.loadConfigs()
  if (configs.length === 0) {
    // eslint-disable-next-line no-console
    console.error(
      platform
        ? `Gateway platform "${platform}" is not configured or is disabled. Run: gakrcli gateway configure`
        : 'No enabled gateway platform is configured. Run: gakrcli gateway configure',
    )
    process.exitCode = 1
    return
  }

  const startedPlatforms = configs.map(config => config.platform)
  saveGatewayState({
    pid: process.pid,
    platforms: startedPlatforms,
    startedAt: new Date().toISOString(),
    cwd: process.cwd(),
  })

  let stopped = false
  const shutdown = () => {
    if (stopped) return
    stopped = true
    void runtime.stop().finally(() => {
      removeGatewayState()
      process.exit(0)
    })
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)

  // eslint-disable-next-line no-console
  console.log(
    `[gateway] worker started for ${startedPlatforms.join(', ')} (PID ${process.pid})`,
  )
  try {
    await runtime.run()
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error(`[gateway] fatal: ${errorMessage(error)}`)
    process.exitCode = 1
  } finally {
    removeGatewayState()
  }
}
