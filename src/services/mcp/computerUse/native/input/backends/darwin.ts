/**
 * macOS backend for computer-use-input
 *
 * Uses AppleScript (osascript) and JXA (JavaScript for Automation) to control
 * mouse and keyboard via CoreGraphics events and System Events.
 */

import { execFile, execFileSync } from 'child_process'
import { promisify } from 'util'
import type { FrontmostAppInfo, InputBackend } from '../types.js'

const execFileAsync = promisify(execFile)

const KEY_MAP: Record<string, number> = {
  return: 36,
  enter: 36,
  tab: 48,
  space: 49,
  delete: 51,
  backspace: 51,
  escape: 53,
  esc: 53,
  left: 123,
  right: 124,
  down: 125,
  up: 126,
  f1: 122,
  f2: 120,
  f3: 99,
  f4: 118,
  f5: 96,
  f6: 97,
  f7: 98,
  f8: 100,
  f9: 101,
  f10: 109,
  f11: 103,
  f12: 111,
  home: 115,
  end: 119,
  pageup: 116,
  pagedown: 121,
}

/** Names that modify a chord rather than being its final key. */
const CHORD_MODIFIERS = new Set([
  'command',
  'cmd',
  'meta',
  'super',
  'shift',
  'option',
  'alt',
  'control',
  'ctrl',
])

/** Virtual keycodes for the modifier keys, so they can be held down. */
const MODIFIER_KEYCODES: Record<string, number> = {
  command: 55,
  cmd: 55,
  meta: 55,
  super: 55,
  shift: 56,
  caps: 57,
  capslock: 57,
  option: 58,
  alt: 58,
  control: 59,
  ctrl: 59,
}

/**
 * US-layout virtual keycodes for the unshifted printable characters.
 * Needed because `hold_key` and `left_mouse_down`-style flows must post a
 * keyDown that stays down: AppleScript's `keystroke`/`key code` always taps.
 */
const CHAR_KEYCODES: Record<string, number> = {
  a: 0,
  s: 1,
  d: 2,
  f: 3,
  h: 4,
  g: 5,
  z: 6,
  x: 7,
  c: 8,
  v: 9,
  b: 11,
  q: 12,
  w: 13,
  e: 14,
  r: 15,
  y: 16,
  t: 17,
  '1': 18,
  '2': 19,
  '3': 20,
  '4': 21,
  '6': 22,
  '5': 23,
  '=': 24,
  '9': 25,
  '7': 26,
  '-': 27,
  '8': 28,
  '0': 29,
  ']': 30,
  o: 31,
  u: 32,
  '[': 33,
  i: 34,
  p: 35,
  l: 37,
  j: 38,
  "'": 39,
  k: 40,
  ';': 41,
  '\\': 42,
  ',': 43,
  '/': 44,
  n: 45,
  m: 46,
  '.': 47,
  '`': 50,
}

const KNOWN_KEY_NAMES = Object.keys(KEY_MAP).join(', ')

/**
 * Resolve a key name to a virtual keycode, or null when the name is not a
 * named key and not a character in the table (shifted punctuation, accented
 * characters, …) — those fall back to AppleScript text insertion.
 */
export function resolveKeycode(name: string): number | null {
  const lower = name.toLowerCase()
  if (KEY_MAP[lower] !== undefined) return KEY_MAP[lower]
  if (MODIFIER_KEYCODES[lower] !== undefined) return MODIFIER_KEYCODES[lower]
  if (name.length === 1) {
    const code = CHAR_KEYCODES[name.toLowerCase()]
    if (code !== undefined) return code
  }
  return null
}

/** A single keyDown/keyUp posted straight to the HID event tap. */
export function buildKeyEventScript(keycode: number, down: boolean): string {
  return `ObjC.import("CoreGraphics"); var e = $.CGEventCreateKeyboardEvent(null, ${keycode}, ${down}); $.CGEventPost($.kCGHIDEventTap, e);`
}

