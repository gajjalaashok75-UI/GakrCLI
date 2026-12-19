import { bunSpawnSync } from './bunCompat.js'

import type {
  ComputerUseHostAdapter,
  Logger,
  LoggerDetail,
} from 'src/services/mcp/computerUse/types.js'
import { format } from 'util'
import { logForDebugging } from '../debug.js'
import { COMPUTER_USE_MCP_SERVER_NAME } from './common.js'
import { createCliExecutor } from './executor.js'
import { createCrossPlatformExecutor } from './executorCrossPlatform.js'
import {
  changedFraction,
  cropJpegPatch,
  grayThumb,
} from './frameDiff.js'
import { getChicagoEnabled, getChicagoSubGates } from './gates.js'
import { requireComputerUseSwift } from './swiftLoader.js'

class DebugLogger implements Logger {
  silly(message: string, detail?: LoggerDetail): void {
    logForDebugging(format(message, detail ?? ''), { level: 'debug' })
  }
  debug(message: string, detail?: LoggerDetail): void {
    logForDebugging(format(message, detail ?? ''), { level: 'debug' })
  }
  info(message: string, detail?: LoggerDetail): void {
    logForDebugging(format(message, detail ?? ''), { level: 'info' })
  }
  warn(message: string, detail?: LoggerDetail): void {
    logForDebugging(format(message, detail ?? ''), { level: 'warn' })
  }
  error(message: string, detail?: LoggerDetail): void {
    logForDebugging(format(message, detail ?? ''), { level: 'error' })
  }
}

// ---------------------------------------------------------------------------
// JXA-based TCC permission probes (fallback when native .node module absent)
// ---------------------------------------------------------------------------

/** Probe accessibility by asking System Events for a process list. */
function checkAccessibilityJXA(): boolean {
  try {
    const result = bunSpawnSync({
      cmd: [
        'osascript',
        '-e',
        'tell application "System Events" to get name of every process whose background only is false',
      ],
      stdout: 'pipe',
      stderr: 'pipe',
    })
    return result.exitCode === 0
  } catch {
    return false
  }
}

/** Probe screen recording by attempting a 1x1 screencapture. */
function checkScreenRecordingJXA(): boolean {
  try {
    const result = bunSpawnSync({
      cmd: ['screencapture', '-x', '-R', '0,0,1,1', '/dev/null'],
      stdout: 'pipe',
      stderr: 'pipe',
    })
    return result.exitCode === 0
  } catch {
    return false
  }
}

let cached: ComputerUseHostAdapter | undefined

/**
 * Frame comparison with a two-entry thumb cache.
 *
 * Post-action verification diffs the frame it just captured against the one
 * from the previous action — and that previous frame is the one it captured
 * last time. Without the cache both JPEGs are decoded on every action
 * (~20 ms each); with it, only the new frame is decoded.
 */
const thumbCache = new Map<string, Buffer>()
const THUMB_CACHE_MAX = 2

function thumbFor(base64: string): Buffer | null {
  const hit = thumbCache.get(base64)
  if (hit) {
    thumbCache.delete(base64)
    thumbCache.set(base64, hit)
    return hit
  }
  const thumb = grayThumb(base64)
  if (!thumb) return null
  thumbCache.set(base64, thumb)
  while (thumbCache.size > THUMB_CACHE_MAX) {
    const oldest = thumbCache.keys().next().value
    if (oldest === undefined) break
    thumbCache.delete(oldest)
  }
  return thumb
}

function compareFramesCached(before: string, after: string): number | null {
  const a = thumbFor(before)
  const b = thumbFor(after)
  if (!a || !b) return null
  return changedFraction(a, b)
}

/**
 * Process-lifetime singleton. Built once on first CU tool call; the native
 * backends (`src/services/mcp/computerUse/native/input/index.js` and
 * `src/services/mcp/computerUse/native/swift/index.js`) are loaded here via
 * the executor factory, which throws on load failure — there is no degraded
 * mode.
 */
export function getComputerUseHostAdapter(): ComputerUseHostAdapter {
  if (cached) return cached
  cached = {
    serverName: COMPUTER_USE_MCP_SERVER_NAME,
    logger: new DebugLogger(),
    executor:
      process.platform === 'darwin'
        ? createCliExecutor({
            getMouseAnimationEnabled: () => getChicagoSubGates().mouseAnimation,
            getHideBeforeActionEnabled: () => getChicagoSubGates().hideBeforeAction,
          })
        : createCrossPlatformExecutor({
            getMouseAnimationEnabled: () => getChicagoSubGates().mouseAnimation,
            getHideBeforeActionEnabled: () => getChicagoSubGates().hideBeforeAction,
          }),
    ensureOsPermissions: async () => {
      if (process.platform !== 'darwin') return { granted: true }
      const cu = requireComputerUseSwift()
      const tcc = (cu as any).tcc
      // Native Swift .node module provides tcc.checkAccessibility/checkScreenRecording.
      // When absent (decompiled/reverse-engineered build), fall back to JXA probes.
      if (tcc) {
        const accessibility = tcc.checkAccessibility()
        const screenRecording = tcc.checkScreenRecording()
        return accessibility && screenRecording
          ? { granted: true }
          : { granted: false, accessibility, screenRecording }
      }
      // JXA fallback: try to query System Events (accessibility) and screencapture (screen recording).
      const accessibility = checkAccessibilityJXA()
      const screenRecording = checkScreenRecordingJXA()
      return accessibility && screenRecording
        ? { granted: true }
        : { granted: false, accessibility, screenRecording }
    },
    isDisabled: () => !getChicagoEnabled(),
    getSubGates: getChicagoSubGates,
    // cleanup.ts always unhides at turn end — no user preference to disable it.
    getAutoUnhideEnabled: () => true,

    // Pixel-validation JPEG decode+crop. Must be synchronous — the package
    // compares patches with `Buffer.equals` on the return value. ImageMagick
    // is already a Linux capture dependency; elsewhere it returns null and
    // validation is skipped, which the caller treats as "proceed".
    cropRawPatch: (jpegBase64, rect) => cropJpegPatch(jpegBase64, rect),
    diffFrames: (before, after) =>
      compareFramesCached(before, after),
  }
  return cached
}
