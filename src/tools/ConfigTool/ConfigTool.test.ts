import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { feature } from 'bun:bundle'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const voiceFeatureEnabled = feature('VOICE_MODE') ? true : false

const sandbox = mkdtempSync(join(tmpdir(), 'gakr-config-tool-'))
const originalConfigDir = process.env.GAKR_CONFIG_DIR
process.env.GAKR_CONFIG_DIR = sandbox

let voiceAllowed = true
let growthBookAllowed = true
let activeModelId: string | null = 'moonshine-tiny'
let recordingAvailable = true
let depsAvailable = true
let micGranted = true

const actualVoiceMode = await import(
  `../../voice/voiceModeEnabled.js?real=${Date.now()}`
)
mock.module('../../voice/voiceModeEnabled.js', () => ({
  ...actualVoiceMode,
  isVoiceGrowthBookEnabled: () => growthBookAllowed,
  isVoiceModeEnabled: () => voiceAllowed,
  isVoiceAvailable: () => growthBookAllowed,
}))

const actualConnection = await import(
  `../../voice/stt/connection.js?real=${Date.now()}`
)
mock.module('../../voice/stt/connection.js', () => ({
  ...actualConnection,
  getActiveModelId: () => activeModelId,
}))

const actualVoiceService = await import(
  `../../services/voice.js?real=${Date.now()}`
)
mock.module('../../services/voice.js', () => ({
  ...actualVoiceService,
  checkRecordingAvailability: async () =>
    recordingAvailable
      ? { available: true, reason: null }
      : { available: false, reason: 'No microphone here.' },
  checkVoiceDependencies: async () =>
    depsAvailable ? { available: true } : { available: false, installCommand: null },
  requestMicrophonePermission: async () => micGranted,
}))

// Settings change notifications fan out to global listeners, which can hold
// mocks leaked by unrelated tests. A no-op keeps this test isolated.
const actualChangeDetector = await import(
  `../../utils/settings/changeDetector.js?real=${Date.now()}`
)
mock.module('../../utils/settings/changeDetector.js', () => ({
  ...actualChangeDetector,
  settingsChangeDetector: {
    ...actualChangeDetector.settingsChangeDetector,
    notifyChange: () => {},
  },
}))
const { getInitialSettings, updateSettingsForSource } = await import(
  '../../utils/settings/settings.js'
)
const { STT_MODELS } = await import('../../voice/stt/catalog.js')
const { manifestDir, removeModel, writeManifest } = await import(
  '../../voice/stt/store.js'
)
const { ConfigTool } = await import('./ConfigTool.js')

const tiny = STT_MODELS.find(m => m.id === 'moonshine-tiny')!

async function writeTinyManifest(): Promise<void> {
  await writeManifest(manifestDir(tiny), {
    modelId: tiny.id,
    revision: tiny.revision,
    engineId: tiny.engineId,
    installedAt: new Date().toISOString(),
    sizeBytes: 1234,
    files: [],
  })
}

const context = { setAppState: () => {} } as never

function resetSettings(): void {
  const result = updateSettingsForSource('userSettings', { voiceEnabled: false })
  if (result.error) throw new Error(String(result.error))
}

beforeAll(() => {
  process.env.GAKR_CONFIG_DIR = sandbox
})

beforeEach(async () => {
  voiceAllowed = true
  growthBookAllowed = true
  activeModelId = 'moonshine-tiny'
  recordingAvailable = true
  depsAvailable = true
  micGranted = true
  await removeModel(tiny)
  await writeTinyManifest()
  resetSettings()
})

afterAll(() => {
  mock.module('../../voice/voiceModeEnabled.js', () => ({ ...actualVoiceMode }))
  mock.module('../../voice/stt/connection.js', () => ({ ...actualConnection }))
  mock.module('../../services/voice.js', () => ({ ...actualVoiceService }))
  mock.module('../../utils/settings/changeDetector.js', () => ({
    ...actualChangeDetector,
  }))
  mock.restore()
  if (originalConfigDir === undefined) delete process.env.GAKR_CONFIG_DIR
  else process.env.GAKR_CONFIG_DIR = originalConfigDir
  rmSync(sandbox, { recursive: true, force: true })
})

describe.skipIf(!voiceFeatureEnabled)('ConfigTool voice preflight', () => {
  test('local STT does not require a Gakr.ai account', async () => {
    const { data } = await ConfigTool.call(
      { setting: 'voiceEnabled', value: true },
      context,
    )
    expect(data.success).toBe(true)
    expect(data.newValue).toBe(true)
    expect(String(data.error ?? '')).not.toContain('Gakr.ai account')
    expect(String(data.error ?? '')).not.toContain('/login')
    expect(getInitialSettings().voiceEnabled).toBe(true)
  })

  test('a valid local model and microphone allow enabling voice', async () => {
    const { data } = await ConfigTool.call(
      { setting: 'voiceEnabled', value: true },
      context,
    )
    expect(data.success).toBe(true)
  })

  test('GrowthBook kill switch blocks enabling with an availability message', async () => {
    growthBookAllowed = false
    const { data } = await ConfigTool.call(
      { setting: 'voiceEnabled', value: true },
      context,
    )
    expect(data.success).toBe(false)
    expect(data.error).toBe('Voice mode is not available.')
    expect(String(data.error)).not.toContain('account')
    expect(getInitialSettings().voiceEnabled).not.toBe(true)
  })

  test('GrowthBook feature availability blocks when the runtime gate is off', async () => {
    voiceAllowed = false
    const { data } = await ConfigTool.call(
      { setting: 'voiceEnabled', value: true },
      context,
    )
    expect(data.success).toBe(false)
    expect(data.error).toBe('Voice mode is not available.')
    expect(getInitialSettings().voiceEnabled).not.toBe(true)
  })

  test('a missing model still blocks enabling voice', async () => {
    activeModelId = null
    const { data } = await ConfigTool.call(
      { setting: 'voiceEnabled', value: true },
      context,
    )
    expect(data.success).toBe(false)
    expect(data.error).toContain('No STT model is enabled')
  })

  test('an unknown active model id blocks enabling voice', async () => {
    activeModelId = 'missing-model'
    const { data } = await ConfigTool.call(
      { setting: 'voiceEnabled', value: true },
      context,
    )
    expect(data.success).toBe(false)
    expect(data.error).toContain('no longer available')
  })

  test('a not-downloaded active model blocks enabling voice', async () => {
    await removeModel(tiny)
    const { data } = await ConfigTool.call(
      { setting: 'voiceEnabled', value: true },
      context,
    )
    expect(data.success).toBe(false)
    expect(data.error).toContain('not downloaded')
  })

  test('a blocked active model blocks enabling voice', async () => {
    activeModelId = 'nemotron-3.5-asr-streaming'
    const { data } = await ConfigTool.call(
      { setting: 'voiceEnabled', value: true },
      context,
    )
    expect(data.success).toBe(false)
    expect(data.error).toContain('cannot be used')
  })

  test('unrelated settings still work normally', async () => {
    const { data } = await ConfigTool.call(
      { setting: 'theme', value: 'dark' },
      context,
    )
    expect(data.success).toBe(true)
    const unknown = await ConfigTool.call(
      { setting: 'notARealSetting', value: true },
      context,
    )
    expect(unknown.data.success).toBe(false)
    expect(unknown.data.error).toContain('Unknown setting')
  })
})
