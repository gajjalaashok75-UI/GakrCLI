/**
 * Linux capture + drag plumbing.
 *
 * Both were silent no-ops before: a failed `scrot` returned a 0-byte image
 * that the tool layer reported as success, and `mouseDown`/`mouseUp` had no
 * non-Windows branch, so every drag moved the pointer with no button held.
 * Neither needs a display server — a broken PATH reproduces the capture
 * failure exactly as it happens on a machine without scrot.
 */
import { expect, test } from 'bun:test'

import { loadPlatform } from '../platforms/index.js'
import { createCrossPlatformExecutor } from '../executorCrossPlatform.js'

function withPath<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const saved = process.env.PATH
  process.env.PATH = path
  return fn().finally(() => {
    process.env.PATH = saved
  })
}

test('linux input exposes mouse button state so drag can hold the button', () => {
  if (process.platform !== 'linux') return
  const { input } = loadPlatform()
  expect(typeof input.mouseDown).toBe('function')
  expect(typeof input.mouseUp).toBe('function')
})

test('captureScreen throws instead of returning an empty image when scrot is missing', async () => {
  if (process.platform !== 'linux') return
  const { screenshot } = loadPlatform()
  await withPath('/nonexistent', async () => {
    await expect(screenshot.captureScreen()).rejects.toThrow(/scrot/)
  })
})

test('resolvePrepareCapture reports a failed capture as captureError, not as an image', async () => {
  if (process.platform !== 'linux') return
  const executor = createCrossPlatformExecutor({
    getMouseAnimationEnabled: () => false,
    getHideBeforeActionEnabled: () => false,
  })
  const result = await withPath('/nonexistent', () =>
    executor.resolvePrepareCapture({
      allowedBundleIds: [],
      autoResolve: false,
      doHide: false,
    }),
  )
  expect(result.captureError).toMatch(/scrot/)
  expect(result.base64).toBe('')
})
