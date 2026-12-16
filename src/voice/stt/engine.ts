import { logForDebugging } from '../../utils/debug.js'
import { sttModelsRoot } from './paths.js'
import { requireVoiceRuntime } from './runtime.js'
import type { SttModelDescriptor } from './types.js'

export const STT_SAMPLE_RATE = 16000

export type SttEngine = {
  readonly id: string
  /** Transcribes the whole buffered utterance; returns plain text. */
  transcribe: (samples: Float32Array) => Promise<string>
  dispose: () => Promise<void>
}

type AsrFn = (
  audio: Float32Array,
  options?: Record<string, unknown>,
) => Promise<{ text?: string } | { text?: string }[]>

type TransformersModule = {
  env: {
    cacheDir?: string
    allowRemoteModels?: boolean
    allowLocalModels?: boolean
  }
  pipeline: (
    task: string,
    model: string,
    options?: Record<string, unknown>,
  ) => Promise<unknown>
}

export type SttDownloadProgress = {
  loaded: number
  total: number
}

function createMoonshineEngine(
  model: SttModelDescriptor,
  onDownloadProgress?: (progress: SttDownloadProgress) => void,
): Promise<SttEngine> {
  logForDebugging('[voice] loading voice runtime module')
  const mod = requireVoiceRuntime() as TransformersModule
  logForDebugging('[voice] voice runtime module loaded')
  const cacheDir = sttModelsRoot()
  mod.env.cacheDir = cacheDir
  mod.env.allowRemoteModels = true
  mod.env.allowLocalModels = true
  logForDebugging(`[voice] creating STT pipeline (cacheDir=${cacheDir})`)
  return mod
    .pipeline('automatic-speech-recognition', model.repo, {
      dtype: 'q8',
      revision: model.revision,
      progress_callback: (p: {
        status?: string
        loaded?: number
        total?: number
      }) => {
        if (
          p.status === 'progress' &&
          typeof p.loaded === 'number' &&
          typeof p.total === 'number' &&
          p.total > 0
        ) {
          onDownloadProgress?.({ loaded: p.loaded, total: p.total })
        }
      },
    })
    .then(pipeline => {
      logForDebugging('[voice] STT pipeline resolved')
      const asr = pipeline as AsrFn
      return {
        id: model.engineId,
        async transcribe(samples: Float32Array): Promise<string> {
          const out = await asr(samples, { sampling_rate: STT_SAMPLE_RATE })
          const first = Array.isArray(out) ? out[0] : out
          return (first?.text ?? '').trim()
        },
        async dispose(): Promise<void> {
          // Cached and shared across sessions; keep the pipeline loaded.
        },
      }
    })
}

// One loaded pipeline per model. Loading takes several seconds, so a
// push-to-talk keypress must reuse the warm engine instead of reloading.
const engineCache = new Map<string, Promise<SttEngine>>()

function engineKey(model: SttModelDescriptor): string {
  return `${model.engineId}:${model.repo}:${model.revision}`
}

function getOrCreateMoonshineEngine(
  model: SttModelDescriptor,
  onDownloadProgress?: (progress: SttDownloadProgress) => void,
): Promise<SttEngine> {
  const key = engineKey(model)
  const cached = engineCache.get(key)
  if (cached) return cached
  const started = Date.now()
  logForDebugging(`[voice] loading STT engine ${key}`)
  const enginePromise = createMoonshineEngine(model, onDownloadProgress)
    .then(engine => {
      logForDebugging(
        `[voice] STT engine ready in ${Date.now() - started}ms (${key})`,
      )
      return engine
    })
    .catch(error => {
      engineCache.delete(key)
      throw error
    })
  engineCache.set(key, enginePromise)
  return enginePromise
}

export function clearEngineCache(): void {
  engineCache.clear()
}

export async function warmEngine(model: SttModelDescriptor): Promise<void> {
  if (model.engineId !== 'moonshine-onnx') return
  await getOrCreateMoonshineEngine(model)
}

export async function createEngine(
  model: SttModelDescriptor,
  onDownloadProgress?: (progress: SttDownloadProgress) => void,
): Promise<SttEngine> {
  switch (model.engineId) {
    case 'moonshine-onnx':
      return getOrCreateMoonshineEngine(model, onDownloadProgress)
    case 'parakeet-tdt-onnx':
    case 'nemotron-rnnt-onnx':
      throw new Error(
        `The ${model.family} inference engine is not implemented yet.`,
      )
    default: {
      const exhaustive: never = model.engineId
      throw new Error(`Unknown STT engine: ${String(exhaustive)}`)
    }
  }
}
