import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, mkdir, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { z } from 'zod/v4'
import type { ToolPermissionContext } from '../../types/permissions.js'
import { getOriginalCwd, setOriginalCwd } from '../../bootstrap/state.js'
import { createToolFixture } from '../../test/toolFixtures.js'
import { checkWritePermissionForTool } from './filesystem.js'

const writeInputSchema = z.object({
  file_path: z.string(),
})

const writeTool = createToolFixture(writeInputSchema, {
  name: 'Write',
  getPath(input: { file_path: string }) {
    return input.file_path
  },
})

function permissionContext(mode: ToolPermissionContext['mode']) {
  return {
    mode,
    additionalWorkingDirectories: new Map(),
    alwaysAllowRules: {},
    alwaysDenyRules: {},
    alwaysAskRules: {},
    isBypassPermissionsModeAvailable:
      mode === 'bypassPermissions' || mode === 'fullAccess',
  } satisfies ToolPermissionContext
}

describe('GakrCLI commit message temp file permissions', () => {
  let originalCwd: string
  let projectDir: string

  beforeEach(async () => {
    originalCwd = getOriginalCwd()
    projectDir = await mkdtemp(join(tmpdir(), 'gakrcli-perms-'))
    await mkdir(join(projectDir, '.git'))
    setOriginalCwd(projectDir)
  })

  afterEach(async () => {
    setOriginalCwd(originalCwd)
    await rm(projectDir, { recursive: true, force: true })
  })

  test('allows the project-local GAKR_COMMIT_MSG file without a safety prompt', () => {
    const result = checkWritePermissionForTool(
      writeTool,
      { file_path: join(projectDir, '.git', 'GAKR_COMMIT_MSG') },
      permissionContext('bypassPermissions'),
    )

    expect(result.behavior).toBe('allow')
    expect(result.decisionReason).toMatchObject({
      type: 'other',
      reason: 'GakrCLI commit message file is allowed for writing',
    })
  })

  test('allows the project-local GAKR_COMMIT_MSG file in fullAccess mode', () => {
    const result = checkWritePermissionForTool(
      writeTool,
      { file_path: join(projectDir, '.git', 'GAKR_COMMIT_MSG') },
      permissionContext('fullAccess'),
    )

    expect(result.behavior).toBe('allow')
    expect(result.decisionReason).toMatchObject({
      type: 'other',
      reason: 'GakrCLI commit message file is allowed for writing',
    })
  })

  test('still prompts for the commit message file in default mode', () => {
    const result = checkWritePermissionForTool(
      writeTool,
      { file_path: join(projectDir, '.git', 'GAKR_COMMIT_MSG') },
      permissionContext('default'),
    )

    expect(result.behavior).toBe('ask')
    expect(result.decisionReason).toMatchObject({ type: 'safetyCheck' })
  })

  test('continues to block other .git files with a safety prompt', () => {
    const result = checkWritePermissionForTool(
      writeTool,
      { file_path: join(projectDir, '.git', 'config') },
      permissionContext('bypassPermissions'),
    )

    expect(result.behavior).toBe('ask')
    expect(result.decisionReason).toMatchObject({ type: 'safetyCheck' })
  })

  test('does not allow same-named files outside the project git directory', () => {
    const otherDir = join(projectDir, 'other')
    const result = checkWritePermissionForTool(
      writeTool,
      { file_path: join(otherDir, '.git', 'GAKR_COMMIT_MSG') },
      permissionContext('bypassPermissions'),
    )

    expect(result.behavior).not.toBe('allow')
  })
})

describe('SDK-context project roots', () => {
  test('session rules and projectRoot resolve per SDK context', async () => {
    const { runWithSdkContext } = await import('../../bootstrap/state.js')
    const { getFileReadIgnorePatterns } = await import('./filesystem.js')
    const { applyPermissionUpdate } = await import(
      './PermissionUpdate.js'
    )
    const { getEmptyToolPermissionContext } = await import('../../Tool.js')
    const rootA = await mkdtemp(join(tmpdir(), 'oc-sdk-root-a-'))
    const rootB = await mkdtemp(join(tmpdir(), 'oc-sdk-root-b-'))
    try {
      for (const [root, name] of [
        [rootA, 'a'],
        [rootB, 'b'],
      ] as const) {
        const keys = await runWithSdkContext(
          {
            sessionId: `sdk-root-${name}` as import('../../types/ids.js').SessionId,
            sessionProjectDir: null,
            cwd: root,
            originalCwd: root,
            projectRoot: root,
          },
          () => {
            const ctx = applyPermissionUpdate(
              getEmptyToolPermissionContext(),
              {
                type: 'addRules',
                behavior: 'deny',
                rules: [{ toolName: 'Read', ruleContent: '/secret.txt' }],
                destination: 'session',
              },
            )
            return [...getFileReadIgnorePatterns(ctx).keys()]
          },
        )
        // The deny rule's root resolves against this context's project
        // root, not the process-global STATE.projectRoot.
        expect(keys).toContain(root)
      }
    } finally {
      await rm(rootA, { recursive: true, force: true })
      await rm(rootB, { recursive: true, force: true })
    }
  })
})
