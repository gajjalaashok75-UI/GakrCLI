/**
 * Cross-platform executor: held-key release and clipboard paste.
 *
 * `loadPlatform()` is stubbed so the input calls can be observed directly —
 * these tests are about what the executor does with the platform, not about
 * xdotool/SendMessage. The clipboard tests use a fake `xclip` on PATH so they
 * do not need an X server.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createCrossPlatformExecutor } from '../executorCrossPlatform.js'
import type { Platform } from '../platforms/index.js'

type KeyCall = [string, 'press' | 'release']

const keyCalls: KeyCall[] = []
const keysCalls: string[][] = []
const typed: string[] = []
let failPressOn: string | null = null

const stubPlatform = {
  input: {
    async key(name: string, action: 'press' | 'release') {
      if (action === 'press' && name === failPressOn) {
        throw new Error(`cannot press ${name}`)
      }
      keyCalls.push([name, action])
    },
    async keys(names: string[]) {
      keysCalls.push(names)
    },
    async typeText(text: string) {
      typed.push(text)
    },
  },
} as unknown as Platform

function newExecutor() {
  return createCrossPlatformExecutor({
    getMouseAnimationEnabled: () => false,
    getHideBeforeActionEnabled: () => false,
    platform: stubPlatform,
  })
}

afterEach(() => {
  keyCalls.length = 0
  keysCalls.length = 0
  typed.length = 0
  failPressOn = null
})

describe('holdKey', () => {
  test('releases every pressed key in reverse order', async () => {
    await newExecutor().holdKey(['ctrl', 'shift'], 1)
    expect(keyCalls).toEqual([
      ['ctrl', 'press'],
      ['shift', 'press'],
      ['shift', 'release'],
      ['ctrl', 'release'],
    ])
  })

  test('a press that throws still releases the keys already held', async () => {
    failPressOn = 'shift'
    await expect(
      newExecutor().holdKey(['ctrl', 'shift'], 1),
    ).rejects.toThrow(/cannot press shift/)
    // ctrl went down and must come back up: a stuck ctrl turns every later
    // click into a modified click.
    expect(keyCalls).toEqual([
      ['ctrl', 'press'],
      ['ctrl', 'release'],
    ])
  })

  test('a failed release does not skip the remaining releases', async () => {
    failPressOn = null
    const executor = newExecutor()
    const original = stubPlatform.input.key
    stubPlatform.input.key = async (name: string, action: 'press' | 'release') => {
      if (name === 'shift' && action === 'release') {
        throw new Error('release failed')
      }
      keyCalls.push([name, action])
    }
    try {
      await executor.holdKey(['ctrl', 'shift'], 1)
    } finally {
      stubPlatform.input.key = original
    }
    expect(keyCalls.filter(([, a]) => a === 'release').map(([k]) => k)).toEqual([
      'ctrl',
    ])
  })
})

describe('type', () => {
  test('types directly when the clipboard path is not requested', async () => {
    await newExecutor().type('hello', { viaClipboard: false })
    expect(typed).toEqual(['hello'])
    expect(keysCalls).toEqual([])
  })

  test('pastes through the clipboard and restores what was there before', async () => {
    if (process.platform === 'win32') return // fake xclip below is POSIX-only
    const dir = mkdtempSync(join(tmpdir(), 'cu-xclip-'))
    const store = join(dir, 'clipboard.txt')
    const shim = join(dir, 'xclip')
    writeFileSync(
      shim,
      `#!/bin/sh\nif [ "$3" = "-o" ]; then cat "${store}" 2>/dev/null; exit 0; fi\ncat > "${store}"\n`,
    )
    chmodSync(shim, 0o755)
    writeFileSync(store, 'previous clipboard')

    const savedPath = process.env.PATH
    process.env.PATH = `${dir}:${savedPath}`
    try {
      await newExecutor().type('line one\nline two', { viaClipboard: true })
      expect(typed).toEqual([])
      expect(keysCalls).toEqual([['ctrl', 'v']])
      expect(readFileSync(store, 'utf8')).toBe('previous clipboard')
    } finally {
      process.env.PATH = savedPath
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
