/**
 * ImageMagick-backed JPEG helpers for the computer-use tool layer.
 *
 * Two jobs:
 *   - `cropJpegPatch` feeds the PixelCompare staleness guard, which needs the
 *     raw RGB bytes of a small patch and compares them synchronously.
 *   - `frameDifference` feeds post-action verification: did the screen change
 *     after the click we just reported as successful?
 *
 * Both decode through `convert` because the CLI has no image library, and both
 * return null when ImageMagick is unavailable so the caller can skip rather
 * than fail. Decoding is done on downscaled grayscale data — enough to answer
 * "did anything change", cheap enough to run after every action.
 */

import { bunSpawnSync, commandExistsOnPath } from './bunCompat.js'

const RESIZE = '200x125!'

/** Per-cell gray delta (0–255) that counts as a changed cell. */
const CELL_DELTA = 12

function decodeJpeg(
  jpegBase64: string,
  args: string[],
  output: 'gray:-' | 'rgb:-',
): Buffer | null {
  const input = Buffer.from(jpegBase64, 'base64')
  if (input.length === 0) return null
  const result = bunSpawnSync({
    cmd: ['convert', 'jpeg:-', ...args, '-depth', '8', output],
    stdin: input,
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 10_000,
  })
  if (result.exitCode !== 0 || result.stdout.length === 0) return null
  return Buffer.from(result.stdout)
}

/**
 * Raw RGB bytes of `rect` from a JPEG. Synchronous by contract — the caller
 * compares patches with `Buffer.equals`.
 */
export function cropJpegPatch(
  jpegBase64: string,
  rect: { x: number; y: number; width: number; height: number },
): Buffer | null {
  if (!commandExistsOnPath('convert')) return null
  const x = Math.max(0, Math.floor(rect.x))
  const y = Math.max(0, Math.floor(rect.y))
  const width = Math.max(1, Math.floor(rect.width))
  const height = Math.max(1, Math.floor(rect.height))
  return decodeJpeg(
    jpegBase64,
    ['-crop', `${width}x${height}+${x}+${y}`, '+repage'],
    'rgb:-',
  )
}

/**
 * The 200×125 grayscale reduction used for change detection. Decoding costs
 * ~20 ms per frame, so callers that compare the same frame more than once
 * (the post-action baseline is reused as the next action's baseline) should
 * hold on to this instead of the JPEG.
 */
export function grayThumb(jpegBase64: string): Buffer | null {
  if (!commandExistsOnPath('convert')) return null
  return decodeJpeg(
    jpegBase64,
    ['-resize', RESIZE, '-colorspace', 'gray'],
    'gray:-',
  )
}

/** Fraction of thumb cells whose gray value moved by at least CELL_DELTA. */
export function changedFraction(a: Buffer, b: Buffer): number | null {
  if (a.length === 0 || a.length !== b.length) return null
  let changed = 0
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i]! - b[i]!) >= CELL_DELTA) changed++
  }
  return changed / a.length
}

/**
 * Fraction of screen cells that changed between two JPEGs, 0–1, measured on a
 * 200×125 grayscale reduction.
 *
 * A ratio rather than a mean: a mean is dominated by screen area, so twelve
 * characters appearing in one terminal averaged out to "nothing changed".
 * Counting changed cells keeps a small but real edit visible.
 *
 * Null when the frames cannot be decoded (no ImageMagick, or a capture that is
 * not a JPEG).
 */
export function frameChangeRatio(
  aBase64: string,
  bBase64: string,
): number | null {
  const a = grayThumb(aBase64)
  const b = grayThumb(bBase64)
  if (!a || !b) return null
  return changedFraction(a, b)
}
