/**
 * An unknown key name must be an error, not a silent success.
 *
 * Measured before this: `key: notakey` returned "Key pressed." on Linux
 * (xdotool prints `No such key name` on stderr and still exits 0), did
 * nothing on Windows, and on macOS fell through to
 * `keystroke "notakey"` — which *types* the seven characters. Every
 * reference implementation rejects it: freefall raises
 * `ValueError("unavailable key")`, localdive raises on an unknown direction
 * before touching the OS.
 */
import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { resolveKeycode, buildKeyEventScript } from '../../../services/mcp/computerUse/native/input/backends/darwin.js'
import { key as win32Key } from '../../../services/mcp/computerUse/native/input/backends/win32.js'

const hasXdotool = (): boolean => {
  if (process.platform !== 'linux' || !process.env.DISPLAY) return false
  try {
    execFileSync('xdotool', ['version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

describe('linux: xdotool rejects the key', () => {
  test('key() throws instead of reporting a press that never happened', async () => {
    if (!hasXdotool()) return
    const { loadPlatform } = await import('../platforms/index.js')
    const { input } = loadPlatform()
    await expect(input.key('notakey', 'press')).rejects.toThrow(
      /No such key name/,
    )
  })

  test('a real key still goes through', async () => {
    if (!hasXdotool()) return
    const { loadPlatform } = await import('../platforms/index.js')
    const { input } = loadPlatform()
    await input.key('shift', 'press')
    await input.key('shift', 'release')
  })

  test('keys() rejects an unknown member of a chord', async () => {
    if (!hasXdotool()) return
    const { loadPlatform } = await import('../platforms/index.js')
    const { input } = loadPlatform()
    await expect(input.keys(['ctrl', 'notakey'])).rejects.toThrow(
      /No such key name/,
    )
  })
})

describe('macOS: unknown names are rejected, never typed', () => {
  test('key() throws for a multi-character non-name', async () => {
    const { key } = await import(
      '../../../services/mcp/computerUse/native/input/backends/darwin.js'
    )
    await expect(key('notakey', 'press')).rejects.toThrow(/unknown key name/)
  })

  test('keys() throws for an unknown chord member', async () => {
    const { keys } = await import(
      '../../../services/mcp/computerUse/native/input/backends/darwin.js'
    )
    await expect(keys(['ctrl', 'notakey'])).rejects.toThrow(/unknown key name/)
  })

  test('resolveKeycode maps named keys, modifiers and characters', () => {
    expect(resolveKeycode('return')).toBe(36)
    expect(resolveKeycode('Enter')).toBe(36)
    expect(resolveKeycode('ctrl')).toBe(59)
    expect(resolveKeycode('shift')).toBe(56)
    expect(resolveKeycode('a')).toBe(0)
    expect(resolveKeycode('A')).toBe(0)
    expect(resolveKeycode('7')).toBe(26)
    expect(resolveKeycode('notakey')).toBeNull()
  })

  test('buildKeyEventScript posts a real down/up', () => {
    expect(buildKeyEventScript(56, true)).toContain(
      'CGEventCreateKeyboardEvent(null, 56, true)',
    )
    expect(buildKeyEventScript(56, false)).toContain(
      'CGEventCreateKeyboardEvent(null, 56, false)',
    )
    expect(buildKeyEventScript(56, true)).toContain('kCGHIDEventTap')
  })
})

describe('Windows: unknown names are rejected', () => {
  test('key() throws before spawning PowerShell', async () => {
    await expect(win32Key('notakey', 'press')).rejects.toThrow(
      /unknown key name/,
    )
  })
})
