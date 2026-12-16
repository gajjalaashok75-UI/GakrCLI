import { describe, expect, test } from 'bun:test'
import type { SttEngine } from './engine.js'
import { SttSession, commonPrefix } from './session.js'
import type { SttModelDescriptor, VoiceStreamCallbacks } from './types.js'

const model: SttModelDescriptor = {
  id: 'moonshine-tiny',
  displayName: 'Moonshine Tiny',
  family: 'Moonshine',
  params: '~26M',
  downloadMb: 26,
  license: 'MIT',
  licenseNote: 'test',
  languages: ['English'],
  autoLanguageDetect: false,
  speed: 'Very fast',
  accuracy: 'Good accuracy',
  streaming: 'poll-redecode',
  profile: { intervalMs: 5, minAudioMs: 1, skipAgreement: true },
  engineId: 'moonshine-onnx',
  engineStatus: 'implemented',
  repo: 'test/repo',
  revision: 'main',
  recommended: true,
  status: 'available',
  description: 'test',
}

/** 200 ms of a 440 Hz tone at 16 kHz, PCM16. */
function toneBuffer(ms: number): Buffer {
  const samples = Math.floor((16000 * ms) / 1000)
  const buf = Buffer.alloc(samples * 2)
  for (let i = 0; i < samples; i++) {
    const value = Math.round(0.3 * 32767 * Math.sin((2 * Math.PI * 440 * i) / 16000))
    buf.writeInt16LE(value, i * 2)
  }
  return buf
}

function silenceBuffer(ms: number): Buffer {
  return Buffer.alloc(Math.floor((16000 * ms) / 1000) * 2)
}

function makeCallbacks(): {
  callbacks: VoiceStreamCallbacks
  interims: string[]
  finals: string[]
  errors: string[]
} {
  const interims: string[] = []
  const finals: string[] = []
  const errors: string[] = []
  return {
    interims,
    finals,
    errors,
    callbacks: {
      onTranscript: (text, isFinal) => {
        if (isFinal) finals.push(text)
        else interims.push(text)
      },
      onError: message => errors.push(message),
      onClose: () => {},
      onReady: () => {},
    },
  }
}

function fakeEngine(outputs: string[]): SttEngine {
  let call = 0
  return {
    id: 'fake',
    async transcribe() {
      const text = outputs[Math.min(call, outputs.length - 1)] ?? ''
      call++
      return text
    },
    async dispose() {},
  }
}

const sleep = (ms: number): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, ms))

describe('commonPrefix', () => {
  test('returns the shared prefix', () => {
    expect(commonPrefix('hello world', 'hello there')).toBe('hello ')
    expect(commonPrefix('abc', 'abc')).toBe('abc')
    expect(commonPrefix('abc', '')).toBe('')
  })
})

describe('SttSession streaming', () => {
  test('emits partial text before finalize', async () => {
    const { callbacks, interims, finals } = makeCallbacks()
    const session = new SttSession(
      model,
      fakeEngine(['hello', 'hello world']),
      callbacks,
    )
    session.start()
    session.push(toneBuffer(200))
    await sleep(30)
    expect(interims.length).toBeGreaterThan(0)
    expect(finals).toHaveLength(0)
    session.close()
  })

  test('partial text grows and never shrinks', async () => {
    const { callbacks, interims } = makeCallbacks()
    const session = new SttSession(
      model,
      fakeEngine(['hel', 'hello', 'hello wor', 'hello world']),
      callbacks,
    )
    session.start()
    session.push(toneBuffer(100))
    await sleep(15)
    session.push(toneBuffer(100))
    await sleep(40)
    const lengths = interims.map(t => t.length)
    expect(lengths.length).toBeGreaterThan(1)
    for (let i = 1; i < lengths.length; i++) {
      expect(lengths[i]!).toBeGreaterThanOrEqual(lengths[i - 1]!)
    }
    session.close()
  })

  test('identical consecutive partials are not re-emitted', async () => {
    const { callbacks, interims } = makeCallbacks()
    const session = new SttSession(
      model,
      fakeEngine(['same text', 'same text', 'same text']),
      callbacks,
    )
    session.start()
    session.push(toneBuffer(100))
    await sleep(40)
    expect(interims).toEqual(['same text'])
    session.close()
  })

  test('finalize emits a final transcript', async () => {
    const { callbacks, finals } = makeCallbacks()
    const session = new SttSession(model, fakeEngine(['hi', 'hi there']), callbacks)
    session.start()
    session.push(toneBuffer(200))
    await sleep(10)
    const source = await session.finalize()
    expect(source).toBe('final')
    expect(finals).toEqual(['hi there'])
  })

  test('silence produces a no-speech error instead of a transcript', async () => {
    const { callbacks, finals, errors } = makeCallbacks()
    const session = new SttSession(model, fakeEngine(['']), callbacks)
    session.start()
    session.push(silenceBuffer(200))
    const source = await session.finalize()
    expect(source).toBe('timeout')
    expect(finals).toHaveLength(0)
    expect(errors).toContain('No speech detected.')
  })

  test('close stops further emissions', async () => {
    const { callbacks, interims } = makeCallbacks()
    const session = new SttSession(model, fakeEngine(['hello']), callbacks)
    session.start()
    session.push(toneBuffer(100))
    session.close()
    const before = interims.length
    await sleep(30)
    expect(interims.length).toBe(before)
  })

  test('engine failures surface as an error, not a transcript', async () => {
    const { callbacks, interims, errors } = makeCallbacks()
    const failing: SttEngine = {
      id: 'failing',
      async transcribe() {
        throw new Error('boom')
      },
      async dispose() {},
    }
    const session = new SttSession(model, failing, callbacks)
    session.start()
    session.push(toneBuffer(100))
    await sleep(30)
    expect(interims).toHaveLength(0)
    expect(errors.some(e => e.includes('boom'))).toBe(true)
    session.close()
  })
})
