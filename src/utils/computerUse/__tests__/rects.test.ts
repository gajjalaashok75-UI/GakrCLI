/**
 * Geometry behind screenshot redaction: the part of an ungranted window that a
 * granted window in front of it does not cover.
 *
 * These are the pieces that decide whether the password manager behind the
 * editor gets blacked out, so they are worth pinning down without a display
 * server.
 */
import { describe, expect, test } from 'bun:test'

import {
  clampRect,
  rectArea,
  redactionPieces,
  subtractRect,
  type Rect,
} from '../rects.js'

const unionArea = (rects: readonly Rect[]): number =>
  rects.reduce((sum, r) => sum + rectArea(r), 0)

const rect = (x: number, y: number, width: number, height: number): Rect => ({
  x,
  y,
  width,
  height,
})

describe('subtractRect', () => {
  test('returns the rect untouched when there is no overlap', () => {
    const r = rect(0, 0, 10, 10)
    expect(subtractRect(r, rect(20, 20, 5, 5))).toEqual([r])
  })

  test('returns nothing when the cut covers the rect', () => {
    expect(subtractRect(rect(2, 2, 4, 4), rect(0, 0, 100, 100))).toEqual([])
  })

  test('splits a middle cut into four disjoint pieces', () => {
    const pieces = subtractRect(rect(0, 0, 10, 10), rect(3, 3, 4, 4))
    expect(pieces).toHaveLength(4)
    // Every piece is inside the original and outside the cut.
    for (const piece of pieces) {
      expect(piece.x).toBeGreaterThanOrEqual(0)
      expect(piece.y).toBeGreaterThanOrEqual(0)
      expect(piece.x + piece.width).toBeLessThanOrEqual(10)
      expect(piece.y + piece.height).toBeLessThanOrEqual(10)
    }
    // Areas add up: 100 - 16.
    expect(pieces.reduce((sum, p) => sum + rectArea(p), 0)).toBe(84)
  })

  test('leaves a strip when the cut is flush with an edge', () => {
    const pieces = subtractRect(rect(0, 0, 10, 10), rect(0, 0, 10, 4))
    expect(pieces).toEqual([rect(0, 4, 10, 6)])
  })
})

describe('redactionPieces', () => {
  test('a window fully in front hides the one behind it', () => {
    expect(
      redactionPieces(rect(10, 10, 20, 20), [rect(0, 0, 100, 100)]),
    ).toEqual([])
  })

  test('only the uncovered part is redacted', () => {
    const pieces = redactionPieces(rect(0, 0, 10, 10), [rect(0, 0, 10, 5)])
    expect(unionArea(pieces)).toBe(50)
  })

  test('overlapping covers are unioned, not double counted', () => {
    const pieces = redactionPieces(rect(0, 0, 10, 10), [
      rect(0, 0, 6, 10),
      rect(4, 0, 6, 10),
    ])
    expect(pieces).toEqual([])
  })

  test('no covers means the whole window is redacted', () => {
    const pieces = redactionPieces(rect(5, 5, 4, 4), [])
    expect(pieces).toEqual([rect(5, 5, 4, 4)])
  })
})

describe('clampRect', () => {
  test('clips a window that hangs off the screen', () => {
    expect(clampRect(rect(-5, -5, 12, 12), rect(0, 0, 10, 10))).toEqual(
      rect(0, 0, 7, 7),
    )
  })

  test('returns null when nothing is on screen', () => {
    expect(clampRect(rect(50, 50, 10, 10), rect(0, 0, 10, 10))).toBeNull()
  })
})
