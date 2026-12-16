import { logForDebugging } from '../../utils/debug.js'
import { getActiveModelIdFromSettings } from './settings.js'
import { getSttModel, installBlockReason } from './catalog.js'
import { createEngine, warmEngine } from './engine.js'
import { isModelInstalled } from './store.js'
import { SttSession } from './session.js'
import type { VoiceStreamCallbacks, VoiceStreamConnection } from './types.js'

export const NO_MODEL_MESSAGE =
  'No STT model is enabled. Open /voice → STT and enable a model to use voice input.'

export function getActiveModelId(): string | null {
  return getActiveModelIdFromSettings()
}

/**
 * Loads the active model's engine in the background so the first hold-to-talk
 * keypress does not wait several seconds for the ONNX pipeline to start.
 */
export async function warmActiveModel(): Promise<void> {
  const activeId = getActiveModelId()
  if (!activeId) return
  const model = getSttModel(activeId)
  if (!model) return
  if (installBlockReason(model)) return
  if (!(await isModelInstalled(model))) return
  await warmEngine(model)
}

/**
 * Local replacement for the removed cloud STT client. Same callback and
 * connection contract, so `useVoice` keeps its session and generation logic.
 */
export async function connectLocalStt(
  callbacks: VoiceStreamCallbacks,
): Promise<VoiceStreamConnection | null> {
  const activeId = getActiveModelId()
  if (!activeId) {
    callbacks.onError(NO_MODEL_MESSAGE, { fatal: true })
    return null
  }
  const model = getSttModel(activeId)
  if (!model) {
    callbacks.onError(
      `The enabled STT model (${activeId}) is no longer available. Open /voice → STT to choose another.`,
      { fatal: true },
    )
    return null
  }
  const blocked = installBlockReason(model)
  if (blocked) {
    callbacks.onError(`${model.displayName} cannot be used: ${blocked}`, {
      fatal: true,
    })
    return null
  }

  if (!(await isModelInstalled(model))) {
    callbacks.onError(
      `${model.displayName} is not downloaded yet. Open /voice → STT and download it first.`,
      { fatal: true },
    )
    return null
  }

  let session: SttSession | null = null
  const started = Date.now()
  try {
    logForDebugging(`[voice] starting local STT (${model.displayName})`)
    const engine = await createEngine(model)
    session = new SttSession(model, engine, callbacks)
    session.start()
    logForDebugging(
      `[voice] local STT session ready in ${Date.now() - started}ms (${model.displayName})`,
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logForDebugging(`[voice] local STT start failed: ${message}`)
    callbacks.onError(`Could not start ${model.displayName}: ${message}`, {
      fatal: true,
    })
    return null
  }

  const active = session
  const connection: VoiceStreamConnection = {
    send: chunk => active.push(chunk),
    finalize: () => active.finalize(),
    close: () => active.close(),
    isConnected: () => true,
  }
  callbacks.onReady(connection)
  return connection
}
