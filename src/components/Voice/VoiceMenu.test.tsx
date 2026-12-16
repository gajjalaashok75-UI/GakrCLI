import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { PassThrough } from 'node:stream'
import { stripVTControlCharacters as stripAnsi } from 'node:util'
import React from 'react'
import { createRoot } from '../../ink.js'

const sandbox = mkdtempSync(join(tmpdir(), 'gakr-voice-menu-'))
const originalConfigDir = process.env.GAKR_CONFIG_DIR
process.env.GAKR_CONFIG_DIR = sandbox

type Root = Awaited<ReturnType<typeof createRoot>>

const { getInitialSettings, updateSettingsForSource } = await import(
  '../../utils/settings/settings.js'
)
// Settings change notifications fan out to global listeners, which can hold
// mocks leaked by unrelated component tests. Noise-free no-op avoids coupling
// this test to those listeners while still exercising the menu's writes.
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
const { STT_MODELS } = await import('../../voice/stt/catalog.js')
const { manifestDir, removeModel, writeManifest } = await import(
  '../../voice/stt/store.js'
)

// Mock the install module with mutable delegates so success/failure paths can
// be driven deterministically without network or real model downloads. The
// real module is spread back for every other export and restored afterAll.
const actualInstall = await import(
  `../../voice/stt/install.js?real=${Date.now()}`
)
let installImpl: typeof actualInstall.installModel = actualInstall.installModel
let deleteImpl: typeof actualInstall.deleteModel = actualInstall.deleteModel
let installedImpl: typeof actualInstall.isInstalled = actualInstall.isInstalled
mock.module('../../voice/stt/install.js', () => ({
  ...actualInstall,
  installModel: (...args: Parameters<typeof actualInstall.installModel>) =>
    installImpl(...args),
  deleteModel: (...args: Parameters<typeof actualInstall.deleteModel>) =>
    deleteImpl(...args),
  isInstalled: (...args: Parameters<typeof actualInstall.isInstalled>) =>
    installedImpl(...args),
}))

const { VoiceMenu } = await import('./VoiceMenu.js')

const tiny = STT_MODELS.find(m => m.id === 'moonshine-tiny')!

function createTestStreams(): {
  stdout: PassThrough
  stdin: PassThrough & {
    isTTY: boolean
    setRawMode: (mode: boolean) => void
    ref: () => void
    unref: () => void
  }
  output: () => string
} {
  const stdout = new PassThrough()
  const stdin = new PassThrough() as PassThrough & {
    isTTY: boolean
    setRawMode: (mode: boolean) => void
    ref: () => void
    unref: () => void
  }
  let buffer = ''
  stdout.on('data', chunk => {
    buffer += chunk.toString()
  })
  stdin.isTTY = true
  stdin.setRawMode = () => {}
  stdin.ref = () => {}
  stdin.unref = () => {}
  ;(stdout as unknown as { columns: number }).columns = 120
  return { stdout, stdin, output: () => stripAnsi(buffer) }
}

async function waitFor(
  output: () => string,
  predicate: (text: string) => boolean,
  timeoutMs = 2500,
): Promise<string> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const text = output()
    if (predicate(text)) return text
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  return output()
}

async function mount(): Promise<{
  root: Root
  stdin: PassThrough
  output: () => string
  done: string[]
}> {
  const { stdout, stdin, output } = createTestStreams()
  const root = await createRoot({
    stdout: stdout as unknown as NodeJS.WriteStream,
    stdin: stdin as unknown as NodeJS.ReadStream,
    patchConsole: false,
  })
  const done: string[] = []
  root.render(<VoiceMenu onDone={message => done.push(message)} />)
  return { root, stdin, output, done }
}

const DOWN = '\x1B[B'
const ENTER = '\r'

async function press(stdin: PassThrough, key: string, settleMs = 40): Promise<void> {
  stdin.write(key)
  await new Promise(resolve => setTimeout(resolve, settleMs))
}

function currentActiveModelId(): string | null {
  const settings = getInitialSettings() as {
    voice?: { stt?: { activeModelId?: string | null } }
  }
  return settings.voice?.stt?.activeModelId ?? null
}

function setSettings(patch: Record<string, unknown>): void {
  const result = updateSettingsForSource('userSettings', patch)
  if (result.error) throw new Error(String(result.error))
}

async function installTinyManifest(): Promise<void> {
  await writeManifest(manifestDir(tiny), {
    modelId: tiny.id,
    revision: tiny.revision,
    engineId: tiny.engineId,
    installedAt: new Date().toISOString(),
    sizeBytes: 1234,
    files: [],
  })
}

