import { describe, test, expect, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  acquireSharedMutationLock,
  releaseSharedMutationLock,
} from '../../test/sharedMutationLock.js'
import { setGakrCLIConfigHomeDirForTesting } from '../../utils/envUtils.js'
import {
  getCommandQueue,
  resetCommandQueue,
} from '../../utils/messageQueueManager.js'
import {
  approvePairing,
  getSenderRole,
  listPending,
  submitPairingRequest,
} from './access.js'
import type { PlatformAdapter } from './adapters/types.js'
import { loadPlatformConfig, loadSessions } from './config.js'
import { saveGatewayPlatformConfig } from './configure.js'
import { GatewayRuntime } from './runtime.js'
import type { IncomingMessage } from './types.js'
import type { GatewayTurnOptions } from './backend.js'

let tempConfigDir = ''

beforeEach(async () => {
  await acquireSharedMutationLock('services/gateway/runtime.test.ts')
  tempConfigDir = mkdtempSync(join(tmpdir(), 'gakrcli-gateway-runtime-'))
  setGakrCLIConfigHomeDirForTesting(tempConfigDir)
})

afterEach(() => {
  try {
    resetCommandQueue()
    setGakrCLIConfigHomeDirForTesting(undefined)
    rmSync(tempConfigDir, { recursive: true, force: true })
  } finally {
    releaseSharedMutationLock()
  }
})

class FakeAdapter implements PlatformAdapter {
  readonly platform = 'telegram'
  readonly sent: { chatId: string; text: string }[] = []
  readonly direct: { userId: string; text: string }[] = []
  handler?: (message: IncomingMessage) => void | Promise<void>

  async start(
    onMessage: (message: IncomingMessage) => void | Promise<void>,
  ): Promise<void> {
    this.handler = onMessage
  }

  async stop(): Promise<void> {}

  async sendMessage(chatId: string, text: string): Promise<void> {
    this.sent.push({ chatId, text })
  }

  async sendToUser(userId: string, text: string): Promise<void> {
    this.direct.push({ userId, text })
  }
}

function configure(ownerIds: string[] = ['1']) {
  saveGatewayPlatformConfig({
    platform: 'telegram',
    token: '123:TOKEN',
    ownerIds,
    cwd: tempConfigDir,
    permissionMode: 'interactive',
    autoApprove: false,
  })
}

function allowUser(userId: string) {
  const pending = submitPairingRequest('telegram', { userId })
  if (pending) approvePairing('telegram', pending.code)
}

function incoming(
  userId: string,
  chatId: string,
  text: string,
): IncomingMessage {
  return {
    platform: 'telegram',
    userId,
    chatId,
    username: `user${userId}`,
    displayName: `User ${userId}`,
    text,
  }
}

async function waitFor(
  check: () => boolean,
  timeoutMs = 2000,
): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for gateway runtime')
    }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

async function waitForIdle(
  runtime: GatewayRuntime,
  adapter: FakeAdapter,
  userId = '9',
  chatId = '90',
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    await runtime.handleMessage(incoming(userId, chatId, '/status'))
    const last = adapter.sent[adapter.sent.length - 1]
    if (last?.text.includes('Busy: no')) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('Timed out waiting for gateway runtime to become idle')
}

