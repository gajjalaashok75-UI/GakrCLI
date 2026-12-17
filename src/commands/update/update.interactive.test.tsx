import { PassThrough } from 'node:stream'
import { describe, expect, test } from 'bun:test'
import React from 'react'
import { stripVTControlCharacters as stripAnsi } from 'node:util'
import { createRoot, Text } from '../../ink.js'
import type { Notification } from '../../context/notifications.js'
import { withMockMacro } from '../../test/mockMacro.js'
import type { LocalJSXCommandOnDone } from '../../types/command.js'
import type { UpdateFlowDeps } from '../../utils/updateFlow.js'
import { UPDATE_LATER_MESSAGE } from '../../utils/updateFlow.js'

const SYNC_START = '\x1B[?2026h'
const SYNC_END = '\x1B[?2026l'

type TextNotification = Extract<Notification, { text: string }>

function asTextNotification(notification: Notification): TextNotification {
  if (!('text' in notification)) {
    throw new Error('Expected text notification')
  }
  return notification
}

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

  return { stdout, stdin, getOutput: () => output }
}

async function waitForOutput(
  getOutput: () => string,
  predicate: (output: string) => boolean,
  timeoutMs = 3000,
): Promise<string> {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    const output = stripAnsi(extractLastFrame(getOutput()))
    if (predicate(output)) return output
    await Bun.sleep(10)
  }
  throw new Error(
    `Timed out waiting for update output. Last frame:\n${stripAnsi(extractLastFrame(getOutput()))}`,
  )
}

function testDeps(
  overrides: Partial<UpdateFlowDeps> = {},
): Partial<UpdateFlowDeps> {
  return {
    resolveStrategy: async () => ({ action: 'npm', method: 'global' }),
    getLatestVersion: async () => '2.0.0',
    getReleaseChannel: () => 'latest',
    getCurrentVersion: () => '1.0.0',
    getPackageManager: async () => 'unknown',
    getGlobalPackageManager: async () => 'npm',
    installGlobalPackage: async () => 'success',
    installLocalPackage: async () => 'success',
    installNative: async () => ({
      latestVersion: '2.0.0',
      wasUpdated: true,
      lockFailed: false,
    }),
    removeStaleNativeLauncher: async () => false,
    ...overrides,
  }
}

async function renderUpdate(
  options: {
    deps?: Partial<UpdateFlowDeps>
    force?: boolean
    target?: string
    addNotification?: (notification: Notification) => void
  } = {},
): Promise<{
  root: Awaited<ReturnType<typeof createRoot>>
  streams: ReturnType<typeof createTestStreams>
  done: Array<{ result?: string; options?: unknown }>
}> {
  const mod = await import(`./update.js?ts=${Date.now()}-${Math.random()}`)
  const streams = createTestStreams()
  const root = await createRoot({
    stdout: streams.stdout as unknown as NodeJS.WriteStream,
    stdin: streams.stdin as unknown as NodeJS.ReadStream,
    patchConsole: false,
  })
  const done: Array<{ result?: string; options?: unknown }> = []
  const onDone: LocalJSXCommandOnDone = (result, doneOptions) => {
    done.push({ result, options: doneOptions })
  }
  root.render(
    <mod.Update
      onDone={onDone}
      force={options.force ?? false}
      target={options.target}
      deps={testDeps(options.deps)}
      addNotification={options.addNotification}
    />,
  )
  return { root, streams, done }
}

async function pressKey(
  streams: ReturnType<typeof createTestStreams>,
  key: string,
): Promise<void> {
  // Wait for Ink's layout effect to sync the latest input handler.
  await Bun.sleep(40)
  streams.stdin.write(key)
}

async function cleanup(
  root: Awaited<ReturnType<typeof createRoot>>,
  streams: ReturnType<typeof createTestStreams>,
): Promise<void> {
  root.unmount()
  streams.stdin.end()
  streams.stdout.end()
  await Bun.sleep(0)
}

test('call returns a local-jsx element without a standalone Ink lifecycle', async () => {
  await withMockMacro(
    { PACKAGE_URL: '@gakr-gakr/gakrcli', DISPLAY_VERSION: '1.0.0' },
    async () => {
      const mod = await import(`./update.js?ts=${Date.now()}-${Math.random()}`)
      const element = await mod.call(() => {}, undefined, '')
      expect(React.isValidElement(element)).toBe(true)
      expect(typeof (element as React.ReactElement).type).toBe('function')
    },
  )
})

