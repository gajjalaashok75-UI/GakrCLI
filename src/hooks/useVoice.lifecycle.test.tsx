import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { PassThrough } from 'node:stream'
import React from 'react'
import { createRoot } from '../ink.js'

const sandbox = mkdtempSync(join(tmpdir(), 'gakr-voice-lifecycle-'))
const originalConfigDir = process.env.GAKR_CONFIG_DIR
process.env.GAKR_CONFIG_DIR = sandbox

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type FakeConnection = {
  send: () => void
  finalize: () => Promise<'final'>
  close: () => void
  isConnected: () => boolean
  closed: boolean
  finalized: boolean
}

function fakeConnection(): FakeConnection {
  const conn: FakeConnection = {
    closed: false,
    finalized: false,
    send: () => {},
    close: () => {
      conn.closed = true
    },
    isConnected: () => !conn.closed,
    finalize: async () => {
      conn.finalized = true
      return 'final'
    },
  }
  return conn
}

type PendingConnect = {
  callbacks: Parameters<
    typeof import('../voice/stt/connection.js').connectLocalStt
  >[0]
  resolve: (conn: FakeConnection | null) => void
}

let availabilityImpl: () => Promise<{ available: boolean; reason: string | null }>
let micAuthImpl: () => Promise<
  'not-determined' | 'restricted' | 'denied' | 'authorized' | 'unknown'
>
let micPermissionImpl: () => Promise<boolean>
let startRecordingImpl: (
  onData: (chunk: Buffer) => void,
  onEnd: () => void,
) => Promise<boolean>
let stopRecordingCalls = 0
let startRecordingCalls = 0
let pendingConnects: PendingConnect[] = []
let connectCalls = 0

const actualVoiceService = await import(
  `../services/voice.js?real=${Date.now()}`
)
mock.module('../services/voice.js', () => ({
  ...actualVoiceService,
  checkRecordingAvailability: () => availabilityImpl(),
  getMicrophoneAuthorization: () => micAuthImpl(),
  requestMicrophonePermission: () => micPermissionImpl(),
  startRecording: (onData: (chunk: Buffer) => void, onEnd: () => void) => {
    startRecordingCalls++
    return startRecordingImpl(onData, onEnd)
  },
  stopRecording: () => {
    stopRecordingCalls++
  },
}))

const actualConnection = await import(
  `../voice/stt/connection.js?real=${Date.now()}`
)
mock.module('../voice/stt/connection.js', () => ({
  ...actualConnection,
  getActiveModelId: () => 'moonshine-tiny',
  warmActiveModel: async () => {},
  connectLocalStt: (callbacks: PendingConnect['callbacks']) => {
    connectCalls++
    return new Promise<FakeConnection | null>(resolve => {
      pendingConnects.push({ callbacks, resolve })
    })
  },
}))

const { VoiceProvider } = await import('../context/voice.js')
const { useVoice } = await import('./useVoice.js')

type Bridge = {
  current: ReturnType<typeof useVoice> | null
  errors: string[]
}

function Harness({
  enabled,
  bridge,
}: {
  enabled: boolean
  bridge: Bridge
}): null {
  const voice = useVoice({
    onTranscript: () => {},
    onError: message => {
      bridge.errors.push(message)
    },
    enabled,
    focusMode: false,
  })
  bridge.current = voice
  return null
}

