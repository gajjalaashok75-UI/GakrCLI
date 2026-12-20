import { describe, test, expect, beforeEach, afterEach } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  acquireSharedMutationLock,
  releaseSharedMutationLock,
} from '../../test/sharedMutationLock.js'
import { setGakrCLIConfigHomeDirForTesting } from '../../utils/envUtils.js'
import {
  approvePairing,
  denyPairing,
  addOwner,
  getSenderRole,
  listPending,
  removeOwner,
  submitPairingRequest,
} from './access.js'
import {
  getPlatformConfigPath,
  getSessionsPath,
  listConfiguredPlatforms,
  loadAccess,
  loadApprovals,
  loadGatewayState,
  loadPlatformConfig,
  loadSessions,
  removeGatewayState,
  saveGatewayState,
} from './config.js'
import {
  saveGatewayPlatformConfig,
  parseOwnerIds,
  maskToken,
  runInteractiveConfigure,
} from './configure.js'
import {
  handleGatewayText,
  parseCommand,
} from './commands/router.js'
import type {
  GatewayCommandContext,
  GatewayDeps,
} from './commands/types.js'
import type {
  ChatApprovalState,
  ChatSessionState,
} from './types.js'
import {
  splitTelegramText,
  parseTelegramUpdate,
  TelegramAdapter,
  validateTelegramToken,
} from './adapters/telegram.js'
import {
  splitDiscordText,
  parseDiscordMessage,
  validateDiscordToken,
} from './adapters/discord.js'

let tempConfigDir = ''

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for test condition')
    }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

beforeEach(async () => {
  await acquireSharedMutationLock('services/gateway/gateway.test.ts')
  tempConfigDir = mkdtempSync(join(tmpdir(), 'gakrcli-gateway-test-'))
  setGakrCLIConfigHomeDirForTesting(tempConfigDir)
})

afterEach(() => {
  try {
    setGakrCLIConfigHomeDirForTesting(undefined)
    rmSync(tempConfigDir, { recursive: true, force: true })
  } finally {
    releaseSharedMutationLock()
  }
})

function configureTelegram(ownerIds: string[] = ['1']) {
  return saveGatewayPlatformConfig({
    platform: 'telegram',
    token: '123456:TEST-TOKEN',
    ownerIds,
    cwd: tempConfigDir,
    permissionMode: 'interactive',
    autoApprove: false,
  })
}

describe('gateway config and state layout', () => {
  test('saves config and state files under gateway/<platform>/', () => {
    const config = configureTelegram(['1', '2', '1'])
    expect(config.platform).toBe('telegram')
    expect(config.permissionMode).toBe('interactive')
    expect(loadPlatformConfig('telegram')?.token).toBe('123456:TEST-TOKEN')
    expect(listConfiguredPlatforms()).toEqual(['telegram'])
    expect(loadAccess('telegram').owners).toEqual(['1', '2'])
    expect(loadSessions('telegram').chats).toEqual({})
    expect(loadApprovals('telegram').chats).toEqual({})
    expect(existsSync(getPlatformConfigPath('telegram'))).toBe(true)
    expect(existsSync(getSessionsPath('telegram'))).toBe(true)
    if (process.platform !== 'win32') {
      expect(statSync(getPlatformConfigPath('telegram')).mode & 0o777).toBe(
        0o600,
      )
    }
  })

  test('gateway worker state round-trips', () => {
    saveGatewayState({
      pid: process.pid,
      platforms: ['telegram'],
      startedAt: '2026-01-01T00:00:00.000Z',
      cwd: tempConfigDir,
    })
    expect(loadGatewayState()?.pid).toBe(process.pid)
    removeGatewayState()
    expect(loadGatewayState()).toBeNull()
  })

  test('parseOwnerIds deduplicates and maskToken hides the secret', () => {
    expect(parseOwnerIds('1, 2 2,3')).toEqual(['1', '2', '3'])
    expect(maskToken('123456:SECRET')).toBe('123456:***')
    expect(maskToken('nocolon')).toBe('***')
  })
})

