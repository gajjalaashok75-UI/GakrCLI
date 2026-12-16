import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const sandbox = mkdtempSync(join(tmpdir(), 'gakr-voice-store-'))
process.env.GAKR_CONFIG_DIR = sandbox

const {
  isModelInstalled,
  manifestDir,
  readManifest,
  removeModel,
  withModelLock,
  writeManifest,
} = await import('./store.js')

beforeAll(() => {
  process.env.GAKR_CONFIG_DIR = sandbox
})

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

const tiny = { id: 'moonshine-tiny', repo: 'onnx-community/moonshine-tiny-ONNX', revision: 'main' }
const base = { id: 'moonshine-base', repo: 'onnx-community/moonshine-base-ONNX', revision: 'main' }

describe('model store', () => {
  test('a model without a manifest is not installed', async () => {
    expect(await isModelInstalled(tiny)).toBe(false)
    expect(await readManifest(tiny)).toBeNull()
  })

  test('manifest round-trips and marks the model installed', async () => {
    const dir = manifestDir(tiny)
    await writeManifest(dir, {
      modelId: 'moonshine-tiny',
      revision: 'main',
      engineId: 'moonshine-onnx',
      installedAt: new Date().toISOString(),
      sizeBytes: 1234,
      files: [{ path: 'encoder.onnx', bytes: 1234 }],
    })
    expect(await isModelInstalled(tiny)).toBe(true)
    const manifest = await readManifest(tiny)
    expect(manifest?.sizeBytes).toBe(1234)
    expect(manifest?.engineId).toBe('moonshine-onnx')
  })

  test('a manifest for a different model id is rejected', async () => {
    const dir = manifestDir(base)
    await writeManifest(dir, {
      modelId: 'moonshine-tiny',
      revision: 'main',
      engineId: 'moonshine-onnx',
      installedAt: new Date().toISOString(),
      sizeBytes: 1,
      files: [],
    })
    expect(await readManifest(base)).toBeNull()
  })

  test('removing a model deletes its directory', async () => {
    await removeModel(tiny)
    expect(await isModelInstalled(tiny)).toBe(false)
  })

  test('the model lock runs work and is released afterwards', async () => {
    const value = await withModelLock('moonshine-base', async () => 42)
    expect(value).toBe(42)
    const second = await withModelLock('moonshine-base', async () => 43)
    expect(second).toBe(43)
  })

  test('the lock propagates errors and still releases', async () => {
    await expect(
      withModelLock('moonshine-base', async () => {
        throw new Error('inside lock')
      }),
    ).rejects.toThrow('inside lock')
    expect(await withModelLock('moonshine-base', async () => 'ok')).toBe('ok')
  })
})