async function waitFor(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 3000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

type InkRoot = Awaited<ReturnType<typeof createRoot>>

async function mountHarness(
  bridge: Bridge,
): Promise<{ root: InkRoot; setEnabled: (enabled: boolean) => void }> {
  const stdout = new PassThrough()
  ;(stdout as unknown as { columns: number }).columns = 100
  const root = await createRoot({
    stdout: stdout as unknown as NodeJS.WriteStream,
    patchConsole: false,
  })
  const render = (enabled: boolean): void => {
    root.render(
      <VoiceProvider>
        <Harness enabled={enabled} bridge={bridge} />
      </VoiceProvider>,
    )
  }
  render(true)
  // Wait for the lazy voice module import effect.
  await waitFor(() => bridge.current !== null, 'harness render')
  await new Promise(resolve => setTimeout(resolve, 10))
  return { root, setEnabled: render }
}

function resetMocks(): void {
  availabilityImpl = async () => ({ available: true, reason: null })
  micAuthImpl = async () => 'authorized'
  micPermissionImpl = async () => true
  startRecordingImpl = async () => true
  stopRecordingCalls = 0
  startRecordingCalls = 0
  pendingConnects = []
  connectCalls = 0
}

let activeRoot: InkRoot | null = null

afterEach(() => {
  activeRoot?.unmount()
  activeRoot = null
})

afterAll(() => {
  // mock.restore() does NOT undo mock.module() — re-register the real modules
  // so the stubs cannot bleed into later test files in the same process.
  mock.module('../services/voice.js', () => ({ ...actualVoiceService }))
  mock.module('../voice/stt/connection.js', () => ({ ...actualConnection }))
  mock.restore()
  if (originalConfigDir === undefined) delete process.env.GAKR_CONFIG_DIR
  else process.env.GAKR_CONFIG_DIR = originalConfigDir
  rmSync(sandbox, { recursive: true, force: true })
})

async function startHarness(): Promise<{
  root: InkRoot
  setEnabled: (enabled: boolean) => void
  bridge: Bridge
}> {
  resetMocks()
  const bridge: Bridge = { current: null, errors: [] }
  const { root, setEnabled } = await mountHarness(bridge)
  activeRoot = root
  return { root, setEnabled, bridge }
}

describe('useVoice startup lifecycle', () => {
  test('disabling during availability checking cancels startup', async () => {
    const availability = deferred<{ available: boolean; reason: null }>()
    const { setEnabled, bridge } = await startHarness()
    availabilityImpl = () => availability.promise
    bridge.current!.toggleListening()
    await waitFor(() => startRecordingCalls === 0 && bridge.current!.state === 'recording', 'recording state')

    setEnabled(false)
    await waitFor(() => bridge.current!.state === 'idle', 'idle after disable')
    availability.resolve({ available: true, reason: null })
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(startRecordingCalls).toBe(0)
    expect(stopRecordingCalls).toBeGreaterThanOrEqual(1)
    expect(bridge.current!.state).toBe('idle')
  })

  test('disabling during permission checking cancels startup', async () => {
    let availabilityCalls = 0
    const auth = deferred<'authorized'>()
    const { setEnabled, bridge } = await startHarness()
    availabilityImpl = async () => {
      availabilityCalls++
      return { available: true, reason: null }
    }
    micAuthImpl = () => auth.promise
    bridge.current!.toggleListening()
    await waitFor(() => availabilityCalls === 1, 'availability check')

    setEnabled(false)
    await waitFor(() => bridge.current!.state === 'idle', 'idle after disable')
    auth.resolve('authorized')
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(startRecordingCalls).toBe(0)
    expect(bridge.current!.state).toBe('idle')
  })

  test('disabling during native recording startup releases the microphone', async () => {
    const nativeStart = deferred<boolean>()
    const { setEnabled, bridge } = await startHarness()
    startRecordingImpl = () => nativeStart.promise
    bridge.current!.toggleListening()
    await waitFor(() => startRecordingCalls === 1, 'native recording start')

    setEnabled(false)
    await waitFor(() => bridge.current!.state === 'idle', 'idle after disable')
    const stopsBeforeResolve = stopRecordingCalls
    nativeStart.resolve(true)
    await waitFor(() => stopRecordingCalls > stopsBeforeResolve, 'stop after start resolves')

    expect(connectCalls).toBe(0)
    expect(stopRecordingCalls).toBeGreaterThanOrEqual(2)
    expect(bridge.current!.state).toBe('idle')
  })

  test('stopping before native startup finishes releases the microphone and never connects', async () => {
    const nativeStart = deferred<boolean>()
    const { bridge } = await startHarness()
    startRecordingImpl = () => nativeStart.promise
    bridge.current!.toggleListening()
    await waitFor(() => startRecordingCalls === 1, 'native recording start')

    // Stop while startRecording() is still pending: finishRecording runs
    // before pendingConnectRef exists.
    bridge.current!.toggleListening()
    await waitFor(() => bridge.current!.state === 'idle', 'idle after stop')
    const stopsBeforeResolve = stopRecordingCalls
    nativeStart.resolve(true)
    await waitFor(() => stopRecordingCalls > stopsBeforeResolve, 'stop after start resolves')

    expect(connectCalls).toBe(0)
    expect(stopRecordingCalls).toBeGreaterThanOrEqual(2)
    expect(bridge.current!.state).toBe('idle')
  })

  test('disabling during STT connection startup closes the late connection', async () => {
    const { setEnabled, bridge } = await startHarness()
    bridge.current!.toggleListening()
    await waitFor(() => pendingConnects.length === 1, 'connect start')

    setEnabled(false)
    await waitFor(() => bridge.current!.state === 'idle', 'idle after disable')
    const conn = fakeConnection()
    const pending = pendingConnects[0]!
    pending.callbacks.onReady(conn)
    pending.resolve(conn)
    await waitFor(() => conn.closed, 'late connection closed')

    expect(connectCalls).toBe(1)
    expect(bridge.current!.state).toBe('idle')
  })

  test('rapid disable/enable ignores old session callbacks', async () => {
    const { setEnabled, bridge } = await startHarness()
    bridge.current!.toggleListening()
    await waitFor(() => pendingConnects.length === 1 && bridge.current!.state === 'recording', 'first connect')

    setEnabled(false)
    await waitFor(() => bridge.current!.state === 'idle', 'idle after disable')
    setEnabled(true)
    await waitFor(() => bridge.current !== null, 're-enabled render')
    await new Promise(resolve => setTimeout(resolve, 10))
    bridge.current!.toggleListening()
    await waitFor(() => pendingConnects.length === 2, 'second connect')

    const oldConn = fakeConnection()
    const oldPending = pendingConnects[0]!
    oldPending.callbacks.onReady(oldConn)
    oldPending.resolve(oldConn)
    await waitFor(() => oldConn.closed, 'old connection closed')
    expect(bridge.current!.state).toBe('recording')

    const newConn = fakeConnection()
    const newPending = pendingConnects[1]!
    newPending.callbacks.onReady(newConn)
    newPending.resolve(newConn)
    await waitFor(() => !newConn.closed, 'new connection ready')
    expect(bridge.current!.state).toBe('recording')

    bridge.current!.toggleListening()
    await waitFor(() => bridge.current!.state === 'idle', 'idle after stop')
    expect(newConn.finalized).toBe(true)
    expect(newConn.closed).toBe(true)
  })

  test('stop is idempotent while a session is processing', async () => {
    const { bridge } = await startHarness()
    const finalize = deferred<'final'>()
    bridge.current!.toggleListening()
    await waitFor(() => pendingConnects.length === 1, 'connect start')
    const conn = fakeConnection()
    conn.finalize = () => {
      conn.finalized = true
      return finalize.promise
    }
    const pending = pendingConnects[0]!
    pending.callbacks.onReady(conn)
    pending.resolve(conn)
    await waitFor(() => bridge.current!.state === 'recording', 'recording')

    bridge.current!.toggleListening()
    await waitFor(() => bridge.current!.state === 'processing', 'processing')
    // Calling toggleListening during processing must not start a second finalize.
    bridge.current!.toggleListening()
    finalize.resolve('final')
    await waitFor(() => bridge.current!.state === 'idle', 'idle')
    expect(conn.finalized).toBe(true)
    expect(connectCalls).toBe(1)
  })
})