function lockFileFor(name: string): string {
  const dir = join(sandbox, 'voice-models', '.locks')
  mkdirSync(dir, { recursive: true })
  return join(dir, `${name}.lock`)
}

function spawnWorker(): { pid: number; kill: () => void; exited: Promise<number> } {
  const child = Bun.spawn(['bun', '-e', 'setInterval(() => {}, 1000)'], {
    stdout: 'ignore',
    stderr: 'ignore',
  })
  return {
    pid: child.pid,
    kill: () => child.kill(),
    exited: child.exited,
  }
}

function lastFrame(text: string): string {
  return text.trimEnd().split(/\n─+\n/).pop() ?? ''
}

async function waitForFrame(
  output: () => string,
  predicate: (frame: string) => boolean,
  timeoutMs = 2500,
): Promise<string> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const frame = lastFrame(output())
    if (predicate(frame)) return frame
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  return lastFrame(output())
}

beforeAll(() => {
  process.env.GAKR_CONFIG_DIR = sandbox
})

beforeEach(() => {
  rmSync(join(sandbox, 'voice-models'), { recursive: true, force: true })
  setSettings({
    voiceEnabled: false,
    voice: { stt: { activeModelId: null, installed: {} } },
  })
  installImpl = actualInstall.installModel
  deleteImpl = actualInstall.deleteModel
  installedImpl = actualInstall.isInstalled
})

afterAll(() => {
  mock.module('../../voice/stt/install.js', () => ({ ...actualInstall }))
  mock.module('../../utils/settings/changeDetector.js', () => ({
    ...actualChangeDetector,
  }))
  mock.restore()
  if (originalConfigDir === undefined) delete process.env.GAKR_CONFIG_DIR
  else process.env.GAKR_CONFIG_DIR = originalConfigDir
  rmSync(sandbox, { recursive: true, force: true })
})

