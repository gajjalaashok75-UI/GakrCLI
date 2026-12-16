import { afterAll, describe, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const sandbox = mkdtempSync(join(tmpdir(), 'gakr-voice-connection-'))
const originalConfigDir = process.env.GAKR_CONFIG_DIR
process.env.GAKR_CONFIG_DIR = sandbox

// The connection reads the active model from settings; stub that seam so the
// guard chain can be exercised without touching the user's config.
const actualSettings = await import(
  `../../voice/stt/settings.js?real=${Date.now()}`
)
let activeModelId: string | null = null
mock.module('../../voice/stt/settings.js', () => ({
  ...actualSettings,
  getActiveModelIdFromSettings: () => activeModelId,
  getVoiceSettings: () => ({}),
}))

const { connectLocalStt, NO_MODEL_MESSAGE } = await import('./connection.js')
const { installModel } = await import('./install.js')

afterAll(() => {
  mock.module('../../voice/stt/settings.js', () => ({ ...actualSettings }))
  mock.restore()
  if (originalConfigDir === undefined) delete process.env.GAKR_CONFIG_DIR
  else process.env.GAKR_CONFIG_DIR = originalConfigDir
  rmSync(sandbox, { recursive: true, force: true })
})

type Captured = {
  errors: { message: string; fatal?: boolean }[]
  ready: number
}

function capture(): {
  callbacks: Parameters<typeof connectLocalStt>[0]
  state: Captured
} {
  const state: Captured = { errors: [], ready: 0 }
  return {
    state,
    callbacks: {
      onTranscript: () => {},
      onError: (message, opts) => {
        state.errors.push({ message, fatal: opts?.fatal })
      },
      onClose: () => {},
      onReady: () => {
        state.ready++
      },
    },
  }
}

describe('connectLocalStt guards', () => {
  test('no active model fails fast with the /voice hint', async () => {
    activeModelId = null
    const { callbacks, state } = capture()
    const conn = await connectLocalStt(callbacks)
    expect(conn).toBeNull()
    expect(state.ready).toBe(0)
    expect(state.errors).toHaveLength(1)
    expect(state.errors[0]!.message).toBe(NO_MODEL_MESSAGE)
    expect(state.errors[0]!.fatal).toBe(true)
  })

  test('an unknown model id is reported, not silently ignored', async () => {
    activeModelId = 'moonshine-huge'
    const { callbacks, state } = capture()
    const conn = await connectLocalStt(callbacks)
    expect(conn).toBeNull()
    expect(state.errors[0]!.message).toContain('moonshine-huge')
    expect(state.errors[0]!.fatal).toBe(true)
  })

  test('a model with an unimplemented engine cannot start', async () => {
    activeModelId = 'parakeet-tdt-0.6b-v2'
    const { callbacks, state } = capture()
    const conn = await connectLocalStt(callbacks)
    expect(conn).toBeNull()
    expect(state.errors[0]!.message).toContain('not implemented')
  })

  test('a blocked model cannot start', async () => {
    activeModelId = 'nemotron-3.5-asr-streaming'
    const { callbacks, state } = capture()
    const conn = await connectLocalStt(callbacks)
    expect(conn).toBeNull()
    expect(state.errors[0]!.message.length).toBeGreaterThan(0)
  })

  test('an enabled but not downloaded model asks for a download', async () => {
    activeModelId = 'moonshine-tiny'
    const { callbacks, state } = capture()
    const conn = await connectLocalStt(callbacks)
    expect(conn).toBeNull()
    expect(state.errors[0]!.message).toContain('not downloaded')
    expect(state.errors[0]!.fatal).toBe(true)
  })
})

describe('installModel guards', () => {
  test('refuses an unknown model without touching the network', async () => {
    const result = await installModel('not-a-model', () => {})
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('Unknown model')
  })

  test('refuses a blocked model and explains why', async () => {
    const result = await installModel('nemotron-3.5-asr-streaming', () => {})
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('onnx.data')
  })

  test('refuses a model whose engine is pending', async () => {
    const result = await installModel('parakeet-tdt-0.6b-v3', () => {})
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('not implemented')
  })
})
