import { describe, expect, test } from 'bun:test'

import { getSessionId } from '../bootstrap/state.js'
import { getDefaultAppState } from '../state/AppStateStore.js'
import {
  getEmptyToolPermissionContext,
  type ToolUseContext,
} from '../Tool.js'
import { executePostToolHooks, type AggregatedHookResult } from './hooks.js'

function createHookTestContext(
  sessionHooks: Map<string, unknown>,
): ToolUseContext {
  const appState = getDefaultAppState()
  return {
    options: {
      commands: [],
      debug: false,
      mainLoopModel: 'test-model',
      tools: [],
      verbose: false,
      thinkingConfig: {},
      mcpClients: [],
      mcpResources: {},
      isNonInteractiveSession: true,
      agentDefinitions: { agents: [], errors: [] },
    },
    abortController: new AbortController(),
    readFileState: {},
    getAppState: () => ({
      ...appState,
      sessionHooks,
      toolPermissionContext: getEmptyToolPermissionContext(),
    }),
    setAppState: () => {},
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    updateAttributionState: () => {},
    messages: [],
  } as unknown as ToolUseContext
}

function postToolOutputHookSession(
  hookSpecificOutput: Record<string, unknown>,
  preventContinuation: boolean,
): Map<string, unknown> {
  const hookOutputJson = JSON.stringify({
    ...(preventContinuation ? { continue: false, stopReason: 'done' } : {}),
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      ...hookSpecificOutput,
    },
  })
  return new Map([
    [
      getSessionId(),
      {
        hooks: {
          PostToolUse: [
            {
              matcher: 'HookedTool',
              hooks: [
                {
                  hook: {
                    type: 'command',
                    command: `printf '%s' '${hookOutputJson}'`,
                  },
                },
              ],
            },
          ],
        },
      },
    ],
  ])
}

async function collectResults(
  hookSpecificOutput: Record<string, unknown>,
  preventContinuation = false,
): Promise<AggregatedHookResult[]> {
  const context = createHookTestContext(
    postToolOutputHookSession(hookSpecificOutput, preventContinuation),
  )
  const results: AggregatedHookResult[] = []
  for await (const result of executePostToolHooks(
    'HookedTool',
    'toolu_hooked',
    {},
    'original-output',
    context,
  )) {
    results.push(result)
  }
  return results
}

function replacements(results: AggregatedHookResult[]) {
  return results.filter(result => result.updatedMCPToolOutput !== undefined)
}

describe('executePostToolHooks output replacement', () => {
  test('yields the MCP replacement when it is the only replacement', async () => {
    const results = await collectResults({
      updatedMCPToolOutput: 'legacy-mcp-replacement',
    })

    expect(replacements(results)).toEqual([
      { updatedMCPToolOutput: 'legacy-mcp-replacement' },
    ])
  })

  test('publishes the replacement before preventContinuation stops the consumer', async () => {
    // The PostToolUse consumer stops reading as soon as it sees
    // preventContinuation, so a replacement emitted afterwards is lost.
    const results = await collectResults(
      { updatedMCPToolOutput: 'replacement-with-stop' },
      true,
    )

    const replacementIndex = results.findIndex(
      result => result.updatedMCPToolOutput !== undefined,
    )
    const stopIndex = results.findIndex(result => result.preventContinuation)

    expect(replacementIndex).toBeGreaterThanOrEqual(0)
    expect(stopIndex).toBeGreaterThanOrEqual(0)
    expect(replacementIndex).toBeLessThan(stopIndex)
  })

  test('emits the replacement exactly once', async () => {
    const results = await collectResults({
      updatedMCPToolOutput: 'single',
    })

    expect(replacements(results)).toHaveLength(1)
  })
})
