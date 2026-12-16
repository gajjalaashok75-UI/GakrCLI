// React hook for hold-to-talk voice input using local on-device STT.
//
// Hold the keybinding to record; release to stop and submit.  Auto-repeat
// key events reset an internal timer — when no keypress arrives within
// RELEASE_TIMEOUT_MS the recording stops automatically.  Uses the native
// audio module (macOS) or SoX for recording and a local ONNX model for STT,
// so nothing leaves the machine.

import { useCallback, useEffect, useRef, useState } from 'react'
import { useSetVoiceState } from '../context/voice.js'
import { useTerminalFocus } from '../ink/hooks/use-terminal-focus.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../services/analytics/index.js'
import {
  connectLocalStt,
  getActiveModelId,
  warmActiveModel,
} from '../voice/stt/connection.js'
import type {
  FinalizeSource,
  VoiceStreamConnection,
} from '../voice/stt/types.js'
import { logForDebugging } from '../utils/debug.js'
import { toError } from '../utils/errors.js'
import { getSystemLocaleLanguage } from '../utils/intl.js'
import { logError } from '../utils/log.js'
import { getInitialSettings } from '../utils/settings/settings.js'

// ─── Language normalization ─────────────────────────────────────────────

const DEFAULT_STT_LANGUAGE = 'en'

// Maps language names (English and native) to BCP-47 codes. Keys must be
// lowercase. Only used to report which language the user asked for; the
// local models transcribe English. Unsupported values fall back to
// DEFAULT_STT_LANGUAGE.
const LANGUAGE_NAME_TO_CODE: Record<string, string> = {
  english: 'en',
  spanish: 'es',
  español: 'es',
  espanol: 'es',
  french: 'fr',
  français: 'fr',
  francais: 'fr',
  japanese: 'ja',
  日本語: 'ja',
  german: 'de',
  deutsch: 'de',
  portuguese: 'pt',
  português: 'pt',
  portugues: 'pt',
  italian: 'it',
  italiano: 'it',
  korean: 'ko',
  한국어: 'ko',
  hindi: 'hi',
  हिन्दी: 'hi',
  हिंदी: 'hi',
  indonesian: 'id',
  'bahasa indonesia': 'id',
  bahasa: 'id',
  russian: 'ru',
  русский: 'ru',
  polish: 'pl',
  polski: 'pl',
  turkish: 'tr',
  türkçe: 'tr',
  turkce: 'tr',
  dutch: 'nl',
  nederlands: 'nl',
  ukrainian: 'uk',
  українська: 'uk',
  greek: 'el',
  ελληνικά: 'el',
  czech: 'cs',
  čeština: 'cs',
  cestina: 'cs',
  danish: 'da',
  dansk: 'da',
  swedish: 'sv',
  svenska: 'sv',
  norwegian: 'no',
  norsk: 'no',
}

// Codes recognised by normalizeLanguageForSTT().
const SUPPORTED_LANGUAGE_CODES = new Set([
  'en',
  'es',
  'fr',
  'ja',
  'de',
  'pt',
  'it',
  'ko',
  'hi',
  'id',
  'ru',
  'pl',
  'tr',
  'nl',
  'uk',
  'el',
  'cs',
  'da',
  'sv',
  'no',
])

// Normalize a language preference string (from settings.language) to a
// BCP-47 code.  Returns the default language if the input cannot be
// resolved.  When the input is
// non-empty but unsupported, fellBackFrom is set to the original input so
// callers can surface a warning.
export function normalizeLanguageForSTT(language: string | undefined): {
  code: string
  fellBackFrom?: string
} {
  if (!language) return { code: DEFAULT_STT_LANGUAGE }
  const lower = language.toLowerCase().trim()
  if (!lower) return { code: DEFAULT_STT_LANGUAGE }
  if (SUPPORTED_LANGUAGE_CODES.has(lower)) return { code: lower }
  const fromName = LANGUAGE_NAME_TO_CODE[lower]
  if (fromName) return { code: fromName }
  const base = lower.split('-')[0]
  if (base && SUPPORTED_LANGUAGE_CODES.has(base)) return { code: base }
  return { code: DEFAULT_STT_LANGUAGE, fellBackFrom: language }
}

// Lazy-loaded voice module. We defer importing voice.ts (and its native
// audio-capture-napi dependency) until voice input is actually activated.
// On macOS, loading the native audio module can trigger a TCC microphone
// permission prompt — we must avoid that until voice input is actually enabled.
type VoiceModule = typeof import('../services/voice.js')
let voiceModule: VoiceModule | null = null

type VoiceState = 'idle' | 'recording' | 'processing'

type UseVoiceOptions = {
  onTranscript: (text: string) => void
  onError?: (message: string) => void
  enabled: boolean
  focusMode: boolean
}

type UseVoiceReturn = {
  state: VoiceState
  handleKeyEvent: (fallbackMs?: number) => void
  toggleListening: () => void
}

// Gap (ms) between auto-repeat key events that signals key release.
// Terminal auto-repeat typically fires every 30-80ms; 200ms comfortably
// covers jitter while still feeling responsive.
const RELEASE_TIMEOUT_MS = 200

// Grace period after the release timeout before actually stopping. A
// transcription pass can block the event loop for longer than the release
// timeout; key-repeat events then wait in the input queue. This extra tick
// lets them arrive and reset the timer before the recording stops while the
// key is still held.
const RELEASE_GRACE_MS = 80

