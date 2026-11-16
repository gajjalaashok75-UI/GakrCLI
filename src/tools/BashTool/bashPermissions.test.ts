import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { feature } from 'bun:bundle'

import { getEmptyToolPermissionContext } from '../../Tool.js'
import type { ToolPermissionContext } from '../../Tool.js'
import {
  acquireSharedMutationLock,
  releaseSharedMutationLock,
} from '../../test/sharedMutationLock.js'
import { SandboxManager } from '../../utils/sandbox/sandbox-adapter.js'
import {
  bashToolHasPermission,
  checkSandboxAutoAllow,
  stripAllLeadingEnvVars,
} from './bashPermissions.js'

const originalSandboxMethods = {
  isSandboxingEnabled: SandboxManager.isSandboxingEnabled,
  isAutoAllowBashIfSandboxedEnabled:
    SandboxManager.isAutoAllowBashIfSandboxedEnabled,
  areUnsandboxedCommandsAllowed: SandboxManager.areUnsandboxedCommandsAllowed,
  getExcludedCommands: SandboxManager.getExcludedCommands,
}
const originalMacro = (globalThis as Record<string, unknown>).MACRO
const hadOriginalMacro = Object.hasOwn(globalThis, 'MACRO')

beforeEach(async () => {
  await acquireSharedMutationLock('tools/BashTool/bashPermissions.test.ts')
})

afterEach(() => {
  try {
    SandboxManager.isSandboxingEnabled =
      originalSandboxMethods.isSandboxingEnabled
    SandboxManager.isAutoAllowBashIfSandboxedEnabled =
      originalSandboxMethods.isAutoAllowBashIfSandboxedEnabled
    SandboxManager.areUnsandboxedCommandsAllowed =
      originalSandboxMethods.areUnsandboxedCommandsAllowed
    SandboxManager.getExcludedCommands = originalSandboxMethods.getExcludedCommands
    if (hadOriginalMacro) {
      ;(globalThis as Record<string, unknown>).MACRO = originalMacro
    } else {
      delete (globalThis as Record<string, unknown>).MACRO
    }
  } finally {
    releaseSharedMutationLock()
  }
})

function makeToolUseContext(
  toolPermissionContext: ToolPermissionContext = getEmptyToolPermissionContext(),
) {
  return {
    abortController: new AbortController(),
    options: {
      isNonInteractiveSession: false,
    },
    getAppState() {
      return {
        toolPermissionContext,
      }
    },
  } as never
}

test('sandbox auto-allow still enforces Bash path constraints', async () => {
  ;(globalThis as unknown as { MACRO: { VERSION: string } }).MACRO = {
    VERSION: 'test',
  }

  SandboxManager.isSandboxingEnabled = () => true
  SandboxManager.isAutoAllowBashIfSandboxedEnabled = () => true
  SandboxManager.areUnsandboxedCommandsAllowed = () => true
  SandboxManager.getExcludedCommands = () => []

  const result = await bashToolHasPermission(
    { command: 'cat ../../../../../etc/passwd' },
    makeToolUseContext(),
  )

  expect(result.behavior).toBe('ask')
  if (result.behavior !== 'ask') {
    throw new Error(`expected ask, got ${result.behavior}`)
  }
  expect(result.message).toContain('was blocked')
  expect(result.message).toContain('passwd')
})