describe('gateway interactive configure service', () => {
  test('asks questions, validates token, and saves the answers', async () => {
    const answers = ['telegram', '123:abc', '1,2', tempConfigDir, 'plan', 'y']
    const questions: string[] = []
    const config = await runInteractiveConfigure(
      async question => {
        questions.push(question)
        return answers.shift() ?? ''
      },
      {
        validateToken: async () => ({ ok: true, username: 'testbot' }),
      },
    )
    expect(questions.length).toBe(6)
    expect(config.platform).toBe('telegram')
    expect(config.token).toBe('123:abc')
    expect(config.permissionMode).toBe('plan')
    expect(config.autoApprove).toBe(true)
    expect(config.cwd).toBe(tempConfigDir)
    expect(loadAccess('telegram').owners).toEqual(['1', '2'])
  })

  test('stops when the token is rejected and the user does not save', async () => {
    const answers = ['telegram', 'bad-token', 'n']
    await expect(
      runInteractiveConfigure(
        async () => answers.shift() ?? '',
        {
          validateToken: async () => ({ ok: false, error: 'Unauthorized' }),
          onInfo: () => {},
        },
      ),
    ).rejects.toThrow('Configuration cancelled.')
  })
})

describe('gateway access and pairing', () => {
  test('roles are owner, allowed, or unknown', () => {
    configureTelegram(['1'])
    expect(getSenderRole('telegram', '1')).toBe('owner')
    expect(getSenderRole('telegram', '9')).toBe('unknown')

    const result = submitPairingRequest('telegram', {
      userId: '9',
      username: 'guest',
      displayName: 'Guest',
    })
    expect(result?.created).toBe(true)
    expect(result?.code).toHaveLength(6)
    expect(result?.owners).toEqual(['1'])

    // Repeat request reuses the code and does not notify again.
    const again = submitPairingRequest('telegram', { userId: '9' })
    expect(again?.created).toBe(false)
    expect(again?.code).toBe(result!.code)

    const approval = approvePairing('telegram', result!.code.toLowerCase())
    expect(approval.request?.userId).toBe('9')
    expect(getSenderRole('telegram', '9')).toBe('allowed')
    expect(listPending('telegram')).toEqual([])
  })

  test('denyPairing removes a pending request', () => {
    configureTelegram(['1'])
    const result = submitPairingRequest('telegram', { userId: '7' })
    const denied = denyPairing('telegram', result!.code)
    expect(denied.request?.userId).toBe('7')
    expect(getSenderRole('telegram', '7')).toBe('unknown')
    expect(approvePairing('telegram', result!.code).error).toContain(
      'No pending',
    )
  })

  test('cannot remove the last owner; can add and remove owners', () => {
    configureTelegram(['1'])
    expect(removeOwner('telegram', '1').error).toBe(
      'Cannot remove the last owner.',
    )
    expect(addOwner('telegram', '2').added).toBe(true)
    expect(removeOwner('telegram', '1').removed).toBe(true)
    expect(loadAccess('telegram').owners).toEqual(['2'])
  })
})

function makeFakeDeps(overrides: Partial<GatewayDeps> = {}): GatewayDeps {
  return {
    version: () => '1.2.3',
    listModels: async () => ['model-a'],
    listProviders: async () => ({
      profiles: [
        { id: 'p1', name: 'Main', provider: 'openai', model: 'gpt' },
      ],
      activeId: 'p1',
    }),
    useProvider: async id => `switched ${id}`,
    listMcpServers: async () => [{ name: 'srv', enabled: true }],
    setMcpEnabled: async () => 'ok',
    listPlugins: async () => [{ id: 'pl@m', name: 'pl', enabled: true }],
    setPluginEnabled: async () => 'ok',
    listSkills: async () => [{ name: 'review', description: 'Review code' }],
    findPromptCommand: async (_cwd, name) =>
      name === 'review'
        ? {
            name: 'review',
            description: 'Review code',
            expand: async args => `Review prompt: ${args}`,
          }
        : null,
    ...overrides,
  }
}

