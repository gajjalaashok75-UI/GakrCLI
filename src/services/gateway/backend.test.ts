import { describe, test, expect } from 'bun:test'
import type { Query, QueryOptions } from '../../entrypoints/sdk/query.js'
import type { PermissionResult } from '../../entrypoints/sdk/coreTypes.js'
import {
  runGatewayTurn,
  type GatewayQueryFn,
} from './backend.js'

function assistantMessage(text: string, sessionId = 'sess-1') {
  return {
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text }],
    },
    parent_tool_use_id: null,
    uuid: `assistant-${text}`,
    session_id: sessionId,
  }
}

function resultMessage(
  result: string,
  subtype: 'success' | 'error_during_execution' = 'success',
  sessionId = 'sess-1',
) {
  return {
    type: 'result',
    subtype,
    duration_ms: 1,
    duration_api_ms: 1,
    is_error: subtype !== 'success',
    num_turns: 1,
    result,
    stop_reason: null,
    total_cost_usd: 0,
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
    modelUsage: {},
    permission_denials: [],
    uuid: 'result-uuid',
    session_id: sessionId,
  }
}

function makeSimpleQuery(
  messages: unknown[],
  captured?: { options?: QueryOptions },
): GatewayQueryFn {
  return ({ options }) => {
    if (captured) captured.options = options
    return {
      sessionId: options.sessionId ?? 'sess-1',
      respondToPermission: () => {},
      close: () => {},
      interrupt: () => {},
      async *[Symbol.asyncIterator]() {
        for (const message of messages) {
          yield message as never
        }
      },
    } as unknown as Query
  }
}

