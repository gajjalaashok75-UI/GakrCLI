/**
 * The TypeScript side and `bridge.py` talk over JSON with method names and
 * parameter keys that nothing type-checks. A typo on either side degrades to
 * "the bridge returned an error", which the callers treat as "unavailable" and
 * silently fall back to the slow path — a wheel scroll that is 5 s instead of
 * 50 ms, and no error to explain it. This pins the two ends together.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const here = __dirname
const bridgeSource = readFileSync(
  join(here, '../win32/bridge.py'),
  'utf8',
)
const platformSource = readFileSync(
  join(here, '../platforms/win32.ts'),
  'utf8',
)

/** Methods declared in bridge.py's dispatch table. */
function declaredMethods(): Set<string> {
  const table = /^METHODS = \{([\s\S]*?)^\}/m.exec(bridgeSource)
  if (!table) throw new Error('METHODS table not found in bridge.py')
  const names = new Set<string>()
  for (const match of table[1].matchAll(/^\s*'([a-z_]+)':/gm)) {
    names.add(match[1])
  }
  return names
}

/** Methods the TypeScript side asks the bridge for. */
function calledMethods(): string[] {
  return [
    ...platformSource.matchAll(/bridgeCallSync<[^>]*>\(\s*'([a-z_]+)'/g),
  ].map(match => match[1])
}

describe('win32 bridge contract', () => {
  test('every method called from TypeScript exists in bridge.py', () => {
    const declared = declaredMethods()
    const called = calledMethods()
    expect(called.length).toBeGreaterThan(0)
    for (const method of called) {
      expect(declared.has(method)).toBe(true)
    }
  })

  test('send_mouse_wheel accepts the arguments the bound-scroll path omits', () => {
    // platforms/win32.ts sends { hwnd, delta, horizontal } — no x/y. The
    // dispatch used p['x'], which raised KeyError and dropped every bound
    // scroll back to the per-notch PowerShell loop.
    const dispatch = /'send_mouse_wheel': lambda p: (.*)/.exec(bridgeSource)
    expect(dispatch).not.toBeNull()
    expect(dispatch![1]).toContain("p.get('x')")
    expect(dispatch![1]).toContain("p.get('y')")
  })

  test('send_mouse_wheel defaults to the client-area centre', () => {
    const signature = /def send_mouse_wheel\(([^)]*)\)/.exec(bridgeSource)
    expect(signature).not.toBeNull()
    expect(signature![1]).toContain('x=None')
    expect(signature![1]).toContain('y=None')
    expect(bridgeSource).toContain('GetClientRect(hwnd, ctypes.byref(cr))')
  })
})