describe('VoiceMenu', () => {
  test('root menu offers STT, Voice and Done', async () => {
    const { root, output } = await mount()
    const text = await waitFor(output, t => t.includes('Voice'))
    expect(text).toContain('STT')
    expect(text).toContain('Voice')
    expect(text).toContain('Done')
    expect(text).not.toContain('TTS')
    root.unmount()
  })

  test('Done closes the menu like Escape', async () => {
    const { root, stdin, output, done } = await mount()
    await waitFor(output, t => t.includes('Done'))
    await press(stdin, DOWN)
    await press(stdin, DOWN)
    await press(stdin, ENTER)
    await waitFor(() => (done.length > 0 ? 'done' : ''), t => t === 'done')
    expect(done).toHaveLength(1)
    root.unmount()
  })

  test('STT model list has a Back option that returns to root', async () => {
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('STT'))
    await press(stdin, ENTER)
    await waitFor(output, t => t.includes('Nemotron'))
    for (let i = 0; i < 5; i++) await press(stdin, DOWN, 30)
    await press(stdin, ENTER)
    const text = await waitFor(
      output,
      t => (t.trimEnd().split(/\n─+\n/).pop() ?? '').includes('Done'),
    )
    const frame = lastFrame(text)
    expect(frame).toContain('Done')
    expect(frame).not.toContain('Choose a local')
    root.unmount()
  })

  test('toggling Voice with no model warns and keeps voiceEnabled false', async () => {
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('Voice'))
    await press(stdin, DOWN)
    await press(stdin, ENTER)
    const text = await waitFor(output, t => t.includes('No STT model'))
    expect(text).toContain('No STT model is enabled')
    expect(lastFrame(text)).toContain('Voice  Off')
    expect(getInitialSettings().voiceEnabled).not.toBe(true)
    root.unmount()
  })

  test('an invalid active model id prevents enabling Voice', async () => {
    setSettings({
      voiceEnabled: false,
      voice: { stt: { activeModelId: 'missing-model', installed: {} } },
    })
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('Voice'))
    await press(stdin, DOWN)
    await press(stdin, ENTER)
    const text = await waitFor(output, t => t.includes('no longer available'))
    expect(lastFrame(text)).toContain('Voice  Off')
    expect(getInitialSettings().voiceEnabled).not.toBe(true)
    root.unmount()
  })

  test('an uninstalled active model prevents enabling Voice', async () => {
    setSettings({
      voiceEnabled: false,
      voice: { stt: { activeModelId: 'moonshine-tiny', installed: {} } },
    })
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('Voice'))
    await press(stdin, DOWN)
    await press(stdin, ENTER)
    const text = await waitFor(output, t => t.includes('not downloaded'))
    expect(lastFrame(text)).toContain('Voice  Off')
    expect(getInitialSettings().voiceEnabled).not.toBe(true)
    root.unmount()
  })

  test('an installed and enabled model allows Voice to be enabled', async () => {
    await installTinyManifest()
    setSettings({
      voiceEnabled: false,
      voice: { stt: { activeModelId: 'moonshine-tiny', installed: {} } },
    })
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('Voice'))
    await press(stdin, DOWN)
    await press(stdin, ENTER)
    const text = await waitFor(output, t => t.includes('Voice enabled'))
    expect(lastFrame(text)).toContain('Voice  On')
    expect(getInitialSettings().voiceEnabled).toBe(true)
    root.unmount()
  })

  test('STT screen lists the five built-in models', async () => {
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('STT'))
    await press(stdin, ENTER)
    const text = await waitFor(output, t => t.includes('Moonshine Tiny'))
    expect(text).toContain('Moonshine Tiny')
    expect(text).toContain('Moonshine Base')
    expect(text).toContain('Parakeet TDT 0.6B v2')
    expect(text).toContain('Parakeet TDT 0.6B v3')
    expect(text).toContain('Nemotron 3.5 ASR Streaming')
    expect(text).toContain('recommended')
    root.unmount()
  })

  test('model detail shows size, licence and status', async () => {
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('STT'))
    await press(stdin, ENTER)
    await waitFor(output, t => t.includes('Moonshine Tiny'))
    await press(stdin, ENTER)
    const text = await waitFor(output, t => t.includes('Download size'))
    expect(text).toContain('32 MB')
    expect(text).toContain('MIT')
    expect(text).toContain('not downloaded')
    expect(text).toContain('Download')
    root.unmount()
  })

  test('a blocked model explains why it cannot be downloaded', async () => {
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('STT'))
    await press(stdin, ENTER)
    await waitFor(output, t => t.includes('Nemotron'))
    for (let i = 0; i < 4; i++) await press(stdin, DOWN, 30)
    await press(stdin, ENTER)
    const text = await waitFor(output, t => t.includes('onnx.data'))
    expect(text).toContain('blocked')
    expect(text).toContain('onnx.data')
    root.unmount()
  })

  test('Escape from the root menu closes it', async () => {
    const { root, stdin, output, done } = await mount()
    await waitFor(output, t => t.includes('Voice'))
    await press(stdin, '\x1B')
    await waitFor(() => (done.length > 0 ? 'done' : ''), t => t === 'done')
    expect(done).toHaveLength(1)
    root.unmount()
  })

  test('Back from model detail clears the previous message', async () => {
    await installTinyManifest()
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('STT'))
    await press(stdin, ENTER)
    await waitFor(output, t => t.includes('Moonshine Tiny'))
    await press(stdin, ENTER)
    await waitFor(output, t => t.includes('Download size'))
    // Enable is action index 0; triggering it sets a success message.
    await press(stdin, ENTER, 80)
    await waitFor(output, t => t.includes('active STT model'))
    // Move to Back (third action) and press Enter.
    await press(stdin, DOWN)
    await press(stdin, DOWN)
    await press(stdin, ENTER)
    const frame = await waitForFrame(output, t => t.includes('Choose a local'))
    expect(frame).not.toContain('is now the active STT model')
    root.unmount()
  })

  test('an active model without a manifest can still be disabled', async () => {
    setSettings({
      voiceEnabled: true,
      voice: { stt: { activeModelId: 'moonshine-tiny', installed: {} } },
    })
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('STT'))
    await press(stdin, ENTER)
    await waitFor(output, t => t.includes('Moonshine Tiny'))
    await press(stdin, ENTER)
    await waitFor(output, t => t.includes('Disable'))
    await press(stdin, ENTER)
    await waitFor(output, t => t.includes('disabled'))
    expect(currentActiveModelId()).toBeNull()
    root.unmount()
  })

  test('successful installation updates the catalog and shows a message', async () => {
    installImpl = async () => {
      await installTinyManifest()
      return { ok: true, sizeBytes: 5_000_000 }
    }
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('STT'))
    await press(stdin, ENTER)
    await waitFor(output, t => t.includes('Moonshine Tiny'))
    await press(stdin, ENTER)
    await waitFor(output, t => t.includes('Download'))
    await press(stdin, ENTER, 100)
    const frame = await waitForFrame(output, t => t.includes('Installed Moonshine Tiny'))
    expect(frame).toContain('5.0 MB')
    expect(frame).not.toContain('Downloading')
    root.unmount()
  })

  test('failed installation shows the error and restores keyboard input', async () => {
    installImpl = async () => {
      throw new Error('disk is full')
    }
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('STT'))
    await press(stdin, ENTER)
    await waitFor(output, t => t.includes('Moonshine Tiny'))
    await press(stdin, ENTER)
    await waitFor(output, t => t.includes('Download'))
    await press(stdin, ENTER, 100)
    const frame = await waitForFrame(output, t => t.includes('disk is full'))
    expect(frame).not.toContain('Downloading Moonshine Tiny…')
    // Escape must still work after the failure.
    await press(stdin, '\x1B')
    await waitForFrame(output, t => t.includes('Choose a local'))
    root.unmount()
  })

  test('lock contention during installation does not freeze the menu', async () => {
    const worker = spawnWorker()
    try {
      writeFileSync(
        lockFileFor('moonshine-tiny'),
        JSON.stringify({ pid: worker.pid, token: 'held', createdAt: new Date().toISOString() }),
        'utf8',
      )
      const { root, stdin, output } = await mount()
      await waitFor(output, t => t.includes('STT'))
      await press(stdin, ENTER)
      await waitFor(output, t => t.includes('Moonshine Tiny'))
      await press(stdin, ENTER)
      await waitFor(output, t => t.includes('Download'))
      await press(stdin, ENTER, 100)
      const frame = await waitForFrame(output, t => t.includes('Install failed'))
      expect(frame).toContain('already modifying')
      expect(frame).not.toContain('Installing the local speech runtime')
      await press(stdin, '\x1B')
      await waitForFrame(output, t => t.includes('Choose a local'))
      root.unmount()
    } finally {
      worker.kill()
      await worker.exited
    }
  })

  test('successful deletion removes the model and shows a message', async () => {
    await installTinyManifest()
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('STT'))
    await press(stdin, ENTER)
    await waitFor(output, t => t.includes('Moonshine Tiny'))
    await press(stdin, ENTER)
    await waitFor(output, t => t.includes('Enable'))
    // installed actions: Enable (0), Delete (1), Back (2)
    await press(stdin, DOWN)
    await press(stdin, ENTER, 100)
    await waitFor(output, t => t.includes('deleted.'))
    expect(existsSync(manifestDir(tiny))).toBe(false)
    root.unmount()
  })

  test('failed deletion shows the error and restores keyboard input', async () => {
    await installTinyManifest()
    deleteImpl = async () => {
      throw new Error('permission denied')
    }
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('STT'))
    await press(stdin, ENTER)
    await waitFor(output, t => t.includes('Moonshine Tiny'))
    await press(stdin, ENTER)
    await waitFor(output, t => t.includes('Enable'))
    await press(stdin, DOWN)
    await press(stdin, ENTER, 100)
    const frame = await waitForFrame(output, t => t.includes('permission denied'))
    expect(frame).toContain('Delete failed')
    await press(stdin, '\x1B')
    await waitForFrame(output, t => t.includes('Choose a local'))
    root.unmount()
  })

  test('lock contention during deletion does not freeze the menu', async () => {
    await installTinyManifest()
    const worker = spawnWorker()
    try {
      writeFileSync(
        lockFileFor('moonshine-tiny'),
        JSON.stringify({ pid: worker.pid, token: 'held', createdAt: new Date().toISOString() }),
        'utf8',
      )
      const { root, stdin, output } = await mount()
      await waitFor(output, t => t.includes('STT'))
      await press(stdin, ENTER)
      await waitFor(output, t => t.includes('Moonshine Tiny'))
      await press(stdin, ENTER)
      await waitFor(output, t => t.includes('Enable'))
      await press(stdin, DOWN)
      await press(stdin, ENTER, 100)
      const frame = await waitForFrame(output, t => t.includes('Delete failed'))
      expect(frame).toContain('already modifying')
      await press(stdin, '\x1B')
      await waitForFrame(output, t => t.includes('Choose a local'))
      root.unmount()
    } finally {
      worker.kill()
      await worker.exited
    }
  })

  test('deleting or disabling the active model keeps settings consistent', async () => {
    await installTinyManifest()
    setSettings({
      voiceEnabled: true,
      voice: { stt: { activeModelId: 'moonshine-tiny', installed: {} } },
    })
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('STT'))
    await press(stdin, ENTER)
    await waitFor(output, t => t.includes('Moonshine Tiny'))
    await press(stdin, ENTER)
    // enabled actions: Disable (0), Delete (1), Back (2)
    await press(stdin, DOWN)
    await press(stdin, ENTER, 80)
    await waitFor(output, t => t.includes('Disable it before deleting'))
    // Move back up to Disable.
    await press(stdin, '\x1B[A')
    await press(stdin, ENTER, 80)
    await waitFor(output, t => t.includes('disabled'))
    expect(currentActiveModelId()).toBeNull()
    root.unmount()
  })
})
