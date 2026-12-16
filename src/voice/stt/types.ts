/**
 * Shared types for local speech-to-text.
 *
 * The connection/callback shapes mirror the interface `useVoice` already
 * consumes, so the hook keeps its session/generation logic untouched.
 */

export type SttModelId =
  | 'moonshine-tiny'
  | 'moonshine-base'
  | 'parakeet-tdt-0.6b-v2'
  | 'parakeet-tdt-0.6b-v3'
  | 'nemotron-3.5-asr-streaming'

export type SttEngineId =
  | 'moonshine-onnx'
  | 'parakeet-tdt-onnx'
  | 'nemotron-rnnt-onnx'

/** How incremental text is produced for a model. */
export type SttStreamingMode =
  /** Re-run inference over the growing segment at a fixed cadence. */
  | 'poll-redecode'
  /** Encoder keeps state between chunks (transducer). */
  | 'stateful-chunk'
  /** The export itself consumes fixed-size chunks with cache state. */
  | 'native-chunked'

export type SttStreamingProfile = {
  intervalMs: number
  minAudioMs: number
  /** true: emit each pass directly (stable models). false: LocalAgreement-2. */
  skipAgreement: boolean
}

export type SttEngineStatus = 'implemented' | 'pending'

export type SttModelStatus = 'available' | 'blocked'

export type SttModelDescriptor = {
  id: SttModelId
  displayName: string
  family: string
  params: string
  /** Approximate download size shown in the catalog, in MB. */
  downloadMb: number
  license: string
  licenseNote: string
  languages: string[]
  languageNote?: string
  autoLanguageDetect: boolean
  speed: string
  accuracy: string
  streaming: SttStreamingMode
  profile: SttStreamingProfile
  engineId: SttEngineId
  engineStatus: SttEngineStatus
  repo: string
  revision: string
  recommended: boolean
  status: SttModelStatus
  blockedReason?: string
  description: string
}

export type VoiceStreamCallbacks = {
  onTranscript: (text: string, isFinal: boolean) => void
  onError: (error: string, opts?: { fatal?: boolean }) => void
  onClose: () => void
  onReady: (connection: VoiceStreamConnection) => void
}

export type FinalizeSource = 'final' | 'aborted' | 'timeout' | 'closed'

export type VoiceStreamConnection = {
  send: (audioChunk: Buffer) => void
  finalize: () => Promise<FinalizeSource>
  close: () => void
  isConnected: () => boolean
}

/** Result of one inference pass. */
export type SttPassResult = {
  text: string
  /** True when the engine has emitted its final, committed transcript. */
  isFinal: boolean
}