describe('gateway runtime', () => {
  test('unknown user gets a pairing code and owner approves from chat', async () => {
    configure(['1'])
    const adapter = new FakeAdapter()
    const runtime = new GatewayRuntime({
      createAdapter: () => adapter,
      runTurn: async () => ({
        sessionId: 'never',
        text: '',
        isError: false,
      }),
      log: () => {},
    })
    runtime.loadConfigs()
    await runtime.run()

    await runtime.handleMessage(incoming('9', '90', 'hello'))
    expect(getSenderRole('telegram', '9')).toBe('unknown')
    const pending = listPending('telegram')
    expect(pending).toHaveLength(1)
    expect(pending[0]!.userId).toBe('9')

    expect(adapter.direct[0]!.userId).toBe('1')
    expect(adapter.direct[0]!.text).toContain('Access request on telegram')
    expect(adapter.direct[0]!.text).toContain(pending[0]!.code)
    expect(
      adapter.sent.some(
        item =>
          item.chatId === '90' &&
          item.text.includes('You need approval') &&
          item.text.includes(pending[0]!.code),
      ),
    ).toBe(true)

    await runtime.handleMessage(
      incoming('1', '1', `/approve ${pending[0]!.code}`),
    )
    expect(getSenderRole('telegram', '9')).toBe('allowed')
    expect(
      adapter.sent.some(
        item => item.chatId === '1' && item.text.includes('Approved access'),
      ),
    ).toBe(true)
    expect(
      adapter.direct.some(
        item =>
          item.userId === '9' &&
          item.text.includes('has been approved'),
      ),
    ).toBe(true)
  })

  test('allowed user prompt runs a turn and keeps the chat session', async () => {
    configure(['1'])
    allowUser('9')
    const adapter = new FakeAdapter()
    const calls: GatewayTurnOptions[] = []
    const runtime = new GatewayRuntime({
      createAdapter: () => adapter,
      runTurn: async options => {
        calls.push(options)
        return {
          sessionId: 'sess-1',
          text: 'agent reply',
          isError: false,
        }
      },
      log: () => {},
    })
    runtime.loadConfigs()
    await runtime.run()

    await runtime.handleMessage(incoming('9', '90', 'hello'))
    await waitFor(() =>
      adapter.sent.some(item => item.text === 'agent reply'),
    )
    expect(calls[0]!.prompt).toBe('hello')
    expect(calls[0]!.cwd).toBe(tempConfigDir)
    expect(calls[0]!.onSessionId).toBeDefined()
    expect(
      loadSessions('telegram').chats['telegram:90']?.sessionId,
    ).toBe('sess-1')
    expect(
      loadSessions('telegram').chats['telegram:90']?.userId,
    ).toBe('9')

    await runtime.handleMessage(incoming('9', '90', 'again'))
    await waitFor(() => calls.length === 2)
    expect(calls[1]!.sessionId).toBe('sess-1')
  })

  test('same chat keeps its session across a runtime restart', async () => {
    configure(['1'])
    allowUser('9')
    const adapter = new FakeAdapter()
    const firstCalls: GatewayTurnOptions[] = []
    const first = new GatewayRuntime({
      createAdapter: () => adapter,
      runTurn: async options => {
        firstCalls.push(options)
        return {
          sessionId: options.sessionId ?? 'missing',
          text: 'first',
          isError: false,
        }
      },
      log: () => {},
    })
    first.loadConfigs()
    await first.run()
    await first.handleMessage(incoming('9', '90', 'one'))
    await waitFor(() => adapter.sent.some(item => item.text === 'first'))

    const persistedId = firstCalls[0]!.sessionId
    const secondCalls: GatewayTurnOptions[] = []
    const second = new GatewayRuntime({
      createAdapter: () => adapter,
      runTurn: async options => {
        secondCalls.push(options)
        return {
          sessionId: options.sessionId ?? 'missing',
          text: 'second',
          isError: false,
        }
      },
      log: () => {},
    })
    second.loadConfigs()
    await second.run()
    await second.handleMessage(incoming('9', '90', 'two'))
    await waitFor(() => adapter.sent.some(item => item.text === 'second'))
    expect(persistedId).toBeTruthy()
    expect(secondCalls[0]!.sessionId).toBe(persistedId)
  })

  test('/new archives the old session; /sessions and /resume restore it', async () => {
    configure(['1'])
    allowUser('9')
    const adapter = new FakeAdapter()
    const calls: GatewayTurnOptions[] = []
    const runtime = new GatewayRuntime({
      createAdapter: () => adapter,
      runTurn: async options => {
        calls.push(options)
        return {
          sessionId: options.sessionId ?? 'missing',
          text: `reply:${options.prompt}`,
          isError: false,
        }
      },
      log: () => {},
    })
    runtime.loadConfigs()
    await runtime.run()

    await runtime.handleMessage(incoming('9', '90', 'first'))
    await waitFor(() => adapter.sent.some(item => item.text === 'reply:first'))
    await waitForIdle(runtime, adapter)
    const firstSession = calls[0]!.sessionId!

    await runtime.handleMessage(incoming('9', '90', '/new'))
    await runtime.handleMessage(incoming('9', '90', 'second'))
    await waitFor(() => adapter.sent.some(item => item.text === 'reply:second'))
    await waitForIdle(runtime, adapter)
    const secondSession = calls[1]!.sessionId!
    expect(secondSession).not.toBe(firstSession)

    await runtime.handleMessage(incoming('9', '90', '/sessions'))
    const sessionsReply = adapter.sent.find(item =>
      item.text.startsWith('Your sessions:'),
    )
    expect(sessionsReply?.text).toContain(firstSession)
    expect(sessionsReply?.text).toContain(secondSession)
    expect(sessionsReply?.text).toContain('(current)')

    await runtime.handleMessage(
      incoming('9', '90', `/resume ${firstSession}`),
    )
    expect(
      adapter.sent.some(item =>
        item.text.includes(`Resumed session ${firstSession}`),
      ),
    ).toBe(true)
    await runtime.handleMessage(incoming('9', '90', 'third'))
    await waitFor(() => adapter.sent.some(item => item.text === 'reply:third'))
    expect(calls[2]!.sessionId).toBe(firstSession)
  })

  test('/stop aborts the turn but keeps the same chat session', async () => {
    configure(['1'])
    allowUser('9')
    const adapter = new FakeAdapter()
    const calls: GatewayTurnOptions[] = []
    const runtime = new GatewayRuntime({
      createAdapter: () => adapter,
      runTurn: options => {
        calls.push(options)
        if (calls.length === 1) {
          return new Promise(resolve => {
            options.abortSignal?.addEventListener('abort', () =>
              resolve({
                sessionId: options.sessionId ?? 'missing',
                text: 'stopped',
                isError: false,
              }),
            )
          })
        }
        return Promise.resolve({
          sessionId: options.sessionId ?? 'missing',
          text: 'next reply',
          isError: false,
        })
      },
      log: () => {},
    })
    runtime.loadConfigs()
    await runtime.run()

    await runtime.handleMessage(incoming('9', '90', 'first'))
    await waitFor(() => calls.length === 1)
    const sessionId = calls[0]!.sessionId!
    await runtime.handleMessage(incoming('9', '90', '/stop'))
    await waitForIdle(runtime, adapter)
    await runtime.handleMessage(incoming('9', '90', 'second'))
    await waitFor(() => adapter.sent.some(item => item.text === 'next reply'))
    expect(calls[1]!.sessionId).toBe(sessionId)
  })

  test('queue busy mode runs a second prompt after the first turn', async () => {
    configure(['1'])
    allowUser('9')
    const adapter = new FakeAdapter()
    const calls: GatewayTurnOptions[] = []
    let releaseFirst: (() => void) | undefined
    const runtime = new GatewayRuntime({
      createAdapter: () => adapter,
      runTurn: options => {
        calls.push(options)
        if (calls.length === 1) {
          return new Promise(resolve => {
            releaseFirst = () =>
              resolve({
                sessionId: 'sess-1',
                text: 'first reply',
                isError: false,
              })
          })
        }
        return Promise.resolve({
          sessionId: 'sess-1',
          text: `reply:${options.prompt}`,
          isError: false,
        })
      },
      log: () => {},
    })
    runtime.loadConfigs()
    await runtime.run()

    await runtime.handleMessage(incoming('9', '90', '/busy queue'))
    await runtime.handleMessage(incoming('9', '90', 'first'))
    await waitFor(() => calls.length === 1)
    await runtime.handleMessage(incoming('9', '90', 'second'))
    expect(adapter.sent.some(item => item.text.includes('Queued (#1)'))).toBe(
      true,
    )
    expect(calls).toHaveLength(1)

    releaseFirst?.()
    await waitFor(() => calls.length === 2)
    await waitFor(() =>
      adapter.sent.some(item => item.text === 'reply:second'),
    )
    expect(calls[1]!.prompt).toBe('second')
    expect(calls[1]!.sessionId).toBe('sess-1')
  })

  test('steer busy mode isolates queue scope and reruns an unconsumed steer', async () => {
    configure(['1'])
    allowUser('9')
    const adapter = new FakeAdapter()
    const calls: GatewayTurnOptions[] = []
    let releaseFirst: (() => void) | undefined
    const runtime = new GatewayRuntime({
      createAdapter: () => adapter,
      runTurn: options => {
        calls.push(options)
        if (calls.length === 1) {
          return new Promise(resolve => {
            releaseFirst = () =>
              resolve({ sessionId: 'sess-1', text: 'first', isError: false })
          })
        }
        return Promise.resolve({
          sessionId: 'sess-1',
          text: `steered:${options.prompt}`,
          isError: false,
        })
      },
      log: () => {},
    })
    runtime.loadConfigs()
    await runtime.run()

    await runtime.handleMessage(incoming('9', '90', 'first'))
    await waitFor(() => calls.length === 1)
    await runtime.handleMessage(incoming('9', '90', 'change plan'))
    expect(adapter.sent.some(item => item.text.includes('Steering'))).toBe(true)
    const queued = getCommandQueue()
    const activeSessionId = loadSessions('telegram').chats['telegram:90']?.sessionId
    expect(queued).toHaveLength(1)
    expect(queued[0]!.queueScope).toBe(activeSessionId)
    expect(queued[0]!.value).toBe('change plan')

    releaseFirst?.()
    await waitFor(() => calls.length === 2)
    await waitFor(() =>
      adapter.sent.some(item => item.text === 'steered:change plan'),
    )
    expect(getCommandQueue()).toHaveLength(0)
  })

  test('interrupt busy mode aborts the active turn and runs the new prompt', async () => {
    configure(['1'])
    allowUser('9')
    const adapter = new FakeAdapter()
    const calls: GatewayTurnOptions[] = []
    const runtime = new GatewayRuntime({
      createAdapter: () => adapter,
      runTurn: options => {
        calls.push(options)
        if (calls.length === 1) {
          return new Promise(resolve => {
            options.abortSignal?.addEventListener('abort', () =>
              resolve({
                sessionId: 'sess-1',
                text: 'aborted',
                isError: false,
              }),
            )
          })
        }
        return Promise.resolve({
          sessionId: 'sess-1',
          text: 'replacement reply',
          isError: false,
        })
      },
      log: () => {},
    })
    runtime.loadConfigs()
    await runtime.run()

    await runtime.handleMessage(incoming('9', '90', '/busy interrupt'))
    await runtime.handleMessage(incoming('9', '90', 'first'))
    await waitFor(() => calls.length === 1)
    await runtime.handleMessage(incoming('9', '90', 'replace it'))
    await waitFor(() => calls.length === 2)
    await waitFor(() =>
      adapter.sent.some(item => item.text === 'replacement reply'),
    )
    expect(calls[0]!.abortSignal?.aborted).toBe(true)
    expect(calls[1]!.prompt).toBe('replace it')
    expect(calls[1]!.sessionId).toBe('sess-1')
  })

  test('permission prompt is answered by /approve in chat', async () => {
    configure(['1'])
    allowUser('9')
    const adapter = new FakeAdapter()
    const runtime = new GatewayRuntime({
      createAdapter: () => adapter,
      runTurn: options =>
        new Promise(resolve => {
          options.onPermissionRequest?.({
            toolUseId: 'tool-1',
            toolName: 'Bash',
            input: { command: 'ls' },
            respond: (behavior) => {
              resolve({
                sessionId: 'sess-perm',
                text: `decision:${behavior}`,
                isError: false,
              })
            },
          })
        }),
      log: () => {},
    })
    runtime.loadConfigs()
    await runtime.run()

    await runtime.handleMessage(incoming('9', '90', 'run ls'))
    await waitFor(() =>
      adapter.sent.some(item => item.text.includes('Permission needed')),
    )

    await runtime.handleMessage(incoming('9', '90', '/approve'))
    await waitFor(() =>
      adapter.sent.some(item => item.text === 'decision:allow'),
    )
    expect(
      adapter.sent.some(item => item.text.includes('Approved Bash once')),
    ).toBe(true)
    expect(loadPlatformConfig('telegram')?.token).toBe('123:TOKEN')
  })
})