/** AppleScript string literal escaping — a `"` in a key name is code. */
function asLiteral(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function unknownKey(name: string): Error {
  return new Error(
    `key: unknown key name "${name}" on macOS. Use a single character or one of: ${KNOWN_KEY_NAMES}.`,
  )
}

async function osascript(script: string): Promise<string> {
  const { stdout } = await execFileAsync('osascript', ['-e', script], {
    encoding: 'utf-8',
  })
  return stdout.trim()
}

async function jxa(script: string): Promise<string> {
  const { stdout } = await execFileAsync(
    'osascript',
    ['-l', 'JavaScript', '-e', script],
    {
      encoding: 'utf-8',
    },
  )
  return stdout.trim()
}

function buildMouseJxa(
  eventType: string,
  x: number,
  y: number,
  btn: number,
  clickState?: number,
): string {
  let script = `ObjC.import("CoreGraphics"); var p = $.CGPointMake(${x},${y}); var e = $.CGEventCreateMouseEvent(null, $.${eventType}, p, ${btn});`
  if (clickState !== undefined) {
    script += ` $.CGEventSetIntegerValueField(e, $.kCGMouseEventClickState, ${clickState});`
  }
  script += ` $.CGEventPost($.kCGHIDEventTap, e);`
  return script
}

export const moveMouse: InputBackend['moveMouse'] = async (x, y, _animated) => {
  await jxa(buildMouseJxa('kCGEventMouseMoved', x, y, 0))
}

export const key: InputBackend['key'] = async (keyName, action) => {
  // AppleScript `key code`/`keystroke` always taps, so `hold_key` used to
  // press and release in one shot — the key was never held. Named keys,
  // modifiers and table characters post a real keyDown/keyUp instead.
  const keycode = resolveKeycode(keyName)
  if (keycode !== null) {
    await jxa(buildKeyEventScript(keycode, action === 'press'))
    return
  }
  if (action === 'release') return
  if (keyName.length === 1) {
    await osascript(
      `tell application "System Events" to keystroke "${asLiteral(keyName)}"`,
    )
    return
  }
  throw unknownKey(keyName)
}

export const keys: InputBackend['keys'] = async parts => {
  const modifiers: string[] = []
  let finalKey: string | null = null
  for (const part of parts) {
    if (CHORD_MODIFIERS.has(part.toLowerCase())) modifiers.push(part)
    else finalKey = part
  }
  if (!finalKey) return

  // Validate everything before touching the OS: an unknown member must not
  // leave a modifier held down (or half the chord delivered).
  const keycode = resolveKeycode(finalKey)
  if (keycode === null && finalKey.length !== 1) throw unknownKey(finalKey)
  for (const mod of modifiers) {
    if (resolveKeycode(mod) === null) throw unknownKey(mod)
  }

  // Hold the modifiers for real, tap the key between them, then release in
  // reverse order — the same contract as the Linux and Windows backends.
  const held: string[] = []
  try {
    for (const mod of modifiers) {
      await jxa(buildKeyEventScript(resolveKeycode(mod)!, true))
      held.push(mod)
    }
    if (keycode !== null) {
      await jxa(buildKeyEventScript(keycode, true))
      await jxa(buildKeyEventScript(keycode, false))
    } else {
      // Shifted punctuation and non-ASCII: System Events inserts the text.
      await osascript(
        `tell application "System Events" to keystroke "${asLiteral(finalKey)}"`,
      )
    }
  } finally {
    for (const mod of held.reverse()) {
      await jxa(buildKeyEventScript(resolveKeycode(mod)!, false))
    }
  }
}

export const mouseLocation: InputBackend['mouseLocation'] = async () => {
  const result = await jxa(
    'ObjC.import("CoreGraphics"); var e = $.CGEventCreate(null); var p = $.CGEventGetLocation(e); p.x + "," + p.y',
  )
  const [xStr, yStr] = result.split(',')
  return { x: Math.round(Number(xStr)), y: Math.round(Number(yStr)) }
}

export const mouseButton: InputBackend['mouseButton'] = async (
  button,
  action,
  count,
) => {
  const pos = await mouseLocation()
  const btn = button === 'left' ? 0 : button === 'right' ? 1 : 2
  const downType =
    btn === 0
      ? 'kCGEventLeftMouseDown'
      : btn === 1
        ? 'kCGEventRightMouseDown'
        : 'kCGEventOtherMouseDown'
  const upType =
    btn === 0
      ? 'kCGEventLeftMouseUp'
      : btn === 1
        ? 'kCGEventRightMouseUp'
        : 'kCGEventOtherMouseUp'

  if (action === 'click') {
    for (let i = 0; i < (count ?? 1); i++) {
      await jxa(buildMouseJxa(downType, pos.x, pos.y, btn, i + 1))
      await jxa(buildMouseJxa(upType, pos.x, pos.y, btn, i + 1))
    }
  } else if (action === 'press') {
    await jxa(buildMouseJxa(downType, pos.x, pos.y, btn))
  } else {
    await jxa(buildMouseJxa(upType, pos.x, pos.y, btn))
  }
}

/**
 * The executor contract is "positive = down/right" (same as the Linux backend,
 * where positive picks wheel button 5). CoreGraphics is the other way round: a
 * positive wheel delta scrolls *up*, so "3 notches down" must post -3.
 */
export function buildScrollScript(
  amount: number,
  direction: 'vertical' | 'horizontal',
): string {
  const delta = -amount
  return direction === 'vertical'
    ? `ObjC.import("CoreGraphics"); var e = $.CGEventCreateScrollWheelEvent(null, 0, 1, ${delta}); $.CGEventPost($.kCGHIDEventTap, e);`
    : `ObjC.import("CoreGraphics"); var e = $.CGEventCreateScrollWheelEvent(null, 0, 2, 0, ${delta}); $.CGEventPost($.kCGHIDEventTap, e);`
}

export const mouseScroll: InputBackend['mouseScroll'] = async (
  amount,
  direction,
) => {
  await jxa(buildScrollScript(amount, direction))
}

export const typeText: InputBackend['typeText'] = async text => {
  const escaped = text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  await osascript(`tell application "System Events" to keystroke "${escaped}"`)
}

export const getFrontmostAppInfo: InputBackend['getFrontmostAppInfo'] = () => {
  try {
    const output = execFileSync(
      'osascript',
      [
        '-e',
        `
      tell application "System Events"
        set frontApp to first application process whose frontmost is true
        set appName to name of frontApp
        set bundleId to bundle identifier of frontApp
        return bundleId & "|" & appName
      end tell
    `,
      ],
      { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] },
    ).trim()
    if (!output || !output.includes('|')) return null
    const [bundleId, appName] = output.split('|', 2)
    return { bundleId: bundleId!, appName: appName! }
  } catch {
    return null
  }
}