describe('interactive /update dialog', () => {
  test('shows current and latest versions when already up to date', async () => {
    await withMockMacro(
      { PACKAGE_URL: '@gakr-gakr/gakrcli', DISPLAY_VERSION: '1.0.0' },
      async () => {
        const { root, streams, done } = await renderUpdate({
          deps: { getLatestVersion: async () => '1.0.0' },
        })
        try {
          const output = await waitForOutput(
            streams.getOutput,
            text => text.includes('Already on the latest version'),
          )
          expect(output).toContain('Current version: 1.0.0')
          expect(output).toContain('Latest published version: 1.0.0')
          expect(done).toHaveLength(0)
          await pressKey(streams, '\r')
          await waitForOutput(streams.getOutput, () => done.length === 1)
          expect(done[0]?.result).toContain('already up to date')
        } finally {
          await cleanup(root, streams)
        }
      },
    )
  })

  test('shows menu and treats Escape as Update later', async () => {
    await withMockMacro(
      { PACKAGE_URL: '@gakr-gakr/gakrcli', DISPLAY_VERSION: '1.0.0' },
      async () => {
        let installed = 0
        const { root, streams, done } = await renderUpdate({
          deps: {
            installGlobalPackage: async () => {
              installed++
              return 'success'
            },
          },
        })
        try {
          const output = await waitForOutput(
            streams.getOutput,
            text => text.includes('Update available: 1.0.0 → 2.0.0'),
          )
          expect(output).toContain('Current version: 1.0.0')
          expect(output).toContain('Latest published version: 2.0.0')
          expect(output).toContain('Update now')
          expect(output).toContain('Update in background')
          expect(output).toContain('Update later')

          await pressKey(streams, '\x1b')
          await waitForOutput(streams.getOutput, () => done.length === 1)
          expect(done[0]?.result).toBe(UPDATE_LATER_MESSAGE)
          expect(installed).toBe(0)
        } finally {
          await cleanup(root, streams)
        }
      },
    )
  })

  test('Update now installs interactively, reports success, and keeps the REPL alive', async () => {
    await withMockMacro(
      { PACKAGE_URL: '@gakr-gakr/gakrcli', DISPLAY_VERSION: '1.0.0' },
      async () => {
        const installed: Array<string | null | undefined> = []
        const { root, streams, done } = await renderUpdate({
          deps: {
            installGlobalPackage: async version => {
              installed.push(version)
              return 'success'
            },
          },
        })
        try {
          await waitForOutput(streams.getOutput, text =>
            text.includes('Update available'),
          )
          await pressKey(streams, '\r')
          const success = await waitForOutput(
            streams.getOutput,
            text => text.includes('GakrCLI updated to 2.0.0'),
          )
          expect(success).toContain('Restart GakrCLI to use the new version.')
          expect(installed).toEqual(['2.0.0'])
          expect(done).toHaveLength(0)

          await pressKey(streams, '\r')
          await waitForOutput(streams.getOutput, () => done.length === 1)
          expect(done[0]?.result).toContain('updated to 2.0.0')

          // The root is still mounted and can render the main REPL after the dialog closes.
          root.render(<Text>REPL alive after update</Text>)
          await waitForOutput(streams.getOutput, text =>
            text.includes('REPL alive after update'),
          )
        } finally {
          await cleanup(root, streams)
        }
      },
    )
  })

  test('Update in background closes immediately and notifies on completion', async () => {
    await withMockMacro(
      { PACKAGE_URL: '@gakr-gakr/gakrcli', DISPLAY_VERSION: '1.0.0' },
      async () => {
        let finish: (status: 'success' | 'install_failed') => void = () => {}
        const started = new Promise<'success' | 'install_failed'>(resolve => {
          finish = resolve
        })
        let installs = 0
        const notifications: TextNotification[] = []
        const { root, streams, done } = await renderUpdate({
          deps: {
            installGlobalPackage: async () => {
              installs++
              return started
            },
          },
          addNotification: notification => {
            notifications.push(asTextNotification(notification))
          },
        })
        try {
          await waitForOutput(streams.getOutput, text =>
            text.includes('Update available'),
          )
          await pressKey(streams, '\x1b[B')
          await pressKey(streams, '\r')
          await waitForOutput(streams.getOutput, () => done.length === 1)
          expect(done[0]?.result).toContain('in the background')
          expect(installs).toBe(1)
          expect(notifications).toHaveLength(0)

          finish('success')
          await waitForOutput(
            streams.getOutput,
            () => notifications.length === 1,
          )
          expect(notifications[0]?.key).toBe('gakrcli-background-update')
          expect(notifications[0]?.text).toContain('updated to 2.0.0')
          expect(notifications[0]?.text).toContain('Restart GakrCLI')
          expect(done).toHaveLength(1)

          root.render(<Text>REPL alive during background update</Text>)
          await waitForOutput(streams.getOutput, text =>
            text.includes('REPL alive during background update'),
          )
        } finally {
          await cleanup(root, streams)
        }
      },
    )
  })

  test('Update in background reports failure notification', async () => {
    await withMockMacro(
      { PACKAGE_URL: '@gakr-gakr/gakrcli', DISPLAY_VERSION: '1.0.0' },
      async () => {
        const notifications: TextNotification[] = []
        const { root, streams, done } = await renderUpdate({
          deps: {
            installGlobalPackage: async () => 'install_failed',
          },
          addNotification: notification => {
            notifications.push(asTextNotification(notification))
          },
        })
        try {
          await waitForOutput(streams.getOutput, text =>
            text.includes('Update available'),
          )
          await pressKey(streams, '\x1b[B')
          await pressKey(streams, '\r')
          await waitForOutput(streams.getOutput, () => done.length === 1)
          await waitForOutput(
            streams.getOutput,
            () => notifications.length === 1,
          )
          expect(notifications[0]?.color).toBe('error')
          expect(notifications[0]?.text).toContain('failed')
        } finally {
          await cleanup(root, streams)
        }
      },
    )
  })

  test('Update now reports failure and keeps the dialog until closed', async () => {
    await withMockMacro(
      { PACKAGE_URL: '@gakr-gakr/gakrcli', DISPLAY_VERSION: '1.0.0' },
      async () => {
        const { root, streams, done } = await renderUpdate({
          deps: { installGlobalPackage: async () => 'termination_uncertain' },
        })
        try {
          await waitForOutput(streams.getOutput, text =>
            text.includes('Update available'),
          )
          await pressKey(streams, '\r')
          const failure = await waitForOutput(
            streams.getOutput,
            text => text.includes('Update failed'),
          )
          expect(failure).toContain('Installer may still be running')
          expect(failure).not.toContain('You can update manually')
          expect(done).toHaveLength(0)

          await pressKey(streams, '\x1b')
          await waitForOutput(streams.getOutput, () => done.length === 1)
          expect(done[0]?.result).toContain('Installer may still be running')
        } finally {
          await cleanup(root, streams)
        }
      },
    )
  })

  test('development install shows versions and source instructions without npm overwrite', async () => {
    await withMockMacro(
      { PACKAGE_URL: '@gakr-gakr/gakrcli', DISPLAY_VERSION: '1.0.0' },
      async () => {
        let installed = 0
        const { root, streams, done } = await renderUpdate({
          deps: {
            resolveStrategy: async () => ({
              action: 'blocked',
              reason: 'development',
            }),
            installGlobalPackage: async () => {
              installed++
              return 'success'
            },
          },
        })
        try {
          const output = await waitForOutput(
            streams.getOutput,
            text => text.includes('development build'),
          )
          expect(output).toContain('Current version: 1.0.0')
          expect(output).toContain('Latest published version: 2.0.0')
          expect(output).toContain('git pull && bun install && bun run build')
          expect(output).not.toContain('npm install -g')
          expect(installed).toBe(0)

          await pressKey(streams, '\x1b')
          await waitForOutput(streams.getOutput, () => done.length === 1)
        } finally {
          await cleanup(root, streams)
        }
      },
    )
  })

  test('third-party build and package-manager installations render blocked guidance', async () => {
    await withMockMacro(
      { PACKAGE_URL: '@gakr-gakr/gakrcli', DISPLAY_VERSION: '1.0.0' },
      async () => {
        const thirdParty = await renderUpdate({
          deps: {
            resolveStrategy: async () => ({
              action: 'blocked',
              reason: 'third-party-build',
            }),
          },
        })
        try {
          const output = await waitForOutput(
            thirdParty.streams.getOutput,
            text => text.includes('third-party'),
          )
          expect(output).toContain('1.0.0')
          expect(output).toContain('2.0.0')
        } finally {
          await cleanup(thirdParty.root, thirdParty.streams)
        }

        const packageManager = await renderUpdate({
          deps: {
            resolveStrategy: async () => ({
              action: 'package-manager',
              manager: 'homebrew',
            }),
          },
        })
        try {
          const output = await waitForOutput(
            packageManager.streams.getOutput,
            text => text.includes('managed by Homebrew'),
          )
          expect(output).toContain('Current version: 1.0.0')
          expect(output).toContain('Latest published version: 2.0.0')
          expect(packageManager.done).toHaveLength(0)
        } finally {
          await cleanup(packageManager.root, packageManager.streams)
        }
      },
    )
  })

  test('no package manager and npm global installations report their state', async () => {
    await withMockMacro(
      { PACKAGE_URL: '@gakr-gakr/gakrcli', DISPLAY_VERSION: '1.0.0' },
      async () => {
        const missing = await renderUpdate({
          deps: { getGlobalPackageManager: async () => null },
        })
        try {
          const output = await waitForOutput(
            missing.streams.getOutput,
            text => text.includes('No supported package manager found'),
          )
          expect(output).toContain('Current version: 1.0.0')
          expect(output).toContain('Latest published version: 2.0.0')
        } finally {
          await cleanup(missing.root, missing.streams)
        }

        const global = await renderUpdate()
        try {
          const output = await waitForOutput(
            global.streams.getOutput,
            text => text.includes('Update available'),
          )
          expect(output).toContain('Current version: 1.0.0')
          expect(output).toContain('Latest published version: 2.0.0')
        } finally {
          await cleanup(global.root, global.streams)
        }
      },
    )
  })
})
