import type {
  Query,
  QueryOptions,
} from '../../entrypoints/sdk/query.js'
import type { PermissionResult } from '../../entrypoints/sdk/coreTypes.js'
import type { QueryPermissionMode } from '../../entrypoints/sdk/shared.js'
import type { EffortValue } from '../../utils/effort.js'

/** Matches the SDK query() signature we use without importing the engine eagerly. */
export type GatewayQueryFn = (params: {
  prompt: string
  options: QueryOptions
}) => Query

export interface PermissionRequestNotification {
  toolUseId: string
  toolName: string
  input: Record<string, unknown>
  respond: (behavior: 'allow' | 'deny', message?: string) => void
}

export interface GatewayTurnOptions {
  cwd: string
  prompt: string
  sessionId?: string
  model?: string
  effort?: EffortValue
  permissionMode?: QueryPermissionMode
  autoApprove?: boolean
  allowedTools?: string[]
  /** Checked at permission time so `/approve always` applies in the same turn. */
  isToolAllowed?: (toolName: string) => boolean
  abortSignal?: AbortSignal
  onSessionId?: (sessionId: string) => void | Promise<void>
  onPermissionRequest?: (
    request: PermissionRequestNotification,
  ) => void | Promise<void>
  onPermissionTimeout?: (toolName: string) => void | Promise<void>
  permissionTimeoutMs?: number
  /** Test seam: replace the SDK query() call. */
  queryFn?: GatewayQueryFn
}

export interface GatewayTurnResult {
  sessionId: string
  text: string
  isError: boolean
  errorMessage?: string
}

const DEFAULT_GATEWAY_PERMISSION_TIMEOUT_MS = 5 * 60_000

async function loadDefaultQueryFn(): Promise<GatewayQueryFn> {
  const mod = await import('../../entrypoints/sdk/query.js')
  return mod.query as unknown as GatewayQueryFn
}

function extractTextFromContent(content: unknown): string[] {
  if (!Array.isArray(content)) return []
  const texts: string[] = []
  for (const block of content) {
    if (
      block &&
      typeof block === 'object' &&
      (block as { type?: unknown }).type === 'text'
    ) {
      const text = (block as { text?: unknown }).text
      if (typeof text === 'string' && text.trim()) texts.push(text)
    }
  }
  return texts
}

export async function runGatewayTurn(
  options: GatewayTurnOptions,
): Promise<GatewayTurnResult> {
  const queryFn = options.queryFn ?? (await loadDefaultQueryFn())
  const autoApprove = options.autoApprove === true
  const permissionMode: QueryPermissionMode = autoApprove
    ? 'bypassPermissions'
    : (options.permissionMode ?? 'default')

  const abortController = new AbortController()
  const onAbort = () => abortController.abort()
  if (options.abortSignal) {
    if (options.abortSignal.aborted) abortController.abort()
    else options.abortSignal.addEventListener('abort', onAbort, { once: true })
  }

  let query: Query | undefined
  const responded = new Set<string>()
  const allowedTools = new Set(options.allowedTools ?? [])

  const respond = (
    toolUseId: string,
    behavior: 'allow' | 'deny',
    message?: string,
  ): void => {
    if (!query || responded.has(toolUseId)) return
    responded.add(toolUseId)
    const decision: PermissionResult =
      behavior === 'allow'
        ? { behavior: 'allow' }
        : { behavior: 'deny', message: message ?? 'Denied by user' }
    query.respondToPermission(toolUseId, decision)
  }

  query = queryFn({
    prompt: options.prompt,
    options: {
      cwd: options.cwd,
      sessionId: options.sessionId,
      model: options.model,
      effort: options.effort,
      permissionMode,
      allowDangerouslySkipPermissions: autoApprove,
      abortController,
      _permissionTimeoutMs:
        options.permissionTimeoutMs ?? DEFAULT_GATEWAY_PERMISSION_TIMEOUT_MS,
      onPermissionRequest: message => {
        if (
          allowedTools.has(message.tool_name) ||
          options.isToolAllowed?.(message.tool_name)
        ) {
          respond(message.tool_use_id, 'allow')
          return
        }
        void options.onPermissionRequest?.({
          toolUseId: message.tool_use_id,
          toolName: message.tool_name,
          input: message.input,
          respond: (behavior, denyMessage) =>
            respond(message.tool_use_id, behavior, denyMessage),
        })
      },
    },
  })

  let sessionId = query.sessionId
  const textParts: string[] = []
  let finalText: string | undefined
  let isError = false
  let errorMessage: string | undefined

  try {
    for await (const message of query) {
      if (
        'session_id' in message &&
        typeof message.session_id === 'string' &&
        message.session_id
      ) {
        sessionId = message.session_id
      }
      if (message.type === 'assistant') {
        textParts.push(
          ...extractTextFromContent(
            (message.message as { content?: unknown }).content,
          ),
        )
      } else if (message.type === 'result') {
        if (message.subtype === 'success') {
          if (typeof message.result === 'string' && message.result.trim()) {
            finalText = message.result
          }
        } else {
          isError = true
          errorMessage = `Agent error: ${message.subtype}`
        }
        if (message.is_error) {
          isError = true
          errorMessage ??= 'Agent returned an error.'
        }
      } else if (message.type === 'permission_timeout') {
        await options.onPermissionTimeout?.(message.tool_name)
      }
    }
  } catch (error) {
    isError = true
    errorMessage = error instanceof Error ? error.message : String(error)
  } finally {
    try {
      query.close()
    } catch {
      // Best-effort cleanup.
    }
    if (options.abortSignal) {
      options.abortSignal.removeEventListener('abort', onAbort)
    }
  }

  await options.onSessionId?.(sessionId)

  return {
    sessionId,
    text: (finalText ?? textParts.join('\n\n')).trim(),
    isError,
    errorMessage,
  }
}