function makeContext(options: {
  role?: 'owner' | 'allowed'
  active?: boolean
  pending?: boolean
} = {}) {
  let session: ChatSessionState | undefined = {
    sessionId: 'sess-1',
    userId: 'u1',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
  let approval: ChatApprovalState = { allowedTools: [] }
  const notifications: { userId: string; text: string }[] = []
  const responses: { behavior: string; always?: boolean }[] = []
  const pending = options.pending
    ? { toolUseId: 'tool-1', toolName: 'Bash' }
    : undefined

  const context: GatewayCommandContext = {
    platform: 'telegram',
    chatId: '100',
    chatKey: 'telegram:100',
    userId: 'u1',
    username: 'alice',
    displayName: 'Alice',
    role: options.role ?? 'allowed',
    config: {
      platform: 'telegram',
      enabled: true,
      token: 't',
      cwd: tempConfigDir,
      permissionMode: 'interactive',
      autoApprove: false,
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    get active() {
      return options.active === true
    },
    getSession: () => session,
    updateSession: patch => {
      session = {
        sessionId: session?.sessionId ?? 'new-session',
        userId: session?.userId ?? 'u1',
        ...session,
        ...patch,
        updatedAt: '2026-01-01T00:00:00.000Z',
      }
      return session
    },
    clearSession: () => {
      session = {
        sessionId: 'fresh-session',
        userId: 'u1',
        model: session?.model,
        updatedAt: '2026-01-01T00:00:00.000Z',
      }
      return session
    },
    listSessions: (): ChatSessionState[] =>
      session ? [session] : [],
    getApproval: () => approval,
    updateApproval: updater => {
      approval = updater(approval)
      return approval
    },
    stopTurn: () => false,
    getQueue: () => [],
    clearQueue: () => 0,
    pendingPermission: () => pending,
    respondToPermission: (behavior, always) => {
      responses.push({ behavior, always })
      if (always) {
        approval = {
          ...approval,
          allowedTools: [...approval.allowedTools, pending?.toolName ?? ''],
        }
      }
      return `responded ${behavior}${always ? ' always' : ''}`
    },
    notifyUser: async (userId, text) => {
      notifications.push({ userId, text })
    },
    deps: makeFakeDeps(),
  }

  return { context, notifications, responses, getSession: () => session, getApproval: () => approval }
}

describe('gateway command router', () => {
  test('plain text and file paths are prompts', async () => {
    const { context } = makeContext()
    expect(parseCommand('/tmp/file.txt')).toBeNull()
    expect(await handleGatewayText(context, 'hello')).toEqual({
      type: 'prompt',
      prompt: 'hello',
    })
    expect(await handleGatewayText(context, '/tmp/file.txt')).toEqual({
      type: 'prompt',
      prompt: '/tmp/file.txt',
    })
  })

  test('user and owner commands are separated', async () => {
    const user = makeContext({ role: 'allowed' })
    const userHelp = await handleGatewayText(user.context, '/help')
    expect(userHelp.type).toBe('reply')
    if (userHelp.type === 'reply') {
      expect(userHelp.text).toContain('/model')
      expect(userHelp.text).not.toContain('/mcp ')
    }
    const denied = await handleGatewayText(user.context, '/mcp')
    expect(denied).toEqual({
      type: 'reply',
      text: 'This command is owner-only.',
    })

    const owner = makeContext({ role: 'owner' })
    const ownerHelp = await handleGatewayText(owner.context, '/help')
    expect(ownerHelp.type).toBe('reply')
    if (ownerHelp.type === 'reply') {
      expect(ownerHelp.text).toContain('/mcp')
    }
    const ownerMcp = await handleGatewayText(owner.context, '/mcp')
    expect(ownerMcp.type).toBe('reply')
    if (ownerMcp.type === 'reply') {
      expect(ownerMcp.text).toContain('[on] srv')
    }
    const ownerProviders = await handleGatewayText(
      owner.context,
      '/providers',
    )
    expect(ownerProviders.type).toBe('reply')
    if (ownerProviders.type === 'reply') {
      expect(ownerProviders.text).toContain('* Main')
    }
  })

  test('unknown slash commands reply with an error', async () => {
    const { context } = makeContext()
    const result = await handleGatewayText(context, '/nope')
    expect(result.type).toBe('reply')
    if (result.type === 'reply') {
      expect(result.text).toContain('Unknown command: /nope')
    }
  })

  test('prompt commands and skills expand into agent prompts', async () => {
    const { context } = makeContext()
    const result = await handleGatewayText(context, '/review src/app.ts')
    expect(result).toEqual({
      type: 'prompt',
      prompt: 'Review prompt: src/app.ts',
      model: undefined,
      effort: undefined,
    })
  })

  test('/model and /effort update the chat session', async () => {
    const fake = makeContext()
    const setModel = await handleGatewayText(fake.context, '/model test-model')
    expect(setModel.type).toBe('reply')
    expect(fake.getSession()?.model).toBe('test-model')
    const showModel = await handleGatewayText(fake.context, '/model')
    expect(showModel.type).toBe('reply')
    if (showModel.type === 'reply') {
      expect(showModel.text).toContain('Model: test-model')
      expect(showModel.text).toContain('model-a')
    }

    await handleGatewayText(fake.context, '/effort high')
    expect(fake.getSession()?.effort).toBe('high')
    const bad = await handleGatewayText(fake.context, '/effort ultracode')
    expect(bad.type).toBe('reply')
    if (bad.type === 'reply') {
      expect(bad.text).toContain('Invalid effort')
    }
  })

  test('/new starts a fresh session unless a turn is active', async () => {
    const idle = makeContext()
    const fresh = await handleGatewayText(idle.context, '/new')
    expect(fresh.type).toBe('reply')
    if (fresh.type === 'reply') {
      expect(fresh.text).toContain('fresh-session')
    }
    const busy = makeContext({ active: true })
    const blocked = await handleGatewayText(busy.context, '/new')
    expect(blocked.type).toBe('reply')
    if (blocked.type === 'reply') {
      expect(blocked.text).toContain('still running')
    }
  })

  test('/busy, /queue, and /steer route prompts with the right busy mode', async () => {
    const fake = makeContext()
    const busy = await handleGatewayText(fake.context, '/busy queue')
    expect(busy.type).toBe('reply')
    expect(fake.getSession()?.busyMode).toBe('queue')
    const invalid = await handleGatewayText(fake.context, '/busy banana')
    expect(invalid.type).toBe('reply')
    if (invalid.type === 'reply') {
      expect(invalid.text).toContain('Invalid busy mode')
    }
    expect(await handleGatewayText(fake.context, '/queue')).toEqual({
      type: 'reply',
      text: 'Queue is empty.',
    })
    expect(await handleGatewayText(fake.context, '/queue fix the tests')).toEqual({
      type: 'prompt',
      prompt: 'fix the tests',
      mode: 'queue',
    })
    expect(await handleGatewayText(fake.context, '/steer use the other file')).toEqual({
      type: 'prompt',
      prompt: 'use the other file',
      mode: 'steer',
    })
    expect(await handleGatewayText(fake.context, '/steer')).toEqual({
      type: 'reply',
      text: 'Usage: /steer <prompt>',
    })
  })

  test('/approve and /approve always resolve pending tool permissions', async () => {
    const fake = makeContext({ pending: true })
    const once = await handleGatewayText(fake.context, '/approve')
    expect(once).toEqual({ type: 'reply', text: 'responded allow' })
    expect(fake.responses[0]).toEqual({
      behavior: 'allow',
      always: false,
    })

    const always = await handleGatewayText(
      fake.context,
      '/approve always',
    )
    expect(always.type).toBe('reply')
    expect(fake.responses[1]).toEqual({
      behavior: 'allow',
      always: true,
    })
    expect(fake.getApproval().allowedTools).toContain('Bash')
  })

  test('owner approves a pairing code from chat', async () => {
    configureTelegram(['1'])
    const request = submitPairingRequest('telegram', {
      userId: '42',
      username: 'newbie',
      displayName: 'New User',
    })
    const fake = makeContext({ role: 'owner' })
    const result = await handleGatewayText(
      fake.context,
      `/approve ${request!.code}`,
    )
    expect(result.type).toBe('reply')
    if (result.type === 'reply') {
      expect(result.text).toContain('Approved access')
    }
    expect(getSenderRole('telegram', '42')).toBe('allowed')
    expect(fake.notifications).toHaveLength(1)
    expect(fake.notifications[0]).toEqual({
      userId: '42',
      text: 'Your access request has been approved. Send /help to list commands.',
    })
  })

  test('allowed user cannot approve a pairing code', async () => {
    configureTelegram(['1'])
    const request = submitPairingRequest('telegram', { userId: '42' })
    const fake = makeContext({ role: 'allowed' })
    const result = await handleGatewayText(
      fake.context,
      `/approve ${request!.code}`,
    )
    expect(result).toEqual({
      type: 'reply',
      text: 'Pairing approval is owner-only. Use /approve or /approve always for a tool request.',
    })
    expect(getSenderRole('telegram', '42')).toBe('unknown')
  })
})

describe('telegram adapter helpers', () => {
  test('parses private text updates and ignores groups, bots, and non-text', () => {
    const base = {
      update_id: 1,
      message: {
        message_id: 10,
        from: {
          id: 55,
          is_bot: false,
          first_name: 'Alice',
          last_name: 'A',
          username: 'alice',
        },
        chat: { id: 55, type: 'private' },
        text: '  hello  ',
      },
    }
    expect(parseTelegramUpdate(base)).toEqual({
      platform: 'telegram',
      userId: '55',
      chatId: '55',
      username: 'alice',
      displayName: 'Alice A',
      text: 'hello',
      isGroup: false,
    })
    expect(
      parseTelegramUpdate({
        ...base,
        message: { ...base.message, chat: { id: -100, type: 'group' } },
      }),
    ).toBeNull()
    expect(
      parseTelegramUpdate({
        ...base,
        message: { ...base.message, from: { ...base.message.from, is_bot: true } },
      }),
    ).toBeNull()
    expect(
      parseTelegramUpdate({
        ...base,
        message: { message_id: 1, chat: base.message.chat, from: base.message.from },
      }),
    ).toBeNull()
  })

  test('splits long messages within the Telegram limit', () => {
    const text = Array.from({ length: 20 }, (_, i) => `line ${i} ${'x'.repeat(40)}`).join('\n')
    const chunks = splitTelegramText(text, 100)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(100)
    }
    expect(chunks.join('')).toContain('line 0')
    expect(chunks.join('')).toContain('line 19')
    expect(splitTelegramText('   ')).toEqual([])
  })

  test('long polling advances offset and runs different chats concurrently', async () => {
    const calls: { body: Record<string, unknown> }[] = []
    let releaseFirstChat: (() => void) | undefined
    const handled: string[] = []
    let pollCount = 0
    const fakeFetch = (async (
      _url: string,
      init?: { body?: string; signal?: AbortSignal },
    ) => {
      calls.push({ body: JSON.parse(init?.body ?? '{}') })
      pollCount += 1
      if (pollCount === 1) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: [
              {
                update_id: 1,
                message: {
                  from: { id: 1, is_bot: false, first_name: 'A' },
                  chat: { id: 10, type: 'private' },
                  text: 'a1',
                },
              },
              {
                update_id: 2,
                message: {
                  from: { id: 1, is_bot: false, first_name: 'A' },
                  chat: { id: 10, type: 'private' },
                  text: 'a2',
                },
              },
              {
                update_id: 3,
                message: {
                  from: { id: 2, is_bot: false, first_name: 'B' },
                  chat: { id: 20, type: 'private' },
                  text: 'b1',
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new Error('aborted')),
        )
      })
    }) as unknown as typeof fetch
    const adapter = new TelegramAdapter('123:TOKEN', {
      fetchImpl: fakeFetch,
      pollTimeoutSeconds: 1,
    })
    const started = adapter.start(async message => {
      handled.push(message.text)
      if (message.text === 'a1') {
        await new Promise<void>(resolve => {
          releaseFirstChat = resolve
        })
      }
    })
    await waitFor(() => handled.includes('b1'))
    expect(handled).toEqual(['a1', 'b1'])
    expect(calls[0]!.body).toMatchObject({
      offset: 0,
      timeout: 1,
      allowed_updates: ['message'],
    })
    await waitFor(() => calls.length >= 2)
    expect(calls[1]!.body.offset).toBe(4)
    releaseFirstChat?.()
    await waitFor(() => handled.includes('a2'))
    expect(handled).toEqual(['a1', 'b1', 'a2'])
    await adapter.stop()
    await started
  })

  test('sendMessage posts chunks through the Bot API', async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = []
    const fakeFetch = (async (url: string, init?: { body?: string }) => {
      calls.push({ url, body: JSON.parse(init?.body ?? '{}') })
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: {} }),
      }
    }) as unknown as typeof fetch
    const adapter = new TelegramAdapter('123:TOKEN', { fetchImpl: fakeFetch })
    await adapter.sendMessage('99', 'hello there')
    await adapter.sendToUser('77', 'direct')
    expect(calls[0]!.url).toBe(
      'https://api.telegram.org/bot123:TOKEN/sendMessage',
    )
    expect(calls[0]!.body).toMatchObject({
      chat_id: '99',
      text: 'hello there',
    })
    expect(calls[1]!.body).toMatchObject({ chat_id: '77', text: 'direct' })
  })

  test('validateTelegramToken reports ok and errors', async () => {
    const okFetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, result: { username: 'mybot' } }),
    })) as unknown as typeof fetch
    expect(await validateTelegramToken('token', okFetch)).toEqual({
      ok: true,
      username: 'mybot',
    })
    const badFetch = (async () => ({
      ok: false,
      status: 401,
      json: async () => ({ ok: false, description: 'Unauthorized' }),
    })) as unknown as typeof fetch
    expect(await validateTelegramToken('bad', badFetch)).toEqual({
      ok: false,
      error: 'Unauthorized',
    })
  })
})

  describe('discord adapter helpers', () => {
    test('parseDiscordMessage parses DMs and ignores group messages', () => {
      const dm = {
        author: { id: '42', username: 'user42', bot: false },
        content: 'hello',
        channel_id: '123',
        guild_id: undefined,
      }
      const group = {
        author: { id: '42', username: 'user42', bot: false },
        content: 'hello',
        channel_id: '123',
        guild_id: '999',
      }
      const bot = {
        author: { id: '42', username: 'bot42', bot: true },
        content: 'hello',
        channel_id: '123',
        guild_id: undefined,
      }
      expect(parseDiscordMessage(dm)).toEqual({
        platform: 'discord',
        userId: '42',
        chatId: '123',
        username: 'user42',
        displayName: 'user42',
        text: 'hello',
        isGroup: false,
      })
      expect(parseDiscordMessage(group)).toBeNull()
      expect(parseDiscordMessage(bot)).toBeNull()
    })

    test('splitDiscordText splits long text', () => {
      const text = 'A'.repeat(2000)
      const chunks = splitDiscordText(text)
      expect(chunks.length).toBeGreaterThan(1)
      for (const chunk of chunks) {
        expect(chunk.length).toBeLessThanOrEqual(2000)
      }
      expect(chunks.join('')).toContain('AAAA')
      expect(splitDiscordText('   ')).toEqual([])
    })

    test('validateDiscordToken reports ok and errors', async () => {
      const okFetch = (async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, username: 'myuser' }),
      })) as unknown as typeof fetch
      expect(await validateDiscordToken('token', okFetch)).toEqual({
        ok: true,
        username: 'myuser',
      })
      const badFetch = (async () => ({
        ok: false,
        status: 401,
        json: async () => ({ ok: false, message: 'Unauthorized' }),
      })) as unknown as typeof fetch
      expect(await validateDiscordToken('bad', badFetch)).toEqual({
        ok: false,
        error: 'Unauthorized',
      })
    })
  })
