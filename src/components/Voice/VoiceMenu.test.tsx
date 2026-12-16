import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { PassThrough } from 'node:stream'
import { stripVTControlCharacters as stripAnsi } from 'node:util'
import React from 'react'
import { createRoot } from '../../ink.js'

const sandbox = mkdtempSync(join(tmpdir(), 'gakr-voice-menu-'))
process.env.GAKR_CONFIG_DIR = sandbox

type Root = Awaited<ReturnType<typeof createRoot>>

const { VoiceMenu } = await import('./VoiceMenu.js')

function createTestStreams(): {
  stdout: PassThrough
  stdin: PassThrough & {
    isTTY: boolean
    setRawMode: (mode: boolean) => void
    ref: () => void
    unref: () => void
  }
  output: () => string
} {
  const stdout = new PassThrough()
  const stdin = new PassThrough() as PassThrough & {
    isTTY: boolean
    setRawMode: (mode: boolean) => void
    ref: () => void
    unref: () => void
  }
  let buffer = ''
  stdout.on('data', chunk => {
    buffer += chunk.toString()
  })
  stdin.isTTY = true
  stdin.setRawMode = () => {}
  stdin.ref = () => {}
  stdin.unref = () => {}
  ;(stdout as unknown as { columns: number }).columns = 120
  return { stdout, stdin, output: () => stripAnsi(buffer) }
}

async function waitFor(
  output: () => string,
  predicate: (text: string) => boolean,
  timeoutMs = 2500,
): Promise<string> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const text = output()
    if (predicate(text)) return text
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  return output()
}

async function mount(): Promise<{
  root: Root
  stdin: PassThrough
  output: () => string
  done: string[]
}> {
  const { stdout, stdin, output } = createTestStreams()
  const root = await createRoot({
    stdout: stdout as unknown as NodeJS.WriteStream,
    stdin: stdin as unknown as NodeJS.ReadStream,
    patchConsole: false,
  })
  const done: string[] = []
  root.render(<VoiceMenu onDone={message => done.push(message)} />)
  return { root, stdin, output, done }
}

const DOWN = '\x1B[B'
const ENTER = '\r'

beforeAll(() => {
  process.env.GAKR_CONFIG_DIR = sandbox
})

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

describe('VoiceMenu', () => {
  test('root menu offers STT, Voice and Done', async () => {
    const { root, output } = await mount()
    const text = await waitFor(output, t => t.includes('Voice'))
    expect(text).toContain('STT')
    expect(text).toContain('Voice')
    expect(text).toContain('Done')
    expect(text).not.toContain('TTS')
    root.unmount()
  })

  test('Done closes the menu like Escape', async () => {
    const { root, stdin, output, done } = await mount()
    await waitFor(output, t => t.includes('Done'))
    stdin.write(DOWN)
    await new Promise(resolve => setTimeout(resolve, 40))
    stdin.write(DOWN)
    await new Promise(resolve => setTimeout(resolve, 40))
    stdin.write(ENTER)
    await waitFor(() => (done.length > 0 ? 'done' : ''), t => t === 'done')
    expect(done).toHaveLength(1)
    root.unmount()
  })

  test('STT model list has a Back option that returns to root', async () => {
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('STT'))
    stdin.write(ENTER)
    await waitFor(output, t => t.includes('Nemotron'))
    for (let i = 0; i < 5; i++) {
      stdin.write(DOWN)
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    stdin.write(ENTER)
    const text = await waitFor(
      output,
      t =>
        (t.trimEnd().split(/\n─+\n/).pop() ?? '').includes('Done'),
    )
    const lastFrame = text.trimEnd().split(/\n─+\n/).pop() ?? ''
    expect(lastFrame).toContain('Done')
    expect(lastFrame).not.toContain('Choose a local')
    root.unmount()
  })

  test('toggling Voice with no model warns instead of pretending to work', async () => {
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('Voice'))
    stdin.write(DOWN)
    await new Promise(resolve => setTimeout(resolve, 40))
    stdin.write(ENTER)
    const text = await waitFor(output, t => t.includes('No STT model'))
    expect(text).toContain('No STT model is enabled')
    root.unmount()
  })

  test('STT screen lists the five built-in models', async () => {
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('STT'))
    stdin.write(ENTER)
    const text = await waitFor(output, t => t.includes('Moonshine Tiny'))
    expect(text).toContain('Moonshine Tiny')
    expect(text).toContain('Moonshine Base')
    expect(text).toContain('Parakeet TDT 0.6B v2')
    expect(text).toContain('Parakeet TDT 0.6B v3')
    expect(text).toContain('Nemotron 3.5 ASR Streaming')
    expect(text).toContain('recommended')
    root.unmount()
  })

  test('model detail shows size, licence and status', async () => {
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('STT'))
    stdin.write(ENTER)
    await waitFor(output, t => t.includes('Moonshine Tiny'))
    stdin.write(ENTER)
    const text = await waitFor(output, t => t.includes('Download size'))
    expect(text).toContain('32 MB')
    expect(text).toContain('MIT')
    expect(text).toContain('not downloaded')
    expect(text).toContain('Download')
    root.unmount()
  })

  test('a blocked model explains why it cannot be downloaded', async () => {
    const { root, stdin, output } = await mount()
    await waitFor(output, t => t.includes('STT'))
    stdin.write(ENTER)
    await waitFor(output, t => t.includes('Nemotron'))
    for (let i = 0; i < 4; i++) {
      stdin.write(DOWN)
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    stdin.write(ENTER)
    const text = await waitFor(output, t => t.includes('onnx.data'))
    expect(text).toContain('blocked')
    expect(text).toContain('onnx.data')
    root.unmount()
  })

  test('Escape from the root menu closes it', async () => {
    const { root, stdin, output, done } = await mount()
    await waitFor(output, t => t.includes('Voice'))
    stdin.write('\x1B')
    await waitFor(() => (done.length > 0 ? 'done' : ''), t => t === 'done')
    expect(done).toHaveLength(1)
    root.unmount()
  })
})
