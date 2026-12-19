/**
 * Rectangle arithmetic for screenshot redaction.
 *
 * Redaction needs "the part of this window that no granted window covers",
 * which is a rectangle minus a set of rectangles. Kept separate from the
 * platform backends so it can be tested without a display server.
 */

export type Rect = { x: number; y: number; width: number; height: number }

export function rectArea(r: Rect): number {
  return r.width > 0 && r.height > 0 ? r.width * r.height : 0
}

/** Overlap of two rects, or null when they do not intersect. */
export function intersectRect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  if (x >= right || y >= bottom) return null
  return { x, y, width: right - x, height: bottom - y }
}

/**
 * `rect` with `cut` removed, as up to four disjoint pieces.
 * Returns `[rect]` unchanged when they do not overlap.
 */
export function subtractRect(rect: Rect, cut: Rect): Rect[] {
  const overlap = intersectRect(rect, cut)
  if (!overlap) return [rect]

  const out: Rect[] = []
  const rectRight = rect.x + rect.width
  const rectBottom = rect.y + rect.height
  const cutRight = overlap.x + overlap.width
  const cutBottom = overlap.y + overlap.height

  if (overlap.y > rect.y) {
    out.push({ ...rect, height: overlap.y - rect.y })
  }
  if (cutBottom < rectBottom) {
    out.push({
      x: rect.x,
      y: cutBottom,
      width: rect.width,
      height: rectBottom - cutBottom,
    })
  }
  if (overlap.x > rect.x) {
    out.push({
      x: rect.x,
      y: overlap.y,
      width: overlap.x - rect.x,
      height: overlap.height,
    })
  }
  if (cutRight < rectRight) {
    out.push({
      x: cutRight,
      y: overlap.y,
      width: rectRight - cutRight,
      height: overlap.height,
    })
  }
  return out
}

/** Clip to the screen so a window dragged partly offscreen draws in bounds. */
export function clampRect(rect: Rect, bounds: Rect): Rect | null {
  const clipped = intersectRect(rect, {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
  })
  return clipped && rectArea(clipped) > 0 ? clipped : null
}

/**
 * The parts of `rect` that none of `covers` hides — the area that must be
 * blacked out for a window the user did not grant.
 */
export function redactionPieces(rect: Rect, covers: readonly Rect[]): Rect[] {
  let pieces: Rect[] = [rect]
  for (const cover of covers) {
    pieces = pieces.flatMap(piece => subtractRect(piece, cover))
    if (pieces.length === 0) return []
  }
  return pieces
}
