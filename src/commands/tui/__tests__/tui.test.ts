import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import {
  _resetTmuxControlModeProbeForTesting,
  isFullscreenEnvEnabled,
} from '../../../utils/fullscreen.js'
import { getGlobalConfig, saveGlobalConfig } from '../../../utils/config.js'

mock.module('bun:bundle', () => ({
  feature: (_name: string) => true,
}))

mock.module('src/services/analytics/index.js', () => ({
  logEvent: () => {},
  stripProtoFields: (v: unknown) => v,
}))

const ENV_KEYS = [
  'GAKR_CODE_NO_FLICKER',
  'TMUX',
  'TERM_PROGRAM',
  'TERM',
] as const
const savedEnv = new Map<string, string | undefined>(
  ENV_KEYS.map(k => [k, process.env[k]]),
)

function clearModeEnv(): void {
  for (const k of ENV_KEYS) delete process.env[k]
}

beforeEach(() => {
  clearModeEnv()
  saveGlobalConfig(current => ({ ...current, flickerFreeMode: undefined }))
  _resetTmuxControlModeProbeForTesting()
})

afterEach(() => {
  saveGlobalConfig(current => ({ ...current, flickerFreeMode: undefined }))
  for (const k of ENV_KEYS) {
    const v = savedEnv.get(k)
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  _resetTmuxControlModeProbeForTesting()
})

async function invokeCmd(
  args: string,
): Promise<{ type: string; value: string }> {
  const { callTui } = await import('../index.js')
  return callTui(args) as Promise<{ type: string; value: string }>
}

describe('tui command metadata', () => {
  test('has correct name, type, and description', async () => {
    const mod = await import('../index.js')
    const cmd = mod.default
    expect(cmd.name).toBe('tui')
    expect(cmd.type).toBe('local-jsx')
    expect(cmd.description.toLowerCase()).toContain('display mode')
  })

  test('interactive and noninteractive entries are mutually gated', async () => {
    const mod = await import('../index.js')
    const interactiveEnabled = mod.default.isEnabled?.()
    const nonInteractiveEnabled = mod.tuiNonInteractive.isEnabled?.()

    expect(typeof interactiveEnabled).toBe('boolean')
    expect(nonInteractiveEnabled).toBe(!interactiveEnabled)
  })

  test('supportsNonInteractive is true', async () => {
    const mod = await import('../index.js')
    const cmd = mod.tuiNonInteractive as unknown as {
      supportsNonInteractive: boolean
      type: string
    }
    expect(cmd.type).toBe('local')
    expect(cmd.supportsNonInteractive).toBe(true)
  })

  test('local-jsx no args renders action panel without completing', async () => {
    const { call } = await import('../panel.js')
    const messages: string[] = []

    const node = await call(
      msg => {
        if (msg) messages.push(msg)
      },
      {} as never,
      '',
    )

    expect(node).not.toBeNull()
    expect(messages).toHaveLength(0)
  })

  test('local-jsx explicit args completes through onDone', async () => {
    const { call } = await import('../panel.js')
    const messages: string[] = []

    const node = await call(
      msg => {
        if (msg) messages.push(msg)
      },
      {} as never,
      'status',
    )

    expect(node).toBeNull()
    expect(messages.join('\n')).toContain('TUI Mode Status')
  })
})

describe('tui status subcommand', () => {
  test('reports inline when no preference is set', async () => {
    const result = await invokeCmd('status')
    expect(result.type).toBe('text')
    expect(result.value).toContain('TUI Mode Status')
    expect(result.value).toContain('Effective mode:  inline')
    expect(result.value).toContain('not set (defaults to inline)')
  })

  test('reports the persisted fullscreen preference as effective', async () => {
    saveGlobalConfig(current => ({ ...current, flickerFreeMode: true }))
    const result = await invokeCmd('status')
    expect(result.value).toContain('Effective mode:  fullscreen')
    expect(result.value).toContain('Preference:      fullscreen')
  })
})

describe('tui on/fullscreen subcommand', () => {
  test('persists flickerFreeMode=true in global config', async () => {
    expect(getGlobalConfig().flickerFreeMode).toBeUndefined()
    const result = await invokeCmd('on')
    expect(result.type).toBe('text')
    expect(getGlobalConfig().flickerFreeMode).toBe(true)
    expect(result.value).toContain('fullscreen')
  })

  test('the fullscreen alias behaves like on', async () => {
    await invokeCmd('fullscreen')
    expect(getGlobalConfig().flickerFreeMode).toBe(true)
    expect(isFullscreenEnvEnabled()).toBe(true)
  })

  test('takes effect immediately (drives the active display check)', async () => {
    await invokeCmd('on')
    expect(isFullscreenEnvEnabled()).toBe(true)
    await invokeCmd('off')
    expect(isFullscreenEnvEnabled()).toBe(false)
  })
})

describe('tui off/inline subcommand', () => {
  test('persists flickerFreeMode=false in global config', async () => {
    saveGlobalConfig(current => ({ ...current, flickerFreeMode: true }))
    const result = await invokeCmd('off')
    expect(result.type).toBe('text')
    expect(getGlobalConfig().flickerFreeMode).toBe(false)
    expect(result.value).toContain('inline')
  })

  test('the inline alias behaves like off', async () => {
    saveGlobalConfig(current => ({ ...current, flickerFreeMode: true }))
    await invokeCmd('inline')
    expect(getGlobalConfig().flickerFreeMode).toBe(false)
    expect(isFullscreenEnvEnabled()).toBe(false)
  })
})

describe('tui toggle subcommand', () => {
  test('toggle with no preference enables fullscreen', async () => {
    const result = await invokeCmd('')
    expect(result.type).toBe('text')
    expect(result.value).toContain('fullscreen')
    expect(getGlobalConfig().flickerFreeMode).toBe(true)
  })

  test('toggle again disables fullscreen', async () => {
    await invokeCmd('')
    expect(getGlobalConfig().flickerFreeMode).toBe(true)

    const result = await invokeCmd('toggle')
    expect(result.type).toBe('text')
    expect(result.value).toContain('inline')
    expect(getGlobalConfig().flickerFreeMode).toBe(false)
  })
})

describe('tui env and tmux precedence', () => {
  test('GAKR_CODE_NO_FLICKER=1 forces fullscreen even after off', async () => {
    process.env.GAKR_CODE_NO_FLICKER = '1'
    const result = await invokeCmd('off')
    // Preference is saved, but the env override keeps fullscreen effective.
    expect(getGlobalConfig().flickerFreeMode).toBe(false)
    expect(result.value).toContain('effective display mode is fullscreen')
  })

  test('GAKR_CODE_NO_FLICKER=0 forces inline even after on', async () => {
    process.env.GAKR_CODE_NO_FLICKER = '0'
    const result = await invokeCmd('on')
    expect(getGlobalConfig().flickerFreeMode).toBe(true)
    expect(result.value).toContain('effective display mode is inline')
  })

  test('tmux -C reports the effective inline mode', async () => {
    process.env.TMUX = '/tmp/tmux-test'
    process.env.TERM_PROGRAM = 'iTerm.app'
    process.env.TERM = 'xterm-256color'
    _resetTmuxControlModeProbeForTesting()

    const result = await invokeCmd('fullscreen')
    expect(getGlobalConfig().flickerFreeMode).toBe(true)
    expect(isFullscreenEnvEnabled()).toBe(false)
    expect(result.value).toContain('effective display mode is inline')
  })
})

describe('tui unknown subcommand', () => {
  test('returns usage text for unknown subcommand', async () => {
    const result = await invokeCmd('foobar')
    expect(result.type).toBe('text')
    expect(result.value).toContain('Usage')
    expect(getGlobalConfig().flickerFreeMode).toBeUndefined()
  })
})
