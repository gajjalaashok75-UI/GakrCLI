import { existsSync } from 'fs'
import { mkdir, open, readFile, rename, rm, writeFile } from 'fs/promises'
import { join } from 'path'
import {
  modelCacheDir,
  modelRepoDir,
  sttModelsRoot,
  voiceLocksRoot,
  voiceModelsRoot,
} from './paths.js'

export type ModelManifest = {
  modelId: string
  revision: string
  engineId: string
  installedAt: string
  sizeBytes: number
  files: { path: string; bytes: number }[]
}

const MANIFEST_FILE = 'manifest.json'

/** Everything needed to locate a model on disk. */
export type ModelRef = {
  id: string
  repo: string
  revision: string
}

export function manifestDir(model: ModelRef): string {
  return modelCacheDir(model.repo, model.revision)
}

export async function readManifest(
  model: ModelRef,
): Promise<ModelManifest | null> {
  try {
    const raw = await readFile(
      join(manifestDir(model), MANIFEST_FILE),
      'utf8',
    )
    const parsed = JSON.parse(raw) as ModelManifest
    // A manifest from a different model in the same directory is stale.
    return parsed?.modelId === model.id && parsed.revision === model.revision
      ? parsed
      : null
  } catch {
    return null
  }
}

export async function isModelInstalled(model: ModelRef): Promise<boolean> {
  return (await readManifest(model)) !== null
}

/** Manifest is written last, so a crash mid-download never looks installed. */
export async function writeManifest(
  dir: string,
  manifest: ModelManifest,
): Promise<void> {
  await mkdir(dir, { recursive: true })
  const tmp = join(dir, `.${MANIFEST_FILE}.tmp`)
  await writeFile(tmp, JSON.stringify(manifest, null, 2), 'utf8')
  await rename(tmp, join(dir, MANIFEST_FILE))
}

export async function removeModel(model: ModelRef): Promise<void> {
  await rm(modelRepoDir(model.repo), { recursive: true, force: true })
}

export async function ensureVoiceDirs(): Promise<void> {
  await mkdir(sttModelsRoot(), { recursive: true })
  await mkdir(voiceLocksRoot(), { recursive: true })
}

function lockPath(name: string): string {
  return join(voiceLocksRoot(), `${name}.lock`)
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Cross-process guard so two GakrCLI instances cannot install or delete the
 * same model concurrently. A lock whose pid is gone is treated as stale.
 */
export async function withModelLock<T>(
  name: string,
  fn: () => Promise<T>,
): Promise<T> {
  await mkdir(voiceLocksRoot(), { recursive: true })
  const path = lockPath(name)
  if (existsSync(path)) {
    const raw = await readFile(path, 'utf8').catch(() => '')
    const pid = Number.parseInt(raw.trim(), 10)
    if (Number.isFinite(pid) && pid > 0 && isPidAlive(pid) && pid !== process.pid) {
      throw new Error(
        `Another GakrCLI process (pid ${pid}) is already modifying ${name}.`,
      )
    }
  }
  const handle = await open(path, 'w')
  try {
    await handle.writeFile(String(process.pid))
    await handle.close()
    return await fn()
  } finally {
    await rm(path, { force: true })
  }
}

export function modelsRootExists(): boolean {
  return existsSync(voiceModelsRoot())
}
