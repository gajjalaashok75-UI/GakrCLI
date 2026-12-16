import { describe, expect, test } from 'bun:test'
import {
  clampIndex,
  modelActions,
  modelStatus,
  runtimeHint,
  statusLabel,
  canEnable,
} from './menuModel.js'
import { getSttModel } from '../../voice/stt/catalog.js'

const tiny = getSttModel('moonshine-tiny')!
const parakeet = getSttModel('parakeet-tdt-0.6b-v2')!
const nemotron = getSttModel('nemotron-3.5-asr-streaming')!

describe('model status', () => {
  test('not-downloaded before install', () => {
    const status = modelStatus(tiny, false, false)
    expect(status).toBe('not-downloaded')
    expect(statusLabel(status)).toBe('not downloaded')
  })

  test('installed but not active', () => {
    expect(modelStatus(tiny, true, false)).toBe('installed')
  })

  test('active wins over installed', () => {
    expect(modelStatus(tiny, true, true)).toBe('enabled')
    expect(statusLabel(modelStatus(tiny, true, true))).toBe('enabled')
  })

  test('blocked model reports blocked regardless of files on disk', () => {
    expect(modelStatus(nemotron, true, false)).toBe('blocked')
  })

  test('catalogued but unimplemented engine reports engine-pending', () => {
    expect(modelStatus(parakeet, false, false)).toBe('engine-pending')
    expect(statusLabel(modelStatus(parakeet, true, true))).toBe('engine pending')
  })
})

describe('model actions', () => {
  test('download offer for a missing model', () => {
    expect(modelActions('not-downloaded')).toEqual(['Download', 'Back'])
  })

  test('enable/delete once installed', () => {
    expect(modelActions('installed')).toEqual(['Enable', 'Delete', 'Back'])
  })

  test('disable/delete while enabled', () => {
    expect(modelActions('enabled')).toEqual(['Disable', 'Delete', 'Back'])
  })

  test('blocked and pending engines can only go back', () => {
    expect(modelActions('blocked')).toEqual(['Back'])
    expect(modelActions('engine-pending')).toEqual(['Back'])
  })

  test('nothing can be enabled before it is installed', () => {
    expect(canEnable('not-downloaded')).toBe(false)
    expect(canEnable('blocked')).toBe(false)
    expect(canEnable('engine-pending')).toBe(false)
    expect(canEnable('installed')).toBe(true)
    expect(canEnable('enabled')).toBe(true)
  })
})

describe('navigation', () => {
  test('clamps to the list bounds', () => {
    expect(clampIndex(-5, 3)).toBe(0)
    expect(clampIndex(0, 3)).toBe(0)
    expect(clampIndex(2, 3)).toBe(2)
    expect(clampIndex(9, 3)).toBe(2)
  })

  test('an empty list does not produce a negative index', () => {
    expect(clampIndex(0, 0)).toBe(0)
    expect(clampIndex(-1, 0)).toBe(0)
  })
})

describe('runtime hint', () => {
  test('reflects whether the runtime is present', () => {
    expect(runtimeHint(true)).toContain('installed')
    expect(runtimeHint(false)).toContain('first download')
  })
})