// Fallback (ms) to arm the release timer if no auto-repeat is seen.
// macOS default key repeat delay is ~500ms; 600ms gives headroom.
// If the user tapped and released before auto-repeat started, this
// ensures the release timer gets armed and recording stops.
//
// For modifier-combo first-press activation (handleKeyEvent called at
// t=0, before any auto-repeat), callers should pass FIRST_PRESS_FALLBACK_MS
// instead — the gap to the next keypress is the OS initial repeat *delay*
// (up to ~2s on macOS with slider at "Long"), not the repeat *rate*.
const REPEAT_FALLBACK_MS = 600
export const FIRST_PRESS_FALLBACK_MS = 2000

// How long (ms) to keep a focus-mode session alive without any speech
// before tearing it down. Re-arms on
// the next focus cycle (blur → refocus).
const FOCUS_SILENCE_TIMEOUT_MS = 5_000

// Number of bars shown in the recording waveform visualizer.
const AUDIO_LEVEL_BARS = 16

// Compute RMS amplitude from a 16-bit signed PCM buffer and return a
// normalized 0-1 value. A sqrt curve spreads quieter levels across more
// of the visual range so the waveform uses the full set of block heights.
export function computeLevel(chunk: Buffer): number {
  const samples = chunk.length >> 1 // 16-bit = 2 bytes per sample
  if (samples === 0) return 0
  let sumSq = 0
  for (let i = 0; i < chunk.length - 1; i += 2) {
    // Read 16-bit signed little-endian
    const sample = ((chunk[i]! | (chunk[i + 1]! << 8)) << 16) >> 16
    sumSq += sample * sample
  }
  const rms = Math.sqrt(sumSq / samples)
  const normalized = Math.min(rms / 2000, 1)
  return Math.sqrt(normalized)
}

