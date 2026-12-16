import { afterAll, describe, expect, test } from 'bun:test'
import { feature } from 'bun:bundle'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { PassThrough } from 'node:stream'
import { stripVTControlCharacters as stripAnsi } from 'node:util'
import React from 'react'
import { createRoot } from '../../ink.js'

const voiceFeatureEnabled = feature('VOICE_MODE') ? true : false
const sandbox = mkdtempSync(join(tmpdir(), 'gakr-voice-footer-'))
const originalConfigDir = process.env.GAKR_CONFIG_DIR
process.env.GAKR_CONFIG_DIR = sandbox

const { AppStateProvider, getDefaultAppState } = await import(
  '../../state/AppState.js'
)
const { VoiceProvider } = await import('../../context/voice.js')
const { PromptInputFooterLeftSide } = await import(
  './PromptInputFooterLeftSide.js'
)

async function mountFooter(voiceEnabled: boolean): Promise<{
  output: () => string
  unmount: () => void
}> {
  const stdout = new PassThrough()
  ;(stdout as unknown as { columns: number }).columns = 120
  let text = ''
  stdout.on('data', chunk => {
    text += chunk.toString()
  })
  const inkRoot = await createRoot({
    stdout: stdout as unknown as NodeJS.WriteStream,
    patchConsole: false,
  })
  const base = getDefaultAppState()
  const initialState = {
    ...base,
    settings: {
      ...base.settings,
      voiceEnabled,
      voice: voiceEnabled
        ? { stt: { activeModelId: 'moonshine-tiny', installed: {} } }
        : undefined,
    },
  }
  inkRoot.render(
    <AppStateProvider initialState={initialState}>
      <VoiceProvider>
        <PromptInputFooterLeftSide
          active
          exitMessage={{ show: false }}
          vimMode={undefined}
          mode="prompt"
          toolPermissionContext={base.toolPermissionContext}
          suppressHint
          isLoading={false}
          tasksSelected={false}
          voiceSelected={false}
          teamsSelected={false}
          tmuxSelected={false}
          bagelSelected={false}
          isSearching={false}
          historyQuery=""
          setHistoryQuery={() => {}}
          historyFailedMatch={false}
        />
      </VoiceProvider>
    </AppStateProvider>,
  )
  await new Promise(resolve => setTimeout(resolve, 30))
  return {
    output: () => stripAnsi(text),
    unmount: () => inkRoot.unmount(),
  }
}

afterAll(() => {
  if (originalConfigDir === undefined) delete process.env.GAKR_CONFIG_DIR
  else process.env.GAKR_CONFIG_DIR = originalConfigDir
  rmSync(sandbox, { recursive: true, force: true })
})

describe.skipIf(!voiceFeatureEnabled)('footer Speak pill gating', () => {
  test('hidden when voice is disabled', async () => {
    const view = await mountFooter(false)
    expect(view.output()).not.toContain('speak')
    view.unmount()
  })

  test('shown when voice is enabled with a valid active model', async () => {
    const view = await mountFooter(true)
    expect(view.output()).toContain('speak off')
    view.unmount()
  })

  test('hidden when voiceEnabled is true but no active model is set', async () => {
    const stdout = new PassThrough()
    ;(stdout as unknown as { columns: number }).columns = 120
    let text = ''
    stdout.on('data', chunk => {
      text += chunk.toString()
    })
    const inkRoot = await createRoot({
      stdout: stdout as unknown as NodeJS.WriteStream,
      patchConsole: false,
    })
    const base = getDefaultAppState()
    inkRoot.render(
      <AppStateProvider
        initialState={{
          ...base,
          settings: { ...base.settings, voiceEnabled: true },
        }}
      >
        <VoiceProvider>
          <PromptInputFooterLeftSide
            active
            exitMessage={{ show: false }}
            vimMode={undefined}
            mode="prompt"
            toolPermissionContext={base.toolPermissionContext}
            suppressHint
            isLoading={false}
            tasksSelected={false}
            voiceSelected={false}
            teamsSelected={false}
            tmuxSelected={false}
            bagelSelected={false}
            isSearching={false}
            historyQuery=""
            setHistoryQuery={() => {}}
            historyFailedMatch={false}
          />
        </VoiceProvider>
      </AppStateProvider>,
    )
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(stripAnsi(text)).not.toContain('speak')
    inkRoot.unmount()
  })
})