// CC-643 regression: the subcommand-fanout cap must apply on the sandbox
// auto-allow path too, not only the main `bashToolHasPermission` body.
// Otherwise a crafted compound command can iterate `matchingRulesForInput`
// N times in the auto-allow path before the main cap ever runs.
//
// The cap is gated on the LEGACY splitter path (astSubcommands === null),
// mirroring the same gate in `bashToolHasPermission` — the fanout/ReDoS risk
// is specific to legacy `splitCommand`. The test forces parse-unavailable via
// GAKR_CODE_DISABLE_COMMAND_INJECTION_CHECK so the AST short-circuit cannot
// hide the regression.
test('sandbox auto-allow caps subcommand fanout when AST is unavailable', async () => {
  ;(globalThis as unknown as { MACRO: { VERSION: string } }).MACRO = {
    VERSION: 'test',
  }

  const originalInjectionFlag =
    process.env.GAKR_CODE_DISABLE_COMMAND_INJECTION_CHECK
  process.env.GAKR_CODE_DISABLE_COMMAND_INJECTION_CHECK = '1'
  try {
    SandboxManager.isSandboxingEnabled = () => true
    SandboxManager.isAutoAllowBashIfSandboxedEnabled = () => true
    SandboxManager.areUnsandboxedCommandsAllowed = () => true
    SandboxManager.getExcludedCommands = () => []

    // 60 `echo`s chained with `&&` blow past the 50-subcommand cap.
    const command = Array.from({ length: 60 }, () => 'echo x').join(' && ')

    const result = await bashToolHasPermission(
      { command },
      makeToolUseContext(),
    )

    expect(result.behavior).toBe('ask')
    expect(result.decisionReason).toMatchObject({
      type: 'other',
      reason: expect.stringContaining('too many to safety-check individually'),
    })
  } finally {
    if (originalInjectionFlag === undefined) {
      delete process.env.GAKR_CODE_DISABLE_COMMAND_INJECTION_CHECK
    } else {
      process.env.GAKR_CODE_DISABLE_COMMAND_INJECTION_CHECK =
        originalInjectionFlag
    }
  }
})

// CC-643 follow-up: when tree-sitter has parsed the chain cleanly
// (astSubcommands !== null), the cap must NOT fire — AST-validated long
// chains are intentional, and pre-emptively asking is a user-visible
// regression for legitimate compound commands. Driven directly via
// checkSandboxAutoAllow so the assertion does not depend on tree-sitter WASM
// availability in the test runtime.
test('sandbox auto-allow does not cap when astSubcommands is provided', () => {
  ;(globalThis as unknown as { MACRO: { VERSION: string } }).MACRO = {
    VERSION: 'test',
  }

  const subs = Array.from({ length: 60 }, () => 'echo x')
  const command = subs.join(' && ')

  const result = checkSandboxAutoAllow(
    { command },
    getEmptyToolPermissionContext(),
    subs,
  )

  expect(result.behavior).toBe('allow')
  expect(result.decisionReason).toMatchObject({
    type: 'other',
    reason: expect.stringContaining('Auto-allowed with sandbox'),
  })
})

// Symmetric direct check: AST unavailable (null) → cap fires.
test('checkSandboxAutoAllow caps fanout when astSubcommands is null', () => {
  ;(globalThis as unknown as { MACRO: { VERSION: string } }).MACRO = {
    VERSION: 'test',
  }

  const command = Array.from({ length: 60 }, () => 'echo x').join(' && ')

  const result = checkSandboxAutoAllow(
    { command },
    getEmptyToolPermissionContext(),
    null,
  )

  expect(result.behavior).toBe('ask')
  expect(result.decisionReason).toMatchObject({
    type: 'other',
    reason: expect.stringContaining('too many to safety-check individually'),
  })
})

// SEC-02 regression: array subscript with command substitution must NOT be stripped.
// Bash executes FOO[$(cmd)]=val as a side effect; if the pattern matched the
// subscript, the env-var prefix would be stripped while $(cmd) silently ran.
describe('stripAllLeadingEnvVars — SEC-02 subscript expansion guard', () => {
  test('does not strip env var whose subscript contains $()', () => {
    const cmd = 'FOO[$(id)]=val denied_cmd'
    // Pattern must NOT match — command stays intact, deny check sees the full string.
    expect(stripAllLeadingEnvVars(cmd)).toBe(cmd.trim())
  })

  test('does not strip env var whose subscript contains ${var}', () => {
    const cmd = 'ARR[${evil}]=x ls'
    expect(stripAllLeadingEnvVars(cmd)).toBe(cmd.trim())
  })

  test('does not strip env var whose subscript contains a backtick', () => {
    const cmd = 'X[`id`]=1 echo hi'
    expect(stripAllLeadingEnvVars(cmd)).toBe(cmd.trim())
  })

  test('still strips a safe numeric array subscript', () => {
    // FOO[0]=val cmd → cmd (safe, no expansion in subscript)
    expect(stripAllLeadingEnvVars('FOO[0]=val cmd')).toBe('cmd')
  })

  test('still strips a safe identifier array subscript', () => {
    expect(stripAllLeadingEnvVars('ARR[idx]=x ls')).toBe('ls')
  })
})

