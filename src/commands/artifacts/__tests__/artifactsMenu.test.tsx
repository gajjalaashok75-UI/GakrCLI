import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import React from 'react'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { stripVTControlCharacters as stripAnsi } from 'node:util'

import { createRoot } from '../../../ink.js'
import { KeybindingSetup } from '../../../keybindings/KeybindingProviderSetup.js'
import { AppStateProvider } from '../../../state/AppState.js'
import {
  getGakrCLIConfigHomeDirOverrideForTesting,
  setGakrCLIConfigHomeDirForTesting,
} from '../../../utils/envUtils.js'
import type { LocalJSXCommandOnDone } from '../../../types/command.js'
import { resetArtifactSettingsCache } from '../../../services/artifacts/config.js'
import { call } from '../artifacts.js'

const SYNC_START = '\x1B[?2026h'
const SYNC_END = '\x1B[?2026l'

let tempDir: string
let previousOverride: string | undefined

beforeEach(() => {
  previousOverride = getGakrCLIConfigHomeDirOverrideForTesting()
  tempDir = mkdtempSync(join(tmpdir(), 'gakrcli-artifacts-ui-test-'))
  setGakrCLIConfigHomeDirForTesting(tempDir)
  resetArtifactSettingsCache()
})

afterEach(() => {
  setGakrCLIConfigHomeDirForTesting(previousOverride)
  resetArtifactSettingsCache()
  rmSync(tempDir, { recursive: true, force: true })
})

function extractLastFrame(output: string): string {
  let lastFrame: string | null = null
  let cursor = 0

  while (cursor < output.length) {
    const start = output.indexOf(SYNC_START, cursor)
    if (start === -1) break
    const contentStart = start + SYNC_START.length
    const end = output.indexOf(SYNC_END, contentStart)
    if (end === -1) break
    const frame = output.slice(contentStart, end)
    if (frame.trim().length > 0) lastFrame = frame
    cursor = end + SYNC_END.length
  }

  return lastFrame ?? output
}

function createTestStreams() {
  let output = ''
  const stdout = new PassThrough()
  const stdin = new PassThrough() as PassThrough & {
    isTTY: boolean
    setRawMode: (mode: boolean) => void
    ref: () => void
    unref: () => void
  }
  stdin.isTTY = true
  stdin.setRawMode = () => {}
  stdin.ref = () => {}
  stdin.unref = () => {}
  ;(stdout as unknown as { columns: number }).columns = 120
  stdout.on('data', chunk => {
    output += chunk.toString()
  })

  return {
    stdout,
    stdin,
    getOutput: () => output,
  }
}

async function waitForOutput(
  getOutput: () => string,
  predicate: (output: string) => boolean,
  timeoutMs = 2500,
): Promise<string> {
  const startedAt = Date.now()

  while (Date.now() - startedAt < timeoutMs) {
    const output = stripAnsi(extractLastFrame(getOutput()))
    if (predicate(output)) return output
    await Bun.sleep(10)
  }

  throw new Error(
    `Timed out waiting for artifacts output. Last frame:\n${stripAnsi(extractLastFrame(getOutput()))}`,
  )
}

test('artifacts panel switches tabs, opens backend options, and saves a manual token', async () => {
  const done: string[] = []
  const onDone: LocalJSXCommandOnDone = (result, options) => {
    done.push(typeof result === 'string' ? result : JSON.stringify(result))
  }
  writeFileSync(join(tempDir, 'settings.json'), JSON.stringify({}))
  const { stdout, stdin, getOutput } = createTestStreams()
  const root = await createRoot({
    stdout: stdout as unknown as NodeJS.WriteStream,
    stdin: stdin as unknown as NodeJS.ReadStream,
    patchConsole: false,
  })

  const panel = await call(onDone, { messages: [] } as never)
  root.render(
    <AppStateProvider>
      <KeybindingSetup>{panel}</KeybindingSetup>
    </AppStateProvider>,
  )

  try {
    const panelOutput = await waitForOutput(getOutput, output =>
      output.includes('Session artifacts (0)'),
    )
    expect(panelOutput).toContain('Published')
    expect(panelOutput).toContain('Backends')

    stdin.write('\t')
    const backendsOutput = await waitForOutput(getOutput, output =>
      output.includes('Configure publish backends:'),
    )
    expect(backendsOutput).toContain('Netlify')
    expect(backendsOutput).toContain('Vercel')
    expect(backendsOutput).toContain('Not configured')

    stdin.write('\r')
    const providerOutput = await waitForOutput(getOutput, output =>
      output.includes('Netlify setup') && output.includes('Enter token manually'),
    )
    expect(providerOutput).toContain('Sign in with browser')

    stdin.write('\r')
    await waitForOutput(
      getOutput,
      output => output.includes('Netlify setup') && output.includes('Step 1 of 2'),
    )

    stdin.write('\x1b[200~nfp_test_token_123\x1b[201~')
    await waitForOutput(getOutput, output => output.includes('****'))
    stdin.write('\r')
    await waitForOutput(
      getOutput,
      output => output.includes('Step 2 of 2') && output.includes('Default site'),
    )

    stdin.write('\r')
    await waitForOutput(
      getOutput,
      output => output.includes('Review the values below') && output.includes('Save configuration'),
    )
    stdin.write('\r')
    const savedOutput = await waitForOutput(getOutput, output =>
      output.includes('Configuration saved for Netlify.'),
    )
    expect(savedOutput).toContain('Configured')

    const saved = JSON.parse(readFileSync(join(tempDir, 'settings.json'), 'utf8')) as Record<
      string,
      unknown
    >
    expect(saved.artifactNetlifyToken).toBe('nfp_test_token_123')

    stdin.write('\x1b')
    await waitForOutput(getOutput, () => done.length > 0)
  } finally {
    root.unmount()
    stdin.end()
    stdout.end()
  }
})
