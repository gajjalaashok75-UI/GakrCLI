/**
 * ImageMagick-backed frame comparison. Skips cleanly on hosts without
 * `convert` (the helpers return null there, which callers treat as "cannot
 * verify" rather than "unchanged").
 */
import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'

import {
  changedFraction,
  cropJpegPatch,
  frameChangeRatio,
  grayThumb,
} from '../frameDiff.js'

function hasConvert(): boolean {
  try {
    execFileSync('convert', ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

const haveConvert = hasConvert()

function solid(color: string, size = '40x40'): string {
  return execFileSync('convert', ['-size', size, 'xc:' + color, 'jpg:-'])
    .toString('base64')
}

describe('frameChangeRatio', () => {
  test('identical frames score 0', () => {
    if (!haveConvert) return
    const red = solid('red')
    expect(frameChangeRatio(red, red)).toBe(0)
  })

  test('a different frame scores above the change threshold', () => {
    if (!haveConvert) return
    const ratio = frameChangeRatio(solid('red'), solid('blue'))
    expect(ratio).not.toBeNull()
    expect(ratio!).toBeGreaterThan(0.0002)
  })

  test('returns null for undecodable input instead of a false "unchanged"', () => {
    expect(frameChangeRatio('not-a-jpeg', 'not-a-jpeg')).toBeNull()
  })
})

describe('cropJpegPatch', () => {
  test('returns raw RGB bytes for the requested rect', () => {
    if (!haveConvert) return
    const patch = cropJpegPatch(solid('white', '100x100'), {
      x: 10,
      y: 10,
      width: 9,
      height: 9,
    })
    expect(patch).not.toBeNull()
    expect(patch!.length).toBe(9 * 9 * 3)
    // White: every channel near 255.
    expect(patch![0]).toBeGreaterThan(250)
  })

  test('returns null for undecodable input', () => {
    expect(cropJpegPatch('not-a-jpeg', { x: 0, y: 0, width: 9, height: 9 })).toBeNull()
  })
})

describe('grayThumb / changedFraction', () => {
  test('thumb is a 200x125 grayscale reduction', () => {
    if (!haveConvert) return
    const thumb = grayThumb(solid('white', '640x400'))
    expect(thumb).not.toBeNull()
    expect(thumb!.length).toBe(200 * 125)
  })

  test('identical thumbs score 0, different thumbs score above 0', () => {
    if (!haveConvert) return
    const red = grayThumb(solid('red'))!
    const blue = grayThumb(solid('blue'))!
    expect(changedFraction(red, red)).toBe(0)
    expect(changedFraction(red, blue)!).toBeGreaterThan(0.5)
  })

  test('mismatched or empty thumbs return null rather than a false "unchanged"', () => {
    expect(changedFraction(Buffer.alloc(0), Buffer.alloc(0))).toBeNull()
    expect(changedFraction(Buffer.alloc(10), Buffer.alloc(20))).toBeNull()
  })
})
