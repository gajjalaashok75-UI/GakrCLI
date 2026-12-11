import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { getDefaultAppState } from '../../state/AppStateStore.js'
import {
  acquireSharedMutationLock,
  releaseSharedMutationLock,
} from '../../test/sharedMutationLock.js'
import {
  getReplModeConversationOverride,
  isReplModeEligibleForSession,
  setReplModeEnabledForSession,
  setReplModeForConversation,
} from '../../tools/REPLTool/constants.js'
import { getTools } from '../../tools.js'
import { SDK_TOOL_POOL_OPTIONS } from './shared.js'

let previousEligibility: boolean
let previousOverride: boolean | undefined

beforeEach(async () => {
  await acquireSharedMutationLock('entrypoints/sdk/toolPool.test.ts')
  previousEligibility = isReplModeEligibleForSession()
  previousOverride = getReplModeConversationOverride()
  setReplModeEnabledForSession(true)
  setReplModeForConversation(true)
})

afterEach(() => {
  setReplModeEnabledForSession(previousEligibility)
  setReplModeForConversation(previousOverride)
  releaseSharedMutationLock()
})

describe('SDK tool pool', () => {
  test('keeps direct tools when Code Mode hides them interactively', () => {
    const context = getDefaultAppState().toolPermissionContext
    const names = (options?: typeof SDK_TOOL_POOL_OPTIONS) =>
      getTools(context, options).map(tool => tool.name)

    expect(names()).toContain('REPL')
    expect(names()).not.toContain('Read')

    expect(names(SDK_TOOL_POOL_OPTIONS)).toContain('Read')
    expect(names(SDK_TOOL_POOL_OPTIONS)).not.toContain('REPL')
  })
})
