import { readdir, stat } from 'fs/promises'
import { join } from 'path'
import { getSttModel, installBlockReason } from './catalog.js'
import { clearEngineCache, createEngine } from './engine.js'
import {
  isModelInstalled,
  manifestDir,
  removeModel,
  withModelLock,
  writeManifest,
} from './store.js'
import { ensureVoiceRuntime, isVoiceRuntimeInstalled } from './runtime.js'
import { logForDebugging } from '../../utils/debug.js'
import type { SttModelDescriptor } from './types.js'

export type InstallPhase = 'runtime' | 'model' | 'verify'

export type InstallProgress = {
  phase: InstallPhase
  message: string
}

export type InstallResult =
  | { ok: true; sizeBytes: number }
  | { ok: false; error: string }

async function directorySize(dir: string): Promise<number> {
  let total = 0
  const entries = await readdir(dir, { withFileTypes: true, recursive: true }).catch(
    () => [],
  )
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const full = join(entry.parentPath ?? dir, entry.name)
    const info = await stat(full).catch(() => null)
    if (info) total += info.size
  }
  return total
}

/**
 * Installs one model: runtime first (once), then the model artifacts.
 * The manifest is written last, so an interrupted install never looks
 * installed.
 */
export async function installModel(
  modelId: string,
  onProgress: (progress: InstallProgress) => void,
): Promise<InstallResult> {
  const model = getSttModel(modelId)
  if (!model) return { ok: false, error: `Unknown model: ${modelId}` }
  const blocked = installBlockReason(model)
  if (blocked) return { ok: false, error: blocked }

  logForDebugging(`[voice] install requested: ${modelId}`)
  try {
    return await withModelLock(modelId, async () => {
      try {
        if (!isVoiceRuntimeInstalled()) {
          onProgress({
            phase: 'runtime',
            message: 'Installing the local speech runtime (first download only)…',
          })
          const runtime = await ensureVoiceRuntime()
          if (!runtime.installed) {
            logForDebugging(
              `[voice] runtime install failed: ${runtime.error ?? 'unknown error'}`,
            )
            return {
              ok: false,
              error: `Runtime install failed: ${runtime.error ?? 'unknown error'}`,
            }
          }
        }

        onProgress({
          phase: 'model',
          message: `Downloading ${model.displayName}…`,
        })
        const engine = await createEngine(model, progress => {
          onProgress({
            phase: 'model',
            message: `Downloading ${model.displayName}… ${(progress.loaded / 1e6).toFixed(1)} / ${(progress.total / 1e6).toFixed(1)} MB`,
          })
        })
        await engine.dispose()

        onProgress({ phase: 'verify', message: 'Verifying installed files…' })
        const dir = manifestDir(model)
        const sizeBytes = await directorySize(dir)
        if (sizeBytes === 0) {
          return {
            ok: false,
            error: `${model.displayName} reported success but no files were found in ${dir}.`,
          }
        }
        await writeManifest(dir, {
          modelId: model.id,
          revision: model.revision,
          engineId: model.engineId,
          installedAt: new Date().toISOString(),
          sizeBytes,
          files: [],
        })
        logForDebugging(
          `[voice] install succeeded: ${modelId} (${sizeBytes} bytes)`,
        )
        return { ok: true, sizeBytes }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        logForDebugging(`[voice] install failed: ${modelId}: ${message}`)
        return { ok: false, error: message }
      }
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logForDebugging(`[voice] install failed before start: ${modelId}: ${message}`)
    return { ok: false, error: message }
  }
}

export async function deleteModel(
  model: SttModelDescriptor,
): Promise<InstallResult> {
  logForDebugging(`[voice] delete requested: ${model.id}`)
  try {
    return await withModelLock(model.id, async () => {
      clearEngineCache()
      await removeModel(model)
      logForDebugging(`[voice] delete succeeded: ${model.id}`)
      return { ok: true, sizeBytes: 0 }
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logForDebugging(`[voice] delete failed: ${model.id}: ${message}`)
    return { ok: false, error: message }
  }
}

export async function isInstalled(model: SttModelDescriptor): Promise<boolean> {
  return isModelInstalled(model)
}
