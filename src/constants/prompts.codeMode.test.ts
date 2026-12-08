import { afterEach, beforeEach, expect, test } from 'bun:test'
import { withMockMacro } from 'src/test/mockMacro.js'
import { getSystemPrompt } from './prompts.js'
import { setReplModeEnabledForSession } from '../tools/REPLTool/constants.js'

let originalSimple: string | undefined

beforeEach(() => {
  originalSimple = process.env.GAKR_CODE_SIMPLE
  delete process.env.GAKR_CODE_SIMPLE
  setReplModeEnabledForSession(false)
})

afterEach(() => {
  if (originalSimple === undefined) {
    delete process.env.GAKR_CODE_SIMPLE
  } else {
    process.env.GAKR_CODE_SIMPLE = originalSimple
  }
  setReplModeEnabledForSession(false)
})

async function buildPrompt(): Promise<string> {
  return withMockMacro(
    { ISSUES_EXPLAINER: 'report the issue at the tracker', VERSION: '0.0.0-test' },
    async () => (await getSystemPrompt([], 'test-model')).join('\n'),
  )
}

test('direct-tool prompt advertises Read and Bash as always loaded', async () => {
  const prompt = await buildPrompt()

  expect(prompt).toContain(
    'core tools (Read, Edit, Write, Bash, Glob, Grep, Agent, WebFetch, WebSearch, Skill, SearchExtraTools, ExecuteExtraTool) which are always loaded',
  )
  expect(prompt).not.toContain('only as functions inside a REPL script')
})

test('Code Mode prompt does not advertise REPL-hidden tools as always loaded', async () => {
  setReplModeEnabledForSession(true)
  const prompt = await buildPrompt()

  expect(prompt).not.toContain(
    'core tools (Read, Edit, Write, Bash, Glob, Grep, Agent, WebFetch',
  )
  expect(prompt).toContain('only as functions inside a REPL script')
  expect(prompt).toContain('available only as functions inside a REPL script')
})
