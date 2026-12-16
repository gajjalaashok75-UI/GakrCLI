import { randomUUID } from 'node:crypto'
import { existsSync } from 'fs'
import { mkdir, open, readFile, rename, rm, stat, utimes, writeFile } from 'fs/promises'
import { join } from 'path'
import { logForDebugging } from '../../utils/debug.js'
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

// A held lock refreshes its mtime on this cadence. A lock whose mtime is older
// than LOCK_STALE_MS is treated as stale even if its pid is still alive — that
// covers pid reuse after the original holder died without releasing the file.
const LOCK_HEARTBEAT_MS = 10_000
const LOCK_STALE_MS = 120_000

// Locks currently held by this process. Checked synchronously before any await
// so two concurrent in-process callers can never both acquire the file lock.
const inProcessLocks = new Set<string>()

/** Everything needed to locate a model on disk. */
export type ModelRef = {
  id: string
  repo: string
  revision: string
}

type LockRecord = {
  pid: number
  token: string
  createdAt: string
}

type LockSnapshot = {
  pid: number | null
  token: string | null
  mtimeMs: number
  valid: boolean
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

async function readLockSnapshot(path: string): Promise<LockSnapshot | null> {
  let raw: string
  let mtimeMs: number
  try {
    const [contents, info] = await Promise.all([
      readFile(path, 'utf8'),
      stat(path),
    ])
    raw = contents
    mtimeMs = info.mtimeMs
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }

  const trimmed = raw.trim()
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Partial<LockRecord>
      if (typeof parsed.pid === 'number' && Number.isFinite(parsed.pid)) {
        return {
          pid: parsed.pid,
          token: typeof parsed.token === 'string' ? parsed.token : null,
          mtimeMs,
          valid: true,
        }
      }
    } catch {
      // fall through to legacy/corrupt handling
    }
  }

  // Legacy lock format: the file contains only the owner pid.
  const legacyPid = Number.parseInt(trimmed, 10)
  if (Number.isFinite(legacyPid) && legacyPid > 0) {
    return { pid: legacyPid, token: null, mtimeMs, valid: true }
  }

  return { pid: null, token: null, mtimeMs, valid: false }
}

function isSnapshotStale(snapshot: LockSnapshot): boolean {
  if (!snapshot.valid || snapshot.pid === null) {
    // Give a writer that just created the file time to finish writing it.
    return Date.now() - snapshot.mtimeMs > LOCK_STALE_MS
  }
  // A lock naming this pid is stale here: any live operation in this process
  // is tracked in inProcessLocks, which was checked before reaching this path.
  // This also covers a stale lock left after pid reuse.
  if (snapshot.pid === process.pid) return true
  if (!isPidAlive(snapshot.pid)) return true
  return Date.now() - snapshot.mtimeMs > LOCK_STALE_MS
}

type FileLock = {
  token: string
  release: () => Promise<void>
}

async function tryCreateLock(path: string, token: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(path, 'wx')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
  try {
    const record: LockRecord = {
      pid: process.pid,
      token,
      createdAt: new Date().toISOString(),
    }
    await handle.writeFile(JSON.stringify(record), 'utf8')
    return true
  } catch (error) {
    await handle.close().catch(() => {})
    await rm(path, { force: true }).catch(() => {})
    throw error
  } finally {
    await handle.close().catch(() => {})
  }
}

async function removeStaleLock(
  path: string,
  observed: LockSnapshot,
): Promise<void> {
  // Move the stale file aside atomically. Verify the moved file still has the
  // token we inspected; if another process replaced the lock in between, put
  // it back instead of deleting a live owner's lock.
  const quarantine = `${path}.stale-${randomUUID()}`
  logForDebugging(
    `[voice] removing stale model lock ${path} (pid ${String(observed.pid ?? 'unknown')})`,
  )
  try {
    await rename(path, quarantine)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }

  const moved = await readLockSnapshot(quarantine).catch(() => null)
  if ((moved?.token ?? null) !== (observed.token ?? null)) {
    logForDebugging(`[voice] model lock changed while removing stale lock ${path}`)
    const current = await readLockSnapshot(path).catch(() => null)
    if (!current) {
      await rename(quarantine, path).catch(() => {})
    } else {
      await rm(quarantine, { force: true }).catch(() => {})
    }
    throw new Error('Another GakrCLI process acquired the model lock.')
  }
  await rm(quarantine, { force: true }).catch(() => {})
}

async function acquireFileLock(name: string): Promise<FileLock> {
  const path = lockPath(name)
  const token = randomUUID()

  for (let attempt = 0; attempt < 5; attempt++) {
    if (await tryCreateLock(path, token)) {
      logForDebugging(
        `[voice] acquired model lock ${name} (attempt ${attempt + 1}, pid ${process.pid})`,
      )
      const heartbeat = setInterval(() => {
        const now = new Date()
        void utimes(path, now, now).catch(() => {})
      }, LOCK_HEARTBEAT_MS)
      heartbeat.unref?.()

      return {
        token,
        async release(): Promise<void> {
          clearInterval(heartbeat)
          const snapshot = await readLockSnapshot(path).catch(() => null)
          // Never remove a lock that now belongs to another owner.
          if (!snapshot || snapshot.token !== token) {
            logForDebugging(
              `[voice] skipped model lock release for ${name}; lock owner changed`,
            )
            return
          }
          await rm(path, { force: true }).catch(() => {})
          logForDebugging(`[voice] released model lock ${name}`)
        },
      }
    }

    const snapshot = await readLockSnapshot(path)
    if (!snapshot) continue

    if (!isSnapshotStale(snapshot)) {
      logForDebugging(
        `[voice] model lock ${name} busy (pid ${String(snapshot.pid ?? 'unknown')}, attempt ${attempt + 1})`,
      )
      throw new Error(
        `Another GakrCLI process (pid ${String(snapshot.pid ?? 'unknown')}) is already modifying ${name}.`,
      )
    }

    await removeStaleLock(path, snapshot)
  }

  throw new Error(`Could not acquire the model lock for ${name}.`)
}

/**
 * Cross-process guard so two GakrCLI instances cannot install or delete the
 * same model concurrently. Creation uses O_EXCL, stale locks are detected by
 * pid liveness and a heartbeat mtime, and in-process calls are serialized by
 * an explicit held-name set so two callers in one process cannot both enter.
 */
export async function withModelLock<T>(
  name: string,
  fn: () => Promise<T>,
): Promise<T> {
  if (inProcessLocks.has(name)) {
    logForDebugging(`[voice] model lock ${name} already held in this process`)
    throw new Error(`Another GakrCLI operation is already modifying ${name}.`)
  }
  inProcessLocks.add(name)
  try {
    await mkdir(voiceLocksRoot(), { recursive: true })
    const lock = await acquireFileLock(name)
    try {
      return await fn()
    } finally {
      await lock.release()
    }
  } finally {
    inProcessLocks.delete(name)
  }
}

export function modelsRootExists(): boolean {
  return existsSync(voiceModelsRoot())
}
