/**
 * Scroll direction is a cross-platform contract: the tool layer turns
 * `scroll_direction: 'down'` into a positive dy, and every backend must
 * translate that into whatever the OS calls "down".
 *
 * It was not: CoreGraphics and Win32 both treat a positive wheel delta as
 * "up", so `scroll down` scrolled up on macOS and on Windows (unbound).
 * Linux was correct because positive picks wheel button 5, which is why the
 * bug never showed up in the Linux test harness.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildScrollScript } from '../../../services/mcp/computerUse/native/input/backends/darwin.js'
import { buildWheelScript as buildNativeWheelScript } from '../../../services/mcp/computerUse/native/input/backends/win32.js'
import { unboundWheelScript } from '../platforms/win32.js'

function wheelDelta(script: string): number {
  const match = /mouseData=(-?\d+)/.exec(script)
  if (!match) throw new Error(`no mouseData in script: ${script}`)
  return Number(match[1])
}

function cgDelta(script: string): number {
  const match =
    /CGEventCreateScrollWheelEvent\(null, 0, \d, (?:\d+, )?(-?\d+)\)/.exec(script)
  if (!match) throw new Error(`no wheel delta in script: ${script}`)
  return Number(match[1])
}

describe('macOS: CoreGraphics wheel delta', () => {
  test('down is negative (CG positive scrolls up)', () => {
    expect(cgDelta(buildScrollScript(3, 'vertical'))).toBe(-3)
    expect(cgDelta(buildScrollScript(1, 'vertical'))).toBe(-1)
  })

  test('up is positive', () => {
    expect(cgDelta(buildScrollScript(-2, 'vertical'))).toBe(2)
  })

  test('horizontal rides the second wheel axis with the same sign rule', () => {
    expect(buildScrollScript(4, 'horizontal')).toContain(
      'CGEventCreateScrollWheelEvent(null, 0, 2, 0, -4)',
    )
    expect(cgDelta(buildScrollScript(-4, 'horizontal'))).toBe(4)
  })
})

describe('Windows: wheel units (1 notch = 120)', () => {
  test('native backend: down is negative', () => {
    const script = buildNativeWheelScript(3, 'vertical')
    expect(script).toContain('MOUSEEVENTF_WHEEL')
    expect(wheelDelta(script)).toBe(-360)
  })

  test('native backend: up is positive', () => {
    expect(wheelDelta(buildNativeWheelScript(-2, 'vertical'))).toBe(240)
  })

  test('native backend: horizontal uses HWHEEL', () => {
    const script = buildNativeWheelScript(1, 'horizontal')
    expect(script).toContain('MOUSEEVENTF_HWHEEL')
    expect(wheelDelta(script)).toBe(-120)
  })

  test('platform backend (unbound): down is negative, up is positive', () => {
    expect(wheelDelta(unboundWheelScript(2, 'vertical'))).toBe(-240)
    expect(wheelDelta(unboundWheelScript(-1, 'vertical'))).toBe(120)
    expect(unboundWheelScript(1, 'horizontal')).toContain('MOUSEEVENTF_HWHEEL')
  })
})

describe('Linux: wheel buttons (already correct, pinned)', () => {
  test('positive amount picks button 5 (down), negative picks button 4 (up)', () => {
    // The Linux backend shells out to xdotool, so pin the mapping in source.
    const source = readFileSync(join(__dirname, '../platforms/linux.ts'), 'utf8')
    expect(source).toContain("const btn = amount >= 0 ? '5' : '4'")
    expect(source).toContain("const btn = amount >= 0 ? '7' : '6'")
  })
})