describe('gateway SDK backend wrapper', () => {
  test('returns assistant text when result has no text, and session id', async () => {
    const captured: { options?: QueryOptions } = {}
    const sessionIds: string[] = []
    const result = await runGatewayTurn({
      cwd: process.cwd(),
      prompt: 'hello',
      queryFn: makeSimpleQuery(
        [assistantMessage('assistant text'), resultMessage('')],
        captured,
      ),
      onSessionId: id => {
        sessionIds.push(id)
      },
    })
    expect(result.text).toBe('assistant text')
    expect(result.isError).toBe(false)
    expect(result.sessionId).toBe('sess-1')
    expect(sessionIds).toEqual(['sess-1'])
    expect(captured.options?.cwd).toBe(process.cwd())
    expect(captured.options?.permissionMode).toBe('default')
  })

  test('result text takes priority and error subtypes are reported', async () => {
    const ok = await runGatewayTurn({
      cwd: process.cwd(),
      prompt: 'hello',
      queryFn: makeSimpleQuery([
        assistantMessage('partial'),
        resultMessage('final answer'),
      ]),
    })
    expect(ok.text).toBe('final answer')

    const failed = await runGatewayTurn({
      cwd: process.cwd(),
      prompt: 'hello',
      queryFn: makeSimpleQuery([
        resultMessage('', 'error_during_execution'),
      ]),
    })
    expect(failed.isError).toBe(true)
    expect(failed.errorMessage).toContain('error_during_execution')
  })

  test('autoApprove uses bypassPermissions with explicit skip flag', async () => {
    const captured: { options?: QueryOptions } = {}
    await runGatewayTurn({
      cwd: process.cwd(),
      prompt: 'hello',
      autoApprove: true,
      permissionMode: 'default',
      queryFn: makeSimpleQuery([resultMessage('ok')], captured),
    })
    expect(captured.options?.permissionMode).toBe('bypassPermissions')
    expect(captured.options?.allowDangerouslySkipPermissions).toBe(true)
  })

  test('sends permission requests to onPermissionRequest and maps allow', async () => {
    let queryOptions: QueryOptions | undefined
    const queryFn: GatewayQueryFn = ({ options }) => {
      queryOptions = options
      let resolveDecision: ((decision: PermissionResult) => void) | undefined
      return {
        sessionId: 'sess-perm',
        respondToPermission: (_toolUseId, decision) => {
          resolveDecision?.(decision)
        },
        close: () => {},
        interrupt: () => {},
        async *[Symbol.asyncIterator]() {
          const decisionPromise = new Promise<PermissionResult>(
            resolve => {
              resolveDecision = resolve
            },
          )
          ;(
            queryOptions!.onPermissionRequest as
              | ((message: unknown) => void)
              | undefined
          )?.({
            type: 'permission_request',
            request_id: 'req-1',
            tool_name: 'Bash',
            tool_use_id: 'tool-1',
            input: { command: 'ls' },
            uuid: 'u-1',
            session_id: 'sess-perm',
          })
          const decision = await decisionPromise
          yield assistantMessage(`decision:${decision.behavior}`) as never
          yield resultMessage('') as never
        },
      } as unknown as Query
    }

    let seenTool: string | undefined
    const result = await runGatewayTurn({
      cwd: process.cwd(),
      prompt: 'run ls',
      queryFn,
      onPermissionRequest: request => {
        seenTool = request.toolName
        request.respond('allow')
      },
    })
    expect(seenTool).toBe('Bash')
    expect(result.text).toBe('decision:allow')
  })

  test('allowedTools auto-allows without prompting the host', async () => {
    let queryOptions: QueryOptions | undefined
    const queryFn: GatewayQueryFn = ({ options }) => {
      queryOptions = options
      let resolveDecision: ((decision: PermissionResult) => void) | undefined
      return {
        sessionId: 'sess-auto',
        respondToPermission: (_toolUseId, decision) => {
          resolveDecision?.(decision)
        },
        close: () => {},
        interrupt: () => {},
        async *[Symbol.asyncIterator]() {
          const decisionPromise = new Promise<PermissionResult>(
            resolve => {
              resolveDecision = resolve
            },
          )
          ;(
            queryOptions!.onPermissionRequest as
              | ((message: unknown) => void)
              | undefined
          )?.({
            type: 'permission_request',
            request_id: 'req-2',
            tool_name: 'Bash',
            tool_use_id: 'tool-2',
            input: { command: 'pwd' },
            uuid: 'u-2',
            session_id: 'sess-auto',
          })
          const decision = await decisionPromise
          yield assistantMessage(`decision:${decision.behavior}`) as never
          yield resultMessage('') as never
        },
      } as unknown as Query
    }

    let notified = false
    const result = await runGatewayTurn({
      cwd: process.cwd(),
      prompt: 'run pwd',
      allowedTools: ['Bash'],
      queryFn,
      onPermissionRequest: () => {
        notified = true
      },
    })
    expect(notified).toBe(false)
    expect(result.text).toBe('decision:allow')
  })

  test('isToolAllowed applies a new always-allow rule in the same turn', async () => {
    let queryOptions: QueryOptions | undefined
    const queryFn: GatewayQueryFn = ({ options }) => {
      queryOptions = options
      let resolveDecision: ((decision: PermissionResult) => void) | undefined
      return {
        sessionId: 'sess-dynamic',
        respondToPermission: (_toolUseId, decision) => {
          resolveDecision?.(decision)
        },
        close: () => {},
        interrupt: () => {},
        async *[Symbol.asyncIterator]() {
          const ask = async (toolUseId: string) => {
            const decisionPromise = new Promise<PermissionResult>(
              resolve => {
                resolveDecision = resolve
              },
            )
            ;(
              queryOptions!.onPermissionRequest as
                | ((message: unknown) => void)
                | undefined
            )?.({
              type: 'permission_request',
              request_id: `req-${toolUseId}`,
              tool_name: 'Write',
              tool_use_id: toolUseId,
              input: { file_path: 'a.txt' },
              uuid: `u-${toolUseId}`,
              session_id: 'sess-dynamic',
            })
            return decisionPromise
          }
          const first = await ask('tool-4')
          const second = await ask('tool-5')
          yield assistantMessage(
            `decisions:${first.behavior},${second.behavior}`,
          ) as never
          yield resultMessage('') as never
        },
      } as unknown as Query
    }

    let allowed = false
    let prompts = 0
    const result = await runGatewayTurn({
      cwd: process.cwd(),
      prompt: 'write',
      queryFn,
      isToolAllowed: toolName => allowed && toolName === 'Write',
      onPermissionRequest: request => {
        prompts += 1
        allowed = true
        request.respond('allow')
      },
    })
    expect(prompts).toBe(1)
    expect(result.text).toBe('decisions:allow,allow')
  })

  test('reports permission timeouts', async () => {
    const queryFn: GatewayQueryFn = ({ options }) => {
      return {
        sessionId: 'sess-timeout',
        respondToPermission: () => {},
        close: () => {},
        interrupt: () => {},
        async *[Symbol.asyncIterator]() {
          yield {
            type: 'permission_timeout',
            tool_name: 'Bash',
            tool_use_id: 'tool-3',
            timed_out_after_ms: 10,
            uuid: 'u-3',
            session_id: 'sess-timeout',
          } as never
          yield resultMessage('') as never
        },
      } as unknown as Query
    }
    const timedOut: string[] = []
    await runGatewayTurn({
      cwd: process.cwd(),
      prompt: 'x',
      queryFn,
      onPermissionTimeout: toolName => {
        timedOut.push(toolName)
      },
    })
    expect(timedOut).toEqual(['Bash'])
  })
})
