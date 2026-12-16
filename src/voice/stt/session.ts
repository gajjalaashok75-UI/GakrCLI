import type { SttEngine } from './engine.js'
import { STT_SAMPLE_RATE } from './engine.js'
import type {
  FinalizeSource,
  SttModelDescriptor,
  VoiceStreamCallbacks,
} from './types.js'

/** Below this RMS a pass is treated as silence and not emitted. */
const SILENCE_RMS = 0.008

function pcm16ToFloat32(chunk: Buffer): Float32Array {
  const sampleCount = chunk.length >> 1
  const out = new Float32Array(sampleCount)
  for (let i = 0; i < sampleCount; i++) {
    out[i] = chunk.readInt16LE(i * 2) / 32768
  }
  return out
}

function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i]! * samples[i]!
  return Math.sqrt(sum / samples.length)
}

function concat(chunks: Float32Array[], total: number): Float32Array {
  const out = new Float32Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

/** Longest common prefix, used by LocalAgreement-2 for unstable models. */
export function commonPrefix(a: string, b: string): string {
  const max = Math.min(a.length, b.length)
  let i = 0
  while (i < max && a[i] === b[i]) i++
  return a.slice(0, i)
}

/**
 * One push-to-talk recording session.
 *
 * Audio is buffered in memory only, transcribed at the model's cadence while
 * the user speaks, and discarded when the session ends. Nothing is written
 * to disk and nothing is submitted to the agent.
 */
export class SttSession {
  private readonly chunks: Float32Array[] = []
  private totalSamples = 0
  private timer: ReturnType<typeof setInterval> | null = null
  private inFlight = false
  private closed = false
  private emitted = ''
  private previousPass = ''
  private hasSpeech = false

  constructor(
    private readonly model: SttModelDescriptor,
    private readonly engine: SttEngine,
    private readonly callbacks: VoiceStreamCallbacks,
  ) {}

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => {
      void this.runPass(false)
    }, this.model.profile.intervalMs)
    this.timer.unref?.()
  }

  push(chunk: Buffer): void {
    if (this.closed || chunk.length < 2) return
    const samples = pcm16ToFloat32(chunk)
    this.chunks.push(samples)
    this.totalSamples += samples.length
  }

  private bufferedMs(): number {
    return (this.totalSamples / STT_SAMPLE_RATE) * 1000
  }

  private async runPass(isFinal: boolean): Promise<void> {
    if (this.closed || this.inFlight) return
    if (!isFinal && this.bufferedMs() < this.model.profile.minAudioMs) return
    if (this.totalSamples === 0) return

    this.inFlight = true
    const snapshot = concat(this.chunks, this.totalSamples)
    try {
      if (rms(snapshot) >= SILENCE_RMS) {
        this.hasSpeech = true
      } else if (!isFinal) {
        return
      }
      const text = await this.engine.transcribe(snapshot)
      if (this.closed) return
      this.emit(text, isFinal)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.callbacks.onError(`Local transcription failed: ${message}`, {
        fatal: isFinal,
      })
    } finally {
      this.inFlight = false
    }
  }

  private emit(text: string, isFinal: boolean): void {
    if (isFinal) {
      if (text) this.callbacks.onTranscript(text, true)
      else if (!this.hasSpeech) this.callbacks.onError('No speech detected.')
      return
    }
    const next = this.model.profile.skipAgreement
      ? text
      : commonPrefix(this.previousPass, text).trimEnd()
    this.previousPass = text
    // Never shrink the visible transcript: that reads as flicker.
    if (next.length < this.emitted.length) return
    if (next === this.emitted) return
    this.emitted = next
    if (next) this.callbacks.onTranscript(next, false)
  }

  async finalize(): Promise<FinalizeSource> {
    if (this.closed) return 'closed'
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    const deadline = Date.now() + 15000
    while (this.inFlight && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    await this.runPass(true)
    this.closed = true
    await this.engine.dispose().catch(() => {})
    return this.hasSpeech ? 'final' : 'timeout'
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.chunks.length = 0
    this.totalSamples = 0
    void this.engine.dispose().catch(() => {})
  }
}