// Regression: a literal allow rule must not silently win when a Bash prompt
// deny/ask rule exists but the classifier could not evaluate it (provider
// error, malformed verdict). Only an evaluated non-match may fall through.
// sideQuery is mocked so the whole classifyBashCommand path runs for real.
describe('Bash prompt rules when the classifier is unavailable', () => {
  const classifierEnabled = feature('BASH_CLASSIFIER') ? true : false
  let realSideQueryModule: Record<string, unknown> | undefined
  let sideQueryCalls = 0
  let sideQueryImpl: (opts: unknown) => Promise<unknown> = async () => {
    throw new Error('sideQuery mock not configured')
  }

  beforeEach(async () => {
    sideQueryCalls = 0
    realSideQueryModule ??= (await import('../../utils/sideQuery.js')) as Record<
      string,
      unknown
    >
    mock.module('../../utils/sideQuery.js', () => ({
      ...realSideQueryModule,
      sideQuery: (opts: unknown) => {
        sideQueryCalls++
        return sideQueryImpl(opts)
      },
    }))
  })

  afterEach(() => {
    // mock.module() is process-global and mock.restore() does not undo it.
    if (realSideQueryModule) {
      const real = realSideQueryModule
      mock.module('../../utils/sideQuery.js', () => real)
    }
  })

  function promptRuleContext() {
    return {
      ...getEmptyToolPermissionContext(),
      alwaysAllowRules: { projectSettings: ['Bash(git status)'] },
      alwaysDenyRules: { projectSettings: ['Bash(prompt: git commands)'] },
    }
  }

  test('unavailable deny classifier prompts instead of falling through to literal allow', async () => {
    sideQueryImpl = async () => {
      throw new Error('provider down')
    }
    const result = await bashToolHasPermission(
      { command: 'git status' },
      makeToolUseContext(promptRuleContext()),
    )
    if (classifierEnabled) {
      expect(result.behavior).toBe('ask')
      expect(result.decisionReason).toMatchObject({
        type: 'other',
        reason: expect.stringContaining('could not be evaluated'),
      })
      expect(sideQueryCalls).toBe(1)
    } else {
      // Feature gated off: the prompt rule is inert, literal allow applies.
      expect(result.behavior).toBe('allow')
      expect(sideQueryCalls).toBe(0)
    }
  })

  // A literal subcommand deny must beat the unavailable fallback ask:
  // `echo ok && git push` with Bash(git push:*) denied is a deny, not an
  // approvable prompt. Regression: the fallback used to return before the
  // subcommand deny checks ran.
  test('literal subcommand deny wins over the unavailable fallback ask', async () => {
    sideQueryImpl = async () => {
      throw new Error('provider down')
    }
    const result = await bashToolHasPermission(
      { command: 'echo ok && git push' },
      makeToolUseContext({
        ...getEmptyToolPermissionContext(),
        alwaysDenyRules: {
          projectSettings: [
            'Bash(prompt: git commands)',
            'Bash(git push:*)',
          ],
        },
      }),
    )
    // Both feature directions deny: the literal rule applies whether or not
    // the prompt rule was evaluated.
    expect(result.behavior).toBe('deny')
    expect(sideQueryCalls).toBe(classifierEnabled ? 1 : 0)
  })

  // The unavailable fallback ask must not be auto-approvable: it carries no
  // pendingClassifierCheck, so a matching prompt allow rule cannot silently
  // approve a command the unevaluated deny rule was meant to hold.
  test('unavailable fallback ask is not eligible for allow auto-approval', async () => {
    sideQueryImpl = async () => {
      throw new Error('provider down')
    }
    const result = await bashToolHasPermission(
      { command: 'git status' },
      makeToolUseContext({
        ...getEmptyToolPermissionContext(),
        alwaysAllowRules: {
          projectSettings: ['Bash(prompt: routine git inspection)'],
        },
        alwaysDenyRules: {
          projectSettings: ['Bash(prompt: git commands)'],
        },
      }),
    )
    if (result.behavior === 'ask') {
      expect(result.pendingClassifierCheck).toBeUndefined()
    }
    if (classifierEnabled) {
      expect(result.behavior).toBe('ask')
      expect(result.decisionReason).toMatchObject({
        type: 'other',
        reason: expect.stringContaining('could not be evaluated'),
      })
      expect(sideQueryCalls).toBe(1)
    }
  })

  // Same precedence for the confident-ask path: a literal subcommand deny
  // wins over a high-confidence prompt-ask match.
  test('literal subcommand deny wins over a confident prompt-ask match', async () => {
    sideQueryImpl = async () => ({
      content: [
        {
          type: 'tool_use',
          name: 'report_bash_rule_match',
          id: 'tu_1',
          input: {
            reasoning: 'compound command runs git',
            matched_index: 0,
            confidence: 'high',
            reason: 'git commands',
          },
        },
      ],
    })
    const result = await bashToolHasPermission(
      { command: 'echo ok && git push' },
      makeToolUseContext({
        ...getEmptyToolPermissionContext(),
        alwaysDenyRules: {
          projectSettings: ['Bash(git push:*)'],
        },
        alwaysAskRules: {
          projectSettings: ['Bash(prompt: git commands)'],
        },
      }),
    )
    expect(result.behavior).toBe('deny')
    expect(sideQueryCalls).toBe(classifierEnabled ? 1 : 0)
  })

  // A verdict claiming a match at an index beyond the description list is
  // not an evaluated non-match; it must fail closed the same as a provider
  // error, or a restrictive prompt rule would fall through to literal allow.
  test('out-of-range matched_index fails closed instead of falling through to literal allow', async () => {
    sideQueryImpl = async () => ({
      content: [
        {
          type: 'tool_use',
          name: 'report_bash_rule_match',
          id: 'tu_1',
          input: {
            reasoning: 'claimed match',
            matched_index: 5,
            confidence: 'high',
            reason: 'hallucinated index',
          },
        },
      ],
    })
    const result = await bashToolHasPermission(
      { command: 'git status' },
      makeToolUseContext(promptRuleContext()),
    )
    if (classifierEnabled) {
      expect(result.behavior).toBe('ask')
      expect(result.decisionReason).toMatchObject({
        type: 'other',
        reason: expect.stringContaining('could not be evaluated'),
      })
      expect(sideQueryCalls).toBe(1)
    } else {
      // Feature gated off: the prompt rule is inert, literal allow applies.
      expect(result.behavior).toBe('allow')
      expect(sideQueryCalls).toBe(0)
    }
  })

  test('evaluated non-match still falls through to literal allow', async () => {
    sideQueryImpl = async () => ({
      content: [
        {
          type: 'tool_use',
          name: 'report_bash_rule_match',
          id: 'tu_1',
          input: {
            reasoning: 'no fit',
            matched_index: -1,
            confidence: 'medium',
            reason: 'outside scope',
          },
        },
      ],
    })
    const result = await bashToolHasPermission(
      { command: 'git status' },
      makeToolUseContext(promptRuleContext()),
    )
    expect(result.behavior).toBe('allow')
    expect(sideQueryCalls).toBe(classifierEnabled ? 1 : 0)
  })
})