export function useVoice({
  onTranscript,
  onError,
  enabled,
  focusMode,
}: UseVoiceOptions): UseVoiceReturn {
  const [state, setState] = useState<VoiceState>('idle')
  const stateRef = useRef<VoiceState>('idle')
  const connectionRef = useRef<VoiceStreamConnection | null>(null)
  const accumulatedRef = useRef('')
  const onTranscriptRef = useRef(onTranscript)
  const onErrorRef = useRef(onError)
  const cleanupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // True once we've seen a second keypress (auto-repeat) while recording.
  // The OS key repeat delay (~500ms on macOS) means the first keypress is
  // solo — arming the release timer before auto-repeat starts would cause
  // a false release.
  const seenRepeatRef = useRef(false)
  const repeatFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  )
  // True when the current recording session was started by terminal focus
  // (not by a keypress). Focus-driven sessions end on blur, not key release.
  const focusTriggeredRef = useRef(false)
  // True for a footer-toggled listening session. It has no release timeout and
  // ignores hold-key repeat logic; it stops only when toggled off.
  const toggleActiveRef = useRef(false)
  // Timer that tears down the session after prolonged silence in focus mode.
  const focusSilenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  )
  // Set when a focus-mode session is torn down due to silence. Prevents
  // the focus effect from immediately restarting. Cleared on blur so the
  // next focus cycle re-arms recording.
  const silenceTimedOutRef = useRef(false)
  const recordingStartRef = useRef(0)
  // Incremented on each startRecordingSession(). Callbacks capture their
  // generation and bail if a newer session has started — prevents a zombie
  // slow-loading session from overwriting connectionRef mid-way through the
  // next session.
  const sessionGenRef = useRef(0)
  // True if the early-error retry fired during this session.
  // Tracked for the tengu_voice_recording_completed analytics event.
  const retryUsedRef = useRef(false)
  // Bumped when the early-error retry is scheduled. Captured per
  // attemptConnect — onError swallows stale-gen events (conn 1's
  // trailing close-error) but surfaces current-gen ones (conn 2's
  // genuine failure). Same shape as sessionGenRef, one level down.
  const attemptGenRef = useRef(0)
  // Running total of chars flushed in focus mode (each final transcript is
  // injected immediately and accumulatedRef reset). Added to transcriptChars
  // in the completed event so focus-mode sessions don't false-positive as
  // silent-drops (transcriptChars=0 despite successful transcription).
  const focusFlushedCharsRef = useRef(0)
  // True if at least one audio chunk with non-trivial signal was received.
  // Used to distinguish "microphone is silent/inaccessible" from "speech not detected".
  const hasAudioSignalRef = useRef(false)
  // True once onReady fired for the current session. Unlike connectionRef
  // (which cleanup() nulls), this survives effect-order races where Effect 3
  // cleanup runs before Effect 2's finishRecording() — e.g. /voice toggled
  // off mid-recording in focus mode. Used for the wsConnected analytics
  // dimension and error-message branching. Reset in startRecordingSession.
  const everConnectedRef = useRef(false)
  const audioLevelsRef = useRef<number[]>([])
  // Set while a connection is still loading; finishRecording waits for it so
  // a quick release does not discard the buffered audio with a false error.
  const pendingConnectRef = useRef<Promise<VoiceStreamConnection | null> | null>(
    null,
  )
  const awaitingConnectRef = useRef(false)
  // Incremented whenever a recording start is cancelled (stop/disable/new
  // session). Async startup steps compare this token with the value they
  // captured and bail out if a stop or newer session superseded them.
  const startupTokenRef = useRef(0)
  // Throttle audio-level state updates (100 chunks/s would flood React).
  const lastLevelUpdateRef = useRef(0)
  const isFocused = useTerminalFocus()
  const setVoiceState = useSetVoiceState()

  // Keep callback refs current without triggering re-renders
  onTranscriptRef.current = onTranscript
  onErrorRef.current = onError

  function updateState(newState: VoiceState): void {
    stateRef.current = newState
    setState(newState)
    setVoiceState(prev => {
      if (prev.voiceState === newState) return prev
      return { ...prev, voiceState: newState }
    })
  }

  const cleanup = useCallback((): void => {
    // Stale any in-flight session (main connection isStale(), replay
    // isStale(), finishRecording continuation). Without this, disabling
    // voice during the replay window lets the stale replay start a session,
    // accumulate transcript, and inject it after voice was torn down.
    sessionGenRef.current++
    if (cleanupTimerRef.current) {
      clearTimeout(cleanupTimerRef.current)
      cleanupTimerRef.current = null
    }
    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current)
      releaseTimerRef.current = null
    }
    if (repeatFallbackTimerRef.current) {
      clearTimeout(repeatFallbackTimerRef.current)
      repeatFallbackTimerRef.current = null
    }
    if (focusSilenceTimerRef.current) {
      clearTimeout(focusSilenceTimerRef.current)
      focusSilenceTimerRef.current = null
    }
    silenceTimedOutRef.current = false
    toggleActiveRef.current = false
    awaitingConnectRef.current = false
    pendingConnectRef.current = null
    startupTokenRef.current++
    voiceModule?.stopRecording()
    if (connectionRef.current) {
      connectionRef.current.close()
      connectionRef.current = null
    }
    accumulatedRef.current = ''
    audioLevelsRef.current = []
    setVoiceState(prev => {
      if (prev.voiceInterimTranscript === '' && !prev.voiceAudioLevels.length)
        return prev
      return { ...prev, voiceInterimTranscript: '', voiceAudioLevels: [] }
    })
  }, [setVoiceState])

  // Arm a release check that yields once before stopping so queued
  // key-repeat events can cancel it.
  function armReleaseStop(): void {
    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current)
    }
    releaseTimerRef.current = setTimeout(() => {
      releaseTimerRef.current = setTimeout(() => {
        releaseTimerRef.current = null
        if (stateRef.current === 'recording') {
          finishRecording()
        }
      }, RELEASE_GRACE_MS)
    }, RELEASE_TIMEOUT_MS)
  }

  function finishRecording(): void {
    // Idempotent: repeated stop/blur/toggle events must not start two
    // finalize passes or overwrite a newer session's state.
    if (stateRef.current !== 'recording') return
    logForDebugging(
      '[voice] finishRecording: stopping recording, transitioning to processing',
    )
    // Cancel any async startup step that is still running for this session.
    startupTokenRef.current++
    // Session ending — stale any in-flight attempt so its late onError
    // (conn 2 responding after user released key) doesn't double-fire on
    // top of the "check network" message below.
    attemptGenRef.current++
    // Capture focusTriggered BEFORE clearing it — needed as an event dimension
    // so BigQuery can filter out passive focus-mode auto-recordings (user focused
    // terminal without speaking → ambient noise sets hadAudioSignal=true → false
    // silent-drop signature). focusFlushedCharsRef fixes transcriptChars accuracy
    // for sessions WITH speech; focusTriggered enables filtering sessions WITHOUT.
    const focusTriggered = focusTriggeredRef.current
    focusTriggeredRef.current = false
    toggleActiveRef.current = false
    updateState('processing')
    voiceModule?.stopRecording()
    // Capture duration BEFORE the finalize round-trip so that the
    // wait time is not included (otherwise a quick tap looks like > 2s).
    // All ref-backed values are captured here, BEFORE the async boundary —
    // a keypress during the finalize wait can start a new session and reset
    // these refs (e.g. focusFlushedCharsRef = 0 in startRecordingSession),
    // reproducing the silent-drop false-positive this ref exists to prevent.
    const recordingDurationMs = Date.now() - recordingStartRef.current
    const hadAudioSignal = hasAudioSignalRef.current
    const retried = retryUsedRef.current
    const focusFlushedChars = focusFlushedCharsRef.current
    // Capture generation BEFORE the .then() — if a new session starts during
    // the finalize wait, sessionGenRef has already advanced by the time the
    // continuation runs, so capturing inside the .then() would yield the new
    // session's gen and every staleness check would be a no-op.
    const myGen = sessionGenRef.current
    const isStale = () => sessionGenRef.current !== myGen
    logForDebugging('[voice] Recording stopped')

    // Finalize and wait for the last decode before reading the
    // accumulated transcript.  The session promotes any unreported
    // interim text to final, so we must wait for it to settle.
    const pendingConnect = pendingConnectRef.current
    const finalizePromise: Promise<FinalizeSource | undefined> = (async () => {
      let conn = connectionRef.current
      if (!conn && pendingConnect) {
        // The engine may still be loading when the key is released. Wait for
        // it briefly and then finalize the buffered audio.
        awaitingConnectRef.current = true
        let timer: ReturnType<typeof setTimeout> | null = null
        try {
          const timeout = new Promise<null>(resolve => {
            timer = setTimeout(() => resolve(null), 15000)
          })
          const settled = await Promise.race([pendingConnect, timeout])
          conn = connectionRef.current ?? settled
        } catch {
          conn = connectionRef.current
        } finally {
          if (timer) clearTimeout(timer)
          awaitingConnectRef.current = false
        }
        if (isStale()) return undefined
      }
      if (!conn) return undefined
      return conn.finalize()
    })()

    void finalizePromise
      .then(async finalizeSource => {
        if (isStale()) return
        // Read after the finalize wait: onReady may fire while processing
        // when the user stops before the model has finished loading.
        const wsConnected = everConnectedRef.current

        const text = accumulatedRef.current.trim()
        logForDebugging(
          `[voice] Final transcript assembled (${String(text.length)} chars): "${text.slice(0, 200)}"`,
        )

        // Tracks silent-drop rate: transcriptChars=0 + hadAudioSignal=true
        // + recordingDurationMs>2000 = the bug backend PR #287008 fixes.
        // focusFlushedCharsRef makes transcriptChars accurate for focus mode
        // (where each final is injected immediately and accumulatedRef reset).
        //
        // NOTE: this fires only on the finishRecording() path. The onError
        // fallthrough and !conn (session never started) paths bypass this → don't compute
        // COUNT(completed)/COUNT(started) as a success rate; the silent-drop
        // denominator (completed events only) is internally consistent.
        logEvent('tengu_voice_recording_completed', {
          transcriptChars: text.length + focusFlushedChars,
          recordingDurationMs,
          hadAudioSignal,
          retried,
          wsConnected,
          focusTriggered,
        })

        if (connectionRef.current) {
          connectionRef.current.close()
          connectionRef.current = null
        }

        if (text) {
          logForDebugging(
            `[voice] Injecting transcript (${String(text.length)} chars)`,
          )
          onTranscriptRef.current(text)
        } else if (focusFlushedChars === 0 && recordingDurationMs > 2000) {
          // Only warn about empty transcript if nothing was flushed in focus
          // mode either, and recording was > 2s (short recordings = accidental
          // taps → silently return to idle).
          if (!wsConnected) {
            // Never became ready → audio never reached a model. Not a
            // transcription failure; usually a model load that did not finish.
            onErrorRef.current?.(
              'Voice input could not start. Check that the STT model is downloaded, then try again.',
            )
          } else if (!hadAudioSignal) {
            // Distinguish silent mic (capture issue) from speech not recognized.
            onErrorRef.current?.(
              'No audio detected from microphone. Check that the correct input device is selected and that GakrCLI has microphone access.',
            )
          } else {
            onErrorRef.current?.('No speech detected.')
          }
        }

        accumulatedRef.current = ''
        setVoiceState(prev => {
          if (prev.voiceInterimTranscript === '') return prev
          return { ...prev, voiceInterimTranscript: '' }
        })
        updateState('idle')
      })
      .catch(err => {
        logError(toError(err))
        if (!isStale()) updateState('idle')
      })
  }

  // When voice is enabled, lazy-import voice.ts so checkRecordingAvailability
  // et al. are ready when the user presses the voice key. Do NOT preload the
  // native module — require('audio-capture.node') is a synchronous dlopen of
  // CoreAudio/AudioUnit that blocks the event loop for ~1s (warm) to ~8s
  // (cold coreaudiod). setImmediate doesn't help: it yields one tick, then the
  // dlopen still blocks. The first voice keypress pays the dlopen cost instead.
  useEffect(() => {
    if (enabled && !voiceModule) {
      void import('../services/voice.js').then(mod => {
        voiceModule = mod
      })
    }
  }, [enabled])

  // Warm the active model's engine shortly after voice is enabled so the
  // first keypress connects quickly instead of blocking on model load.
  useEffect(() => {
    if (!enabled) return
    const timer = setTimeout(() => {
      void warmActiveModel().catch(err => {
        logForDebugging(
          `[voice] STT warm-up failed: ${err instanceof Error ? err.message : String(err)}`,
        )
      })
    }, 1500)
    return () => clearTimeout(timer)
  }, [enabled])

  // ── Focus silence timer ────────────────────────────────────────────
  // Arms (or resets) a timer that tears down the focus-mode session
  // after FOCUS_SILENCE_TIMEOUT_MS of no speech. Called when a session
  // starts and after each flushed transcript.
  function armFocusSilenceTimer(): void {
    if (focusSilenceTimerRef.current) {
      clearTimeout(focusSilenceTimerRef.current)
    }
    focusSilenceTimerRef.current = setTimeout(
      (
        focusSilenceTimerRef,
        stateRef,
        focusTriggeredRef,
        silenceTimedOutRef,
        finishRecording,
      ) => {
        focusSilenceTimerRef.current = null
        if (stateRef.current === 'recording' && focusTriggeredRef.current) {
          logForDebugging(
            '[voice] Focus silence timeout — tearing down session',
          )
          silenceTimedOutRef.current = true
          finishRecording()
        }
      },
      FOCUS_SILENCE_TIMEOUT_MS,
      focusSilenceTimerRef,
      stateRef,
      focusTriggeredRef,
      silenceTimedOutRef,
      finishRecording,
    )
  }

  // ── Focus-driven recording ──────────────────────────────────────────
  // In focus mode, start recording when the terminal gains focus and
  // stop when it loses focus. This enables a "multi-clauding army"
  // workflow where voice input follows window focus.
  useEffect(() => {
    if (!enabled || !focusMode) {
      // Focus mode was disabled while a focus-driven recording was active —
      // stop the recording so it doesn't linger until the silence timer fires.
      if (focusTriggeredRef.current && stateRef.current === 'recording') {
        logForDebugging(
          '[voice] Focus mode disabled during recording, finishing',
        )
        finishRecording()
      }
      return
    }
    let cancelled = false
    if (
      isFocused &&
      stateRef.current === 'idle' &&
      !silenceTimedOutRef.current
    ) {
      const beginFocusRecording = (): void => {
        // Re-check conditions — state or enabled/focusMode may have changed
        // during the await (effect cleanup sets cancelled).
        if (
          cancelled ||
          stateRef.current !== 'idle' ||
          silenceTimedOutRef.current
        )
          return
        logForDebugging('[voice] Focus gained, starting recording session')
        focusTriggeredRef.current = true
        void startRecordingSession()
        armFocusSilenceTimer()
      }
      if (voiceModule) {
        beginFocusRecording()
      } else {
        // Voice module is loading (async import resolves from cache as a
        // microtask). Wait for it before starting the recording session.
        void import('../services/voice.js').then(mod => {
          voiceModule = mod
          beginFocusRecording()
        })
      }
    } else if (!isFocused) {
      // Clear the silence timeout flag on blur so the next focus
      // cycle re-arms recording.
      silenceTimedOutRef.current = false
      if (stateRef.current === 'recording') {
        logForDebugging('[voice] Focus lost, finishing recording')
        finishRecording()
      }
    }
    return () => {
      cancelled = true
    }
  }, [enabled, focusMode, isFocused])

  // ── Start a new recording session (local STT + audio) ──
  async function startRecordingSession(toggleActive = false): Promise<void> {
    if (!voiceModule) {
      onErrorRef.current?.(
        'Voice module not loaded yet. Try again in a moment.',
      )
      return
    }

    // Transition to 'recording' synchronously, BEFORE any await. Callers
    // read state synchronously right after `void startRecordingSession()`:
    // - useVoiceIntegration.tsx space-hold guard reads voiceState from the
    //   store immediately — if it sees 'idle' it clears isSpaceHoldActiveRef
    //   and space auto-repeat leaks into the text input (100% repro)
    // - handleKeyEvent's `currentState === 'idle'` re-entry check below
    // If an await runs first, both see stale 'idle'. See PR #20873 review.
    updateState('recording')
    recordingStartRef.current = Date.now()
    accumulatedRef.current = ''
    toggleActiveRef.current = toggleActive
    seenRepeatRef.current = false
    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current)
      releaseTimerRef.current = null
    }
    if (repeatFallbackTimerRef.current) {
      clearTimeout(repeatFallbackTimerRef.current)
      repeatFallbackTimerRef.current = null
    }
    hasAudioSignalRef.current = false
    retryUsedRef.current = false
    focusFlushedCharsRef.current = 0
    everConnectedRef.current = false
    pendingConnectRef.current = null
    awaitingConnectRef.current = false
    lastLevelUpdateRef.current = 0
    const myGen = ++sessionGenRef.current
    const myStartup = ++startupTokenRef.current
    const isStartupStale = (): boolean => {
      const stale =
        sessionGenRef.current !== myGen || startupTokenRef.current !== myStartup
      if (stale) {
        logForDebugging(
          `[voice] discarding stale recording startup (session ${myGen}->${sessionGenRef.current}, startup ${myStartup}->${startupTokenRef.current})`,
        )
      }
      return stale
    }

    // ── Pre-check: can we actually record audio? ──────────────
    const availability = await voiceModule.checkRecordingAvailability()
    if (isStartupStale()) return
    if (!availability.available) {
      logForDebugging(
        `[voice] Recording not available: ${availability.reason ?? 'unknown'}`,
      )
      onErrorRef.current?.(
        availability.reason ?? 'Audio recording is not available.',
      )
      cleanup()
      updateState('idle')
      return
    }

    // ── Pre-check: microphone permission ──────────────────────
    // 'denied'/'restricted' can never succeed, so fail with guidance instead
    // of starting a capture that silently yields silence. 'not-determined'
    // (macOS TCC) is prompted here, while the key is still held.
    const authorization = await voiceModule.getMicrophoneAuthorization()
    if (isStartupStale()) return
    if (authorization === 'denied' || authorization === 'restricted') {
      onErrorRef.current?.(
        'Microphone access is blocked. Enable it in your system privacy settings, then hold Space again.',
      )
      cleanup()
      updateState('idle')
      setVoiceState(prev => ({
        ...prev,
        voiceError: 'Microphone access denied',
      }))
      return
    }
    if (authorization === 'not-determined') {
      const granted = await voiceModule.requestMicrophonePermission()
      if (isStartupStale()) return
      if (!granted) {
        onErrorRef.current?.(
          'Microphone permission was not granted. Voice input needs microphone access.',
        )
        cleanup()
        updateState('idle')
        return
      }
    }

    logForDebugging('[voice] Starting recording session, local STT')
    // Clear any previous error
    setVoiceState(prev => {
      if (!prev.voiceError) return prev
      return { ...prev, voiceError: null }
    })

    // Buffer audio chunks while the model loads. Once the connection
    // is ready (onReady fires), buffered chunks are flushed and subsequent
    // chunks are sent directly.
    const audioBuffer: Buffer[] = []

    // Start recording immediately — audio is buffered until the model is
    // ready, so the first words are not lost to load latency.
    logForDebugging(
      '[voice] startRecording: buffering audio while the model loads',
    )
    audioLevelsRef.current = []
    const started = await voiceModule.startRecording(
      (chunk: Buffer) => {
        if (connectionRef.current) {
          connectionRef.current.send(chunk)
        } else {
          audioBuffer.push(chunk)
        }
        // Update audio level histogram for the recording visualizer
        const level = computeLevel(chunk)
        if (!hasAudioSignalRef.current && level > 0.01) {
          hasAudioSignalRef.current = true
        }
        const levels = audioLevelsRef.current
        if (levels.length >= AUDIO_LEVEL_BARS) {
          levels.shift()
        }
        levels.push(level)
        const now = Date.now()
        if (now - lastLevelUpdateRef.current >= 50) {
          lastLevelUpdateRef.current = now
          // Copy the array so React sees a new reference
          const snapshot = [...levels]
          audioLevelsRef.current = snapshot
          setVoiceState(prev => ({ ...prev, voiceAudioLevels: snapshot }))
        }
      },
      () => {
        // External end (e.g. device error) - treat as stop
        if (stateRef.current === 'recording') {
          finishRecording()
        }
      },
      { silenceDetection: false },
    )

    if (isStartupStale()) {
      // Stop/disable happened while native recording was starting. Release
      // the microphone unless a newer session now owns it.
      audioBuffer.length = 0
      if (started && stateRef.current !== 'recording') {
        voiceModule.stopRecording()
      }
      return
    }

    if (!started) {
      const after = await voiceModule.getMicrophoneAuthorization()
      logError(
        new Error(`[voice] Recording failed to start (mic: ${after})`),
      )
      onErrorRef.current?.(
        after === 'denied' || after === 'restricted'
          ? 'Microphone access is blocked. Enable it in your system privacy settings.'
          : 'Failed to start audio capture. Check that an input device is connected and that GakrCLI has microphone access.',
      )
      cleanup()
      updateState('idle')
      setVoiceState(prev => ({
        ...prev,
        voiceError: 'Recording failed — no audio tool found',
      }))
      return
    }

    const rawLanguage = getInitialSettings().language
    const stt = normalizeLanguageForSTT(rawLanguage)
    logEvent('tengu_voice_recording_started', {
      focusTriggered: focusTriggeredRef.current,
      sttLanguage:
        stt.code as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      sttLanguageIsDefault: !rawLanguage?.trim(),
      sttLanguageFellBack: stt.fellBackFrom !== undefined,
      // ISO 639 subtag from Intl (bounded set, never user text). undefined if
      // Intl failed — omitted from the payload, no retry cost (cached).
      systemLocaleLanguage:
        getSystemLocaleLanguage() as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })

    // Retry once if the session errors before delivering any transcript —
    // the usual cause is a model file that was still being written by a
    // concurrent install. Audio captured during the retry window routes to
    // audioBuffer (via the connectionRef.current null check in the recording
    // callback above) and is flushed by the second onReady.
    let sawTranscript = false

    // Connect the local STT session in parallel with audio recording.
    // Bail from callbacks if a newer session has started. Prevents a
    // slow-loading abandoned session (e.g. user released and pressed again)
    // from firing onReady/onError into the new session and corrupting its
    // connectionRef / triggering a bogus retry.
    const isStale = () => sessionGenRef.current !== myGen

    const attemptConnect = (): void => {
      const myAttemptGen = attemptGenRef.current
      let reportedConnectError = false
      const connectPromise = connectLocalStt(
        {
          onTranscript: (text: string, isFinal: boolean) => {
            if (isStale()) return
            sawTranscript = true
            logForDebugging(
              `[voice] onTranscript: isFinal=${String(isFinal)} text="${text}"`,
            )
            if (isFinal && text.trim()) {
              if (focusTriggeredRef.current) {
                // Focus mode: flush each final transcript immediately and
                // keep recording. This gives continuous transcription while
                // the terminal is focused.
                logForDebugging(
                  `[voice] Focus mode: flushing final transcript immediately: "${text.trim()}"`,
                )
                onTranscriptRef.current(text.trim())
                focusFlushedCharsRef.current += text.trim().length
                setVoiceState(prev => {
                  if (prev.voiceInterimTranscript === '') return prev
                  return { ...prev, voiceInterimTranscript: '' }
                })
                accumulatedRef.current = ''
                // User is actively speaking — reset the silence timer.
                armFocusSilenceTimer()
              } else {
                // Hold-to-talk: accumulate final transcripts separated by spaces
                if (accumulatedRef.current) {
                  accumulatedRef.current += ' '
                }
                accumulatedRef.current += text.trim()
                logForDebugging(
                  `[voice] Accumulated final transcript: "${accumulatedRef.current}"`,
                )
                // Clear interim since final supersedes it
                setVoiceState(prev => {
                  const preview = accumulatedRef.current
                  if (prev.voiceInterimTranscript === preview) return prev
                  return { ...prev, voiceInterimTranscript: preview }
                })
              }
            } else if (!isFinal) {
              // Active interim speech resets the focus silence timer.
              // Nova 3 disables auto-finalize so isFinal is never true
              // mid-stream — without this, the 5s timer fires during
              // active speech and tears down the session.
              if (focusTriggeredRef.current) {
                armFocusSilenceTimer()
              }
              // Show accumulated finals + current interim as live preview
              const interim = text.trim()
              const preview = accumulatedRef.current
                ? accumulatedRef.current + (interim ? ' ' + interim : '')
                : interim
              setVoiceState(prev => {
                if (prev.voiceInterimTranscript === preview) return prev
                return { ...prev, voiceInterimTranscript: preview }
              })
            }
          },
          onError: (error: string, opts?: { fatal?: boolean }) => {
            if (isStale()) {
              logForDebugging(
                `[voice] ignoring onError from stale session: ${error}`,
              )
              return
            }
            // Swallow errors from superseded attempts. Covers the previous
            // attempt's trailing error after a retry is scheduled, and the
            // current attempt's close event after its error already surfaced
            // below (gen bumped at surface).
            if (attemptGenRef.current !== myAttemptGen) {
              logForDebugging(
                `[voice] ignoring stale onError from superseded attempt: ${error}`,
              )
              return
            }
            // Early-failure retry: an error before any transcript usually
            // means the model was not fully loaded or a file was mid-write.
            // Clear connectionRef so audio re-buffers, back off, reconnect.
            // Skip if the user has already released the key (state left
            // 'recording') — no point retrying a session they've ended.
            // Fatal errors (no model enabled, model not downloaded) repeat
            // identically, so fall through and surface the message.
            if (
              !opts?.fatal &&
              !sawTranscript &&
              stateRef.current === 'recording'
            ) {
              if (!retryUsedRef.current) {
                retryUsedRef.current = true
                logForDebugging(
                  `[voice] early STT error (pre-transcript), retrying once: ${error}`,
                )
                logEvent('tengu_voice_early_retry', {})
                connectionRef.current = null
                attemptGenRef.current++
                setTimeout(
                  (stateRef, attemptConnect) => {
                    if (stateRef.current === 'recording') {
                      attemptConnect()
                    }
                  },
                  250,
                  stateRef,
                  attemptConnect,
                )
                return
              }
            }
            // Surfacing — bump gen so this attempt's trailing close error
            // is swallowed above.
            reportedConnectError = true
            attemptGenRef.current++
            logError(new Error(`[voice] STT error: ${error}`))
            onErrorRef.current?.(`Voice input error: ${error}`)
            // Clear the audio buffer on error to avoid memory leaks
            audioBuffer.length = 0
            focusTriggeredRef.current = false
            cleanup()
            updateState('idle')
          },
          onClose: () => {
            // no-op; lifecycle handled by cleanup()
          },
          onReady: conn => {
            // Proceed while recording, or while finishRecording is waiting
            // for this connection after an early key release. A late-ready
            // session from an abandoned attempt is still rejected.
            if (
              isStale() ||
              (stateRef.current !== 'recording' && !awaitingConnectRef.current)
            ) {
              conn.close()
              return
            }

            // The session is ready — assign connectionRef so subsequent
            // audio callbacks feed it directly instead of buffering.
            connectionRef.current = conn
            everConnectedRef.current = true

            // Flush all audio chunks that were buffered while the model
            // loaded. onReady fires only after the engine is usable, so the
            // session will not drop them.
            //
            // Coalesce into ~1s slices rather than one push per chunk —
            // fewer, larger pushes keep the resampler off the hot path.
            const SLICE_TARGET_BYTES = 32_000 // ~1s at 16kHz/16-bit/mono
            if (audioBuffer.length > 0) {
              let totalBytes = 0
              for (const c of audioBuffer) totalBytes += c.length
              const slices: Buffer[][] = [[]]
              let sliceBytes = 0
              for (const chunk of audioBuffer) {
                if (
                  sliceBytes > 0 &&
                  sliceBytes + chunk.length > SLICE_TARGET_BYTES
                ) {
                  slices.push([])
                  sliceBytes = 0
                }
                slices[slices.length - 1]!.push(chunk)
                sliceBytes += chunk.length
              }
              logForDebugging(
                `[voice] onReady: flushing ${String(audioBuffer.length)} buffered chunks (${String(totalBytes)} bytes) as ${String(slices.length)} coalesced frame(s)`,
              )
              for (const slice of slices) {
                conn.send(Buffer.concat(slice))
              }
            }
            audioBuffer.length = 0

            // Reset the release timer now that the session is ready.
            // Only arm it if auto-repeat has been seen — otherwise the OS
            // key repeat delay (~500ms) hasn't elapsed yet and the timer
            // would fire prematurely.
            if (releaseTimerRef.current) {
              clearTimeout(releaseTimerRef.current)
            }
            if (seenRepeatRef.current && stateRef.current === 'recording') {
              armReleaseStop()
            }
          },
        },
      )
      pendingConnectRef.current = connectPromise
      void connectPromise
        .then(conn => {
          if (isStale()) {
            conn?.close()
            return
          }
          if (!conn) {
            // connectLocalStt already reported the specific reason (no model,
            // unknown model, not downloaded, engine failure) through onError.
            logForDebugging('[voice] Local STT session did not start')
            if (!reportedConnectError) {
              onErrorRef.current?.(
                'Voice input is not ready. Open /voice → STT to enable a model.',
              )
            }
            // Clear the audio buffer on failure
            audioBuffer.length = 0
            cleanup()
            updateState('idle')
            return
          }

          // Safety check: if the user released the key before the local session
          // resolved (and finishRecording is not waiting for it), close it.
          if (
            stateRef.current !== 'recording' &&
            !awaitingConnectRef.current
          ) {
            audioBuffer.length = 0
            conn.close()
            return
          }
        })
        .catch(err => {
          if (isStale()) return
          logError(toError(err))
          onErrorRef.current?.(
            `Voice input error: ${err instanceof Error ? err.message : String(err)}`,
          )
          audioBuffer.length = 0
          cleanup()
          updateState('idle')
        })
    }

    attemptConnect()
  }

  // ── Hold-to-talk handler ────────────────────────────────────────────
  // Called on every keypress (including terminal auto-repeats while
  // the key is held).  A gap longer than RELEASE_TIMEOUT_MS between
  // events is interpreted as key release.
  //
  // Recording starts immediately on the first keypress to eliminate
  // startup delay.  The release timer is only armed after auto-repeat
  // is detected (to avoid false releases during the OS key repeat
  // delay of ~500ms on macOS).
  const handleKeyEvent = useCallback(
    (fallbackMs = REPEAT_FALLBACK_MS): void => {
      const sttAvailable = getActiveModelId() !== null
      if (!enabled || !sttAvailable) {
        return
      }

      // In focus mode, recording is driven by terminal focus, not keypresses.
      if (focusTriggeredRef.current) {
        // Active focus recording — ignore key events (session ends on blur).
        return
      }
      // Toggled listening stays on until the footer control turns it off.
      if (toggleActiveRef.current) {
        return
      }
      if (focusMode && silenceTimedOutRef.current) {
        // Focus session timed out due to silence — keypress re-arms it.
        logForDebugging(
          '[voice] Re-arming focus recording after silence timeout',
        )
        silenceTimedOutRef.current = false
        focusTriggeredRef.current = true
        void startRecordingSession()
        armFocusSilenceTimer()
        return
      }

      const currentState = stateRef.current

      // Ignore keypresses while processing
      if (currentState === 'processing') {
        return
      }

      if (currentState === 'idle') {
        logForDebugging(
          '[voice] handleKeyEvent: idle, starting recording session immediately',
        )
        const startPromise = startRecordingSession()
        const startGen = sessionGenRef.current
        // Arm the tap-release fallback only after the recording session has
        // started. Starting native audio capture blocks the event loop for
        // ~1s on Windows; an earlier timer would fire during that block and
        // end the recording before key repeats are processed.
        void startPromise.finally(() => {
          if (
            stateRef.current !== 'recording' ||
            sessionGenRef.current !== startGen ||
            seenRepeatRef.current ||
            repeatFallbackTimerRef.current
          ) {
            return
          }
          repeatFallbackTimerRef.current = setTimeout(
            (
              repeatFallbackTimerRef,
              stateRef,
              seenRepeatRef,
              releaseTimerRef,
              finishRecording,
            ) => {
              repeatFallbackTimerRef.current = null
              if (stateRef.current === 'recording' && !seenRepeatRef.current) {
                logForDebugging(
                  '[voice] No auto-repeat seen, arming release timer via fallback',
                )
                seenRepeatRef.current = true
                armReleaseStop()
              }
            },
            fallbackMs,
            repeatFallbackTimerRef,
            stateRef,
            seenRepeatRef,
            releaseTimerRef,
            finishRecording,
          )
        })
      } else if (currentState === 'recording') {
        // Second+ keypress while recording — auto-repeat has started.
        seenRepeatRef.current = true
        if (repeatFallbackTimerRef.current) {
          clearTimeout(repeatFallbackTimerRef.current)
          repeatFallbackTimerRef.current = null
        }
      }

      // Reset the release timer on every keypress (including auto-repeats)
      if (releaseTimerRef.current) {
        clearTimeout(releaseTimerRef.current)
      }

      // Only arm the release timer once auto-repeat has been seen.
      // The OS key repeat delay is ~500ms on macOS; without this gate
      // the 200ms timer fires before repeat starts, causing a false release.
      if (stateRef.current === 'recording' && seenRepeatRef.current) {
        armReleaseStop()
      }
    },
    [enabled, focusMode, cleanup],
  )

  // Toggle continuous listening from the footer Speak control.
  const toggleListening = useCallback((): void => {
    if (!enabled) return
    if (getActiveModelId() === null) {
      onErrorRef.current?.(
        'No STT model is enabled. Open /voice → STT and enable a model to use voice input.',
      )
      return
    }
    if (stateRef.current === 'idle') {
      void startRecordingSession(true)
    } else if (stateRef.current === 'recording' && toggleActiveRef.current) {
      finishRecording()
    }
  }, [enabled])

  // Cleanup only when disabled or unmounted - NOT on state changes
  useEffect(() => {
    if (!enabled && stateRef.current !== 'idle') {
      cleanup()
      updateState('idle')
    }
    return () => {
      cleanup()
    }
  }, [enabled, cleanup])

  return {
    state,
    handleKeyEvent,
    toggleListening,
  }
}
