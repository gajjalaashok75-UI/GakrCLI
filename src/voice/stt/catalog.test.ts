import { describe, expect, test } from 'bun:test'
import {
  STT_MODELS,
  getSttModel,
  installBlockReason,
  isInstallable,
  isSttModelId,
} from './catalog.js'

describe('STT catalog', () => {
  test('contains exactly the five built-in models', () => {
    expect(STT_MODELS.map(m => m.id)).toEqual([
      'moonshine-tiny',
      'moonshine-base',
      'parakeet-tdt-0.6b-v2',
      'parakeet-tdt-0.6b-v3',
      'nemotron-3.5-asr-streaming',
    ])
  })

  test('sizes match the measured download subsets', () => {
    // Measured against the Hugging Face API: quantized encoder + merged
    // decoder + tokenizer + configs. The full Moonshine repos are ~2 GB.
    expect(STT_MODELS.map(m => m.downloadMb)).toEqual([32, 67, 661, 670, 793])
  })

  test('exactly one recommended model, and it is Moonshine Tiny', () => {
    const recommended = STT_MODELS.filter(m => m.recommended)
    expect(recommended).toHaveLength(1)
    expect(recommended[0]?.id).toBe('moonshine-tiny')
  })

  test('every model carries licence and language metadata', () => {
    for (const model of STT_MODELS) {
      expect(model.license.length).toBeGreaterThan(0)
      expect(model.languages.length).toBeGreaterThan(0)
      expect(model.engineId.length).toBeGreaterThan(0)
      expect(model.repo).toContain('/')
    }
  })

  test('Nemotron is visible but not installable', () => {
    const nemotron = getSttModel('nemotron-3.5-asr-streaming')
    expect(nemotron).toBeDefined()
    expect(nemotron?.status).toBe('blocked')
    expect(nemotron?.license).toBe('OpenMDW-1.1')
    expect(isInstallable(nemotron!)).toBe(false)
    expect(installBlockReason(nemotron!)).toContain('.onnx.data')
  })

  test('models whose engine is pending are not installable', () => {
    for (const id of ['parakeet-tdt-0.6b-v2', 'parakeet-tdt-0.6b-v3']) {
      const model = getSttModel(id)!
      expect(isInstallable(model)).toBe(false)
      expect(installBlockReason(model)).toContain('not implemented')
    }
  })

  test('Moonshine models are installable', () => {
    for (const id of ['moonshine-tiny', 'moonshine-base']) {
      expect(isInstallable(getSttModel(id)!)).toBe(true)
      expect(installBlockReason(getSttModel(id)!)).toBeNull()
    }
  })

  test('licences match the upstream model cards', () => {
    expect(getSttModel('moonshine-tiny')?.license).toBe('MIT')
    expect(getSttModel('moonshine-base')?.license).toBe('MIT')
    expect(getSttModel('parakeet-tdt-0.6b-v2')?.license).toBe('CC BY 4.0')
    expect(getSttModel('parakeet-tdt-0.6b-v3')?.license).toBe('CC BY 4.0')
  })

  test('every repo is an org/name pair with a pinned revision', () => {
    for (const model of STT_MODELS) {
      expect(model.repo.split('/')).toHaveLength(2)
      expect(model.revision).toBe('main')
    }
  })

  test('unknown ids are rejected', () => {
    expect(isSttModelId('whisper-large')).toBe(false)
    expect(isSttModelId('moonshine-tiny')).toBe(true)
    expect(getSttModel('nope')).toBeUndefined()
  })
})
