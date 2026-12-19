/**
 * Post-action verification: a tool call that reports success while the screen
 * did not change must say so.
 *
 * The bug this guards: `xdotool type` exits 0 even when the keystrokes go
 * nowhere (no window manager → focus is PointerRoot), so the model was told
 * "Typed 12 graphemes" while the app received nothing.
 */
import { describe, expect, test } from 'bun:test'

import { ALL_SUB_GATES_ON } from '../../../services/mcp/computerUse/subGates.js'
import { verifyActionOutcome } from '../../../services/mcp/computerUse/toolCalls.js'
import type { CuCallToolResult } from '../../../services/mcp/computerUse/toolCalls.js'
import type {
  ComputerUseHostAdapter,
  ComputerUseOverrides,
  CuSubGates,
} from '../../../services/mcp/computerUse/types.js'

const SHOT = {
  base64: 'before',
  width: 100,
  height: 100,
  displayWidth: 100,
  displayHeight: 100,
  displayId: 1,
  originX: 0,
  originY: 0,
}

function makeAdapter(ratio: number | null): ComputerUseHostAdapter {
  const adapter = {
    serverName: 'test',
    logger: { debug() {}, info() {}, warn() {}, error() {}, silly() {} },
    executor: {
      screenshot: async () => ({ ...SHOT, base64: 'after' }),
    },
    ensureOsPermissions: async () => ({ granted: true as const }),
    isDisabled: () => false,
    getAutoUnhideEnabled: () => true,
    getSubGates: () => ALL_SUB_GATES_ON,
    cropRawPatch: () => null,
    diffFrames: () => ratio,
  }
  return adapter as unknown as ComputerUseHostAdapter
}

function makeOverrides(
  extra: Partial<ComputerUseOverrides> = {},
): ComputerUseOverrides {
  return {
    allowedApps: [
      { bundleId: 'debian-xterm', displayName: 'XTerm', grantedAt: 0 },
    ],
    grantFlags: {} as ComputerUseOverrides['grantFlags'],
    coordinateMode: 'pixels',
    userDeniedBundleIds: [],
    lastScreenshot: SHOT,
    ...extra,
  }
}

const ok = (text: string): CuCallToolResult => ({
  content: [{ type: 'text', text }],
})

const gates = (extra: Partial<CuSubGates> = {}): CuSubGates => ({
  ...ALL_SUB_GATES_ON,
  ...extra,
})

describe('verifyActionOutcome', () => {
  test('flags a mutating action that changed nothing', async () => {
    const result = await verifyActionOutcome(
      makeAdapter(0),
      'type',
      ok('Typed 12 grapheme(s).'),
      makeOverrides(),
      gates(),
    )
    expect(result.isError).toBeFalsy()
    const text = result.content[0]
    expect(text?.type).toBe('text')
    expect((text as { text: string }).text).toContain('No visible change after type')
    // The original message is kept after the warning.
    expect((result.content[1] as { text: string }).text).toBe(
      'Typed 12 grapheme(s).',
    )
    // The frame still rides back so the next click's check is free.
    expect(result.frame?.base64).toBe('after')
  })

  test('stays quiet when the screen did change', async () => {
    const result = await verifyActionOutcome(
      makeAdapter(0.2),
      'type',
      ok('Typed 3 grapheme(s).'),
      makeOverrides(),
      gates(),
    )
    expect(result.content).toHaveLength(1)
    expect((result.content[0] as { text: string }).text).toBe(
      'Typed 3 grapheme(s).',
    )
  })

  test('does not verify read-only or half-drag actions', async () => {
    for (const name of ['screenshot', 'wait', 'left_mouse_down', 'zoom']) {
      const result = await verifyActionOutcome(
        makeAdapter(0),
        name,
        ok('done'),
        makeOverrides(),
        gates(),
      )
      expect(result.content).toHaveLength(1)
      expect(result.frame).toBeUndefined()
    }
  })

  test('never touches an error result', async () => {
    const failed: CuCallToolResult = {
      content: [{ type: 'text', text: 'boom' }],
      isError: true,
    }
    const result = await verifyActionOutcome(
      makeAdapter(0),
      'left_click',
      failed,
      makeOverrides(),
      gates(),
    )
    expect(result).toBe(failed)
  })

  test('respects the gate and a host without diff support', async () => {
    const off = await verifyActionOutcome(
      makeAdapter(0),
      'left_click',
      ok('Clicked.'),
      makeOverrides(),
      gates({ actionVerification: false }),
    )
    expect(off.content).toHaveLength(1)

    const noDiff = makeAdapter(0)
    delete (noDiff as { diffFrames?: unknown }).diffFrames
    const unsupported = await verifyActionOutcome(
      noDiff,
      'left_click',
      ok('Clicked.'),
      makeOverrides(),
      gates(),
    )
    expect(unsupported.content).toHaveLength(1)
  })

  test('skips when there is no baseline frame', async () => {
    const result = await verifyActionOutcome(
      makeAdapter(0),
      'left_click',
      ok('Clicked.'),
      makeOverrides({ lastScreenshot: undefined, lastFrame: undefined }),
      gates(),
    )
    expect(result.content).toHaveLength(1)
  })

  test('prefers the cached frame over the model screenshot as baseline', async () => {
    let compared: string[] = []
    const adapter = makeAdapter(0)
    adapter.diffFrames = (before, after) => {
      compared = [before, after]
      return 0.5
    }
    await verifyActionOutcome(
      adapter,
      'left_click',
      ok('Clicked.'),
      makeOverrides({ lastFrame: { ...SHOT, base64: 'cached-frame' } }),
      gates(),
    )
    expect(compared).toEqual(['cached-frame', 'after'])
  })
})
