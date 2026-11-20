import {
  link,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rmdir,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import {
  closeSync,
  constants as fsConstants,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { getGakrCLIConfigHomeDir } from '../utils/envUtils.js'
import {
  getProcessCommand,
  getProcessCommandAsync,
  isProcessRunning,
} from '../utils/genericProcessUtils.js'
import { jsonParse, jsonStringify } from '../utils/slowOperations.js'
import {
  backgroundProcessMarkerToken,
  isValidBackgroundProcessMarker,
} from './bgRouting.js'

export type BackgroundSessionStatus =
  | 'running'
  | 'unknown'
  | 'exited'
  | 'failed'
  | 'stale'
  | 'killed'

export type BackgroundSession = {
  id: string
  name?: string
  /** Optional session-kind label, surfaced by the autonomy status view. */
  kind?: string
  pid: number
  cwd: string
  status: BackgroundSessionStatus
  provider?: string
  model?: string
  sessionId: string
  processMarker?: string
  startedAt: string
  updatedAt: string
  command: string[]
  stdoutLogPath: string
  stderrLogPath: string
  finishedAt?: string
  exitCode?: number
  signal?: string
  terminalReason?: BackgroundSessionTerminalReason
}

export type BackgroundSessionTerminalReason =
  | 'exit_code'
  | 'signal'
  | 'explicit_kill'

type BackgroundSessionTerminalFact = {
  version: 1
  id: string
  pid: number
  status: 'exited' | 'failed' | 'killed'
  finishedAt: string
  terminalReason: BackgroundSessionTerminalReason
  exitCode?: number
  signal?: string
}

export type BackgroundSessionNaturalTermination =
  | { exitCode: number; signal?: never }
  | { exitCode?: never; signal: string }

export type CreateBackgroundSessionInput = {
  id: string
  name?: string
  pid: number
  cwd: string
  command: string[]
  provider?: string
  model?: string
  sessionId: string
  processMarker?: string
  now?: Date
  stdoutLogPath?: string
  stderrLogPath?: string
  logFilesPrecreated?: boolean
}

type BackgroundSessionNameReservation = {
  name: string
  id: string
  creatorPid?: number
  createdAt?: string
}

const TERMINAL_STATUSES = new Set<BackgroundSessionStatus>([
  'exited',
  'failed',
  'stale',
  'killed',
])
const ALL_STATUSES = new Set<BackgroundSessionStatus>([
  'running',
  'unknown',
  ...TERMINAL_STATUSES,
])
const SAFE_ID_RE = /^[A-Za-z0-9._-]+$/
const SAFE_SIGNAL_RE = /^SIG[A-Z0-9]{1,24}$/
let backgroundSessionsRootForTesting: string | undefined

export function _setBackgroundSessionsRootForTesting(
  root: string | undefined,
): void {
  backgroundSessionsRootForTesting = root?.normalize('NFC')
}

function getBackgroundSessionsRoot(): string {
  if (backgroundSessionsRootForTesting) {
    return backgroundSessionsRootForTesting
  }
  return join(getGakrCLIConfigHomeDir(), 'bg-sessions')
}

function getBackgroundSessionMetadataDir(): string {
  return join(getBackgroundSessionsRoot(), 'sessions')
}

function getBackgroundSessionLogsDir(): string {
  return join(getBackgroundSessionsRoot(), 'logs')
}

function getBackgroundSessionNamesDir(): string {
  return join(getBackgroundSessionsRoot(), 'names')
}

function getBackgroundSessionTerminalDir(): string {
  return join(getBackgroundSessionsRoot(), 'terminal')
}

function metadataPathForId(id: string): string {
  assertSafeId(id)
  return join(getBackgroundSessionMetadataDir(), `${id}.json`)
}

function nameReservationPathForName(name: string): string {
  const digest = createHash('sha256').update(name).digest('hex')
  return join(getBackgroundSessionNamesDir(), `${digest}.json`)
}

function terminalFactPathForId(
  id: string,
  kind: 'natural' | 'killed',
): string {
  assertSafeId(id)
  return join(getBackgroundSessionTerminalDir(), `${id}.${kind}.json`)
}

function assertSafeId(id: string): void {
  if (!SAFE_ID_RE.test(id)) {
    throw new Error(`Invalid background session id: ${id}`)
  }
}

function isErrno(error: unknown, code: string): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    'code' in error &&
    error.code === code
  )
}

function iso(now: Date | undefined): string {
  return (now ?? new Date()).toISOString()
}

export function getBackgroundSessionLogPaths(id: string): {
  stdoutLogPath: string
  stderrLogPath: string
} {
  assertSafeId(id)
  const logsDir = getBackgroundSessionLogsDir()
  return {
    stdoutLogPath: join(logsDir, `${id}.out.log`),
    stderrLogPath: join(logsDir, `${id}.err.log`),
  }
}

export async function ensureBackgroundSessionDirs(): Promise<void> {
  await mkdir(getBackgroundSessionMetadataDir(), {
    recursive: true,
    mode: 0o700,
  })
  await mkdir(getBackgroundSessionLogsDir(), { recursive: true, mode: 0o700 })
  await mkdir(getBackgroundSessionNamesDir(), { recursive: true, mode: 0o700 })
  await mkdir(getBackgroundSessionTerminalDir(), {
    recursive: true,
    mode: 0o700,
  })
}

async function writeSession(session: BackgroundSession): Promise<void> {
  await ensureBackgroundSessionDirs()
  const target = metadataPathForId(session.id)
  const tmp = join(
    getBackgroundSessionMetadataDir(),
    `${session.id}.${process.pid}.${randomUUID()}.tmp`,
  )
  try {
    await writeFile(tmp, jsonStringify(session), { flag: 'wx' })
    await rename(tmp, target)
    if (session.name && isTerminalBackgroundSession(session)) {
      await releaseNameReservation(session.name, session.id)
    }
  } catch (error) {
    await unlink(tmp).catch(() => {})
    throw error
  }
}

async function writeNewSession(session: BackgroundSession): Promise<void> {
  await ensureBackgroundSessionDirs()
  try {
    await writeFile(metadataPathForId(session.id), jsonStringify(session), {
      flag: 'wx',
    })
  } catch (error) {
    if (isErrno(error, 'EEXIST')) {
      throw new Error(`Background session id "${session.id}" already exists`)
    }
    throw error
  }
}

async function readSessionFile(path: string): Promise<BackgroundSession | null> {
  try {
    const parsed = jsonParse(await readFile(path, 'utf8'))
    return isBackgroundSession(parsed, basename(path, '.json')) ? parsed : null
  } catch {
    return null
  }
}

function readSessionFileSync(path: string): BackgroundSession | null {
  try {
    const parsed = jsonParse(readFileSync(path, 'utf8'))
    return isBackgroundSession(parsed, basename(path, '.json')) ? parsed : null
  } catch {
    return null
  }
}

async function readNameReservation(
  path: string,
): Promise<BackgroundSessionNameReservation | null> {
  try {
    const parsed = jsonParse(await readFile(path, 'utf8'))
    const candidate = parsed as Partial<BackgroundSessionNameReservation>
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof candidate.name === 'string' &&
      typeof candidate.id === 'string' &&
      SAFE_ID_RE.test(candidate.id) &&
      (candidate.creatorPid === undefined ||
        (typeof candidate.creatorPid === 'number' &&
          Number.isInteger(candidate.creatorPid) &&
          candidate.creatorPid > 1)) &&
      (candidate.createdAt === undefined ||
        typeof candidate.createdAt === 'string')
    ) {
      return parsed as BackgroundSessionNameReservation
    }
  } catch {
    // Malformed reservations are treated as recoverable orphans below.
  }
  return null
}

async function releaseNameReservation(
  name: string,
  id: string,
): Promise<void> {
  const path = nameReservationPathForName(name)
  const existing = await readNameReservation(path)
  if (existing?.id !== id) return
  await unlink(path).catch(() => {})
}

function releaseNameReservationSync(name: string, id: string): void {
  const path = nameReservationPathForName(name)
  try {
    const parsed = jsonParse(
      readFileSync(path, 'utf8'),
    ) as Partial<BackgroundSessionNameReservation>
    if (parsed?.id === id) unlinkSync(path)
  } catch {
    // Effective terminal-state reads recover stale reservations later.
  }
}

async function unlinkStaleNameReservation(path: string): Promise<void> {
  try {
    await unlink(path)
  } catch (error) {
    if (!isErrno(error, 'ENOENT')) throw error
  }
}

async function releaseStaleNameReservation(
  name: string,
  id: string,
): Promise<void> {
  const path = nameReservationPathForName(name)
  const existing = await readNameReservation(path)
  if (existing?.id !== id) return
  await unlinkStaleNameReservation(path)
}

async function isLiveNameReservation(
  name: string,
  reservation: BackgroundSessionNameReservation | null,
): Promise<boolean> {
  if (!reservation) return false
  if (reservation.name !== name) return false

  const owner = await readSessionFile(metadataPathForId(reservation.id))
  if (owner) {
    const effectiveOwner = await applyAuthoritativeTerminalFacts(owner)
    return (
      effectiveOwner.name === name &&
      !isTerminalBackgroundSession(effectiveOwner)
    )
  }

  return (
    typeof reservation.creatorPid === 'number' &&
    isProcessRunning(reservation.creatorPid)
  )
}

async function reserveBackgroundSessionName(
  name: string,
  id: string,
): Promise<() => Promise<void>> {
  const path = nameReservationPathForName(name)
  const reservation = jsonStringify({
    name,
    id,
    creatorPid: process.pid,
    createdAt: iso(undefined),
  })

  while (true) {
    try {
      await writeFile(path, reservation, { flag: 'wx' })
      return () => releaseNameReservation(name, id)
    } catch (error) {
      if (!isErrno(error, 'EEXIST')) throw error

      const existing = await readNameReservation(path)
      if (!(await isLiveNameReservation(name, existing))) {
        if (existing) {
          await releaseStaleNameReservation(name, existing.id)
        } else {
          await unlinkStaleNameReservation(path)
        }
        continue
      }

      const suffix =
        existing && existing.name === name ? ` (${existing.id})` : ''
      throw new Error(
        `Background session name "${name}" already exists${suffix}`,
      )
    }
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function isSafeExitCode(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
  )
}

function isSafeSignal(value: unknown): value is string {
  return typeof value === 'string' && SAFE_SIGNAL_RE.test(value)
}

function isTerminalReason(
  value: unknown,
): value is BackgroundSessionTerminalReason {
  return (
    value === 'exit_code' || value === 'signal' || value === 'explicit_kill'
  )
}

function isBackgroundSession(
  value: unknown,
  expectedId: string,
): value is BackgroundSession {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<BackgroundSession>

  return (
    typeof candidate.id === 'string' &&
    SAFE_ID_RE.test(candidate.id) &&
    candidate.id === expectedId &&
    typeof candidate.pid === 'number' &&
    Number.isInteger(candidate.pid) &&
    candidate.pid > 0 &&
    typeof candidate.cwd === 'string' &&
    typeof candidate.status === 'string' &&
    ALL_STATUSES.has(candidate.status as BackgroundSessionStatus) &&
    (candidate.name === undefined || typeof candidate.name === 'string') &&
    (candidate.provider === undefined ||
      typeof candidate.provider === 'string') &&
    (candidate.model === undefined || typeof candidate.model === 'string') &&
    typeof candidate.sessionId === 'string' &&
    (candidate.processMarker === undefined ||
      isValidBackgroundProcessMarker(candidate.processMarker)) &&
    typeof candidate.startedAt === 'string' &&
    typeof candidate.updatedAt === 'string' &&
    isStringArray(candidate.command) &&
    typeof candidate.stdoutLogPath === 'string' &&
    typeof candidate.stderrLogPath === 'string' &&
    (candidate.finishedAt === undefined ||
      typeof candidate.finishedAt === 'string') &&
    (candidate.exitCode === undefined || isSafeExitCode(candidate.exitCode)) &&
    (candidate.signal === undefined || isSafeSignal(candidate.signal)) &&
    (candidate.terminalReason === undefined ||
      isTerminalReason(candidate.terminalReason))
  )
}

function isBackgroundSessionTerminalFact(
  value: unknown,
  expectedId: string,
  kind: 'natural' | 'killed',
): value is BackgroundSessionTerminalFact {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<BackgroundSessionTerminalFact>
  if (
    candidate.version !== 1 ||
    candidate.id !== expectedId ||
    !SAFE_ID_RE.test(candidate.id) ||
    typeof candidate.pid !== 'number' ||
    !Number.isInteger(candidate.pid) ||
    candidate.pid <= 0 ||
    typeof candidate.finishedAt !== 'string' ||
    !isTerminalReason(candidate.terminalReason) ||
    (candidate.exitCode !== undefined &&
      !isSafeExitCode(candidate.exitCode)) ||
    (candidate.signal !== undefined && !isSafeSignal(candidate.signal))
  ) {
    return false
  }

  if (kind === 'killed') {
    return (
      candidate.status === 'killed' &&
      candidate.terminalReason === 'explicit_kill' &&
      candidate.exitCode === undefined &&
      candidate.signal === undefined
    )
  }

  if (candidate.status === 'exited') {
    return (
      candidate.terminalReason === 'exit_code' &&
      candidate.exitCode === 0 &&
      candidate.signal === undefined
    )
  }
  if (candidate.status !== 'failed') return false
  if (candidate.terminalReason === 'exit_code') {
    return (
      candidate.exitCode !== undefined &&
      candidate.exitCode !== 0 &&
      candidate.signal === undefined
    )
  }
  return (
    candidate.terminalReason === 'signal' &&
    candidate.exitCode === undefined &&
    candidate.signal !== undefined
  )
}

async function readTerminalFact(
  id: string,
  kind: 'natural' | 'killed',
): Promise<BackgroundSessionTerminalFact | null> {
  try {
    const parsed = jsonParse(
      await readFile(terminalFactPathForId(id, kind), 'utf8'),
    )
    return isBackgroundSessionTerminalFact(parsed, id, kind) ? parsed : null
  } catch {
    return null
  }
}

function readTerminalFactSync(
  id: string,
  kind: 'natural' | 'killed',
): BackgroundSessionTerminalFact | null {
  try {
    const parsed = jsonParse(
      readFileSync(terminalFactPathForId(id, kind), 'utf8'),
    )
    return isBackgroundSessionTerminalFact(parsed, id, kind) ? parsed : null
  } catch {
    return null
  }
}

async function applyAuthoritativeTerminalFacts(
  session: BackgroundSession,
): Promise<BackgroundSession> {
  const natural = await readTerminalFact(session.id, 'natural')
  const killed = await readTerminalFact(session.id, 'killed')
  let effective = session

  if (
    natural?.pid === session.pid &&
    (session.status === 'running' ||
      session.status === 'unknown' ||
      session.status === 'stale')
  ) {
    effective = {
      ...session,
      status: natural.status,
      updatedAt: natural.finishedAt,
      finishedAt: natural.finishedAt,
      terminalReason: natural.terminalReason,
      ...(natural.exitCode !== undefined
        ? { exitCode: natural.exitCode }
        : {}),
      ...(natural.signal !== undefined ? { signal: natural.signal } : {}),
    }
  }

  if (killed?.pid === session.pid) {
    effective = {
      ...effective,
      status: 'killed',
      updatedAt: killed.finishedAt,
      finishedAt: effective.finishedAt ?? killed.finishedAt,
      terminalReason: 'explicit_kill',
    }
  }

  return effective
}

function terminalFactTempPath(id: string): string {
  return join(
    getBackgroundSessionTerminalDir(),
    `${id}.${process.pid}.${randomUUID()}.tmp`,
  )
}


// Whether link() failed because the filesystem rejects hard links, in which
// case publication falls back to a claim-serialized rename. Any other
// failure (EEXIST, ENOENT, EACCES, ...) is a real outcome, not a capability
// signal. Node on Linux reports a refused link() as ENOTSUP as well as
// EOPNOTSUPP, so both enter the fallback.
function isHardLinkUnsupported(error: unknown): boolean {
  return (
    isErrno(error, 'EPERM') ||
    isErrno(error, 'ENOSYS') ||
    isErrno(error, 'EOPNOTSUPP') ||
    isErrno(error, 'ENOTSUP')
  )
}

type PublishCommitOutcome = 'committed' | 'exists' | 'gone'

// A commit claim older than this belongs to a dead or suspended holder, so a
// waiter reclaims it instead of polling out the whole budget.
const COMMIT_PUBLISH_CLAIM_STALE_MS = 10_000
const COMMIT_PUBLISH_CLAIM_MAX_POLLS = 3000
const COMMIT_PUBLISH_CLAIM_POLL_MS = 10

// Atomics.wait is the only synchronous sleep in Bun/Node and needs a
// shared-memory view. The buffer is never written, so waits always time out.
const publishClaimSyncWaitBuffer = new Int32Array(new SharedArrayBuffer(4))

function sleepSync(ms: number): void {
  Atomics.wait(publishClaimSyncWaitBuffer, 0, 0, ms)
}

function commitPublishClaimDir(target: string): string {
  return `${target}.commit`
}

type ClaimIdentity = { dev: number; ino: number }

async function readClaimIdentity(
  claimDir: string,
): Promise<ClaimIdentity | undefined> {
  try {
    const stats = await lstat(claimDir)
    return { dev: stats.dev, ino: stats.ino }
  } catch {
    return undefined
  }
}

function readClaimIdentitySync(claimDir: string): ClaimIdentity | undefined {
  try {
    const stats = lstatSync(claimDir)
    return { dev: stats.dev, ino: stats.ino }
  } catch {
    return undefined
  }
}

function sameClaim(a: ClaimIdentity | undefined, b: ClaimIdentity): boolean {
  return a !== undefined && a.dev === b.dev && a.ino === b.ino
}

async function isClaimStale(claimDir: string): Promise<boolean> {
  try {
    return Date.now() - (await lstat(claimDir)).mtimeMs > COMMIT_PUBLISH_CLAIM_STALE_MS
  } catch {
    return false
  }
}

function isClaimStaleSync(claimDir: string): boolean {
  try {
    return Date.now() - lstatSync(claimDir).mtimeMs > COMMIT_PUBLISH_CLAIM_STALE_MS
  } catch {
    return false
  }
}

/**
 * Commits a synced temp file as a published row or terminal fact.
 *
 * link() is the atomic commit: it fails with EEXIST when the target already
 * exists, so a second publisher can never replace the first one's document.
 * On filesystems that reject hard links it falls back to a claim-serialized
 * rename: mkdir() on `<target>.commit` is atomic, so exactly one publisher
 * wins the claim, rechecks the target under it, and renames. A plain rename
 * cannot stand in for link() because it overwrites an existing target,
 * letting two publishers both succeed instead of rejecting the duplicate.
 * The claim holder re-verifies ownership immediately before the rename: a
 * holder stalled past the stale threshold can lose its claim to a successor,
 * and without the check its resumed rename would overwrite the successor's
 * publish while still reporting success.
 */
async function commitPublishFile(
  tmp: string,
  target: string,
): Promise<PublishCommitOutcome> {
  try {
    await link(tmp, target)
    return 'committed'
  } catch (error) {
    if (isErrno(error, 'EEXIST')) return 'exists'
    if (isErrno(error, 'ENOENT')) return 'gone'
    if (!isHardLinkUnsupported(error)) throw error
  }
  const claimDir = commitPublishClaimDir(target)
  for (let attempt = 0; attempt < COMMIT_PUBLISH_CLAIM_MAX_POLLS; attempt++) {
    let identity: ClaimIdentity | undefined
    try {
      await mkdir(claimDir)
      identity = await readClaimIdentity(claimDir)
    } catch (error) {
      if (!isErrno(error, 'EEXIST')) throw error
    }
    if (identity === undefined) {
      try {
        await lstat(target)
        return 'exists'
      } catch (error) {
        if (!isErrno(error, 'ENOENT')) throw error
      }
      if (await isClaimStale(claimDir)) {
        await rmdir(claimDir).catch(() => {})
        continue
      }
      await new Promise(resolve => setTimeout(resolve, COMMIT_PUBLISH_CLAIM_POLL_MS))
      continue
    }
    try {
      try {
        await lstat(target)
        return 'exists'
      } catch (error) {
        if (!isErrno(error, 'ENOENT')) throw error
      }
      if (!sameClaim(await readClaimIdentity(claimDir), identity)) {
        try {
          await lstat(target)
          return 'exists'
        } catch (error) {
          if (!isErrno(error, 'ENOENT')) throw error
        }
        // The claim is gone but nothing was published: re-enter the claim
        // loop instead of reporting a document that does not exist.
        continue
      }
      try {
        await rename(tmp, target)
      } catch (error) {
        if (!isErrno(error, 'ENOENT')) throw error
        return 'gone'
      }
      return 'committed'
    } finally {
      if (sameClaim(await readClaimIdentity(claimDir), identity)) {
        await rmdir(claimDir).catch(() => {})
      }
    }
  }
  throw new Error(`Timed out waiting for a concurrent publish to ${target}`)
}

function commitPublishFileSync(
  tmp: string,
  target: string,
): PublishCommitOutcome {
  try {
    linkSync(tmp, target)
    return 'committed'
  } catch (error) {
    if (isErrno(error, 'EEXIST')) return 'exists'
    if (isErrno(error, 'ENOENT')) return 'gone'
    if (!isHardLinkUnsupported(error)) throw error
  }
  const claimDir = commitPublishClaimDir(target)
  for (let attempt = 0; attempt < COMMIT_PUBLISH_CLAIM_MAX_POLLS; attempt++) {
    let identity: ClaimIdentity | undefined
    try {
      mkdirSync(claimDir)
      identity = readClaimIdentitySync(claimDir)
    } catch (error) {
      if (!isErrno(error, 'EEXIST')) throw error
    }
    if (identity === undefined) {
      try {
        lstatSync(target)
        return 'exists'
      } catch (error) {
        if (!isErrno(error, 'ENOENT')) throw error
      }
      if (isClaimStaleSync(claimDir)) {
        try {
          rmdirSync(claimDir)
        } catch {}
        continue
      }
      sleepSync(COMMIT_PUBLISH_CLAIM_POLL_MS)
      continue
    }
    try {
      try {
        lstatSync(target)
        return 'exists'
      } catch (error) {
        if (!isErrno(error, 'ENOENT')) throw error
      }
      if (!sameClaim(readClaimIdentitySync(claimDir), identity)) {
        try {
          lstatSync(target)
          return 'exists'
        } catch (error) {
          if (!isErrno(error, 'ENOENT')) throw error
        }
        continue
      }
      try {
        renameSync(tmp, target)
      } catch (error) {
        if (!isErrno(error, 'ENOENT')) throw error
        return 'gone'
      }
      return 'committed'
    } finally {
      if (sameClaim(readClaimIdentitySync(claimDir), identity)) {
        try {
          rmdirSync(claimDir)
        } catch {}
      }
    }
  }
  throw new Error(`Timed out waiting for a concurrent publish to ${target}`)
}

async function installTerminalFact(
  fact: BackgroundSessionTerminalFact,
  kind: 'natural' | 'killed',
): Promise<BackgroundSessionTerminalFact> {
  await ensureBackgroundSessionDirs()
  const target = terminalFactPathForId(fact.id, kind)
  const tmp = terminalFactTempPath(fact.id)
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(tmp, 'wx', 0o600)
    await handle.writeFile(jsonStringify(fact))
    await handle.sync()
    await handle.close()
    handle = undefined
    const committed = await commitPublishFile(tmp, target)
    if (committed === 'committed') return fact
    // Another installer published first, or adopted this temp file: the
    // fact already at the target is authoritative.
    const existing = await readTerminalFact(fact.id, kind)
    if (existing) return existing
    throw new Error(`Invalid background session ${kind} terminal fact`)
  } finally {
    await handle?.close().catch(() => {})
    await unlink(tmp).catch(() => {})
  }
}

function installTerminalFactSync(
  fact: BackgroundSessionTerminalFact,
  kind: 'natural' | 'killed',
): BackgroundSessionTerminalFact {
  mkdirSync(getBackgroundSessionTerminalDir(), {
    recursive: true,
    mode: 0o700,
  })
  const target = terminalFactPathForId(fact.id, kind)
  const tmp = terminalFactTempPath(fact.id)
  let fd: number | undefined
  try {
    fd = openSync(tmp, 'wx', 0o600)
    writeFileSync(fd, jsonStringify(fact))
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    const committed = commitPublishFileSync(tmp, target)
    if (committed === 'committed') return fact
    const existing = readTerminalFactSync(fact.id, kind)
    if (existing) return existing
    throw new Error(`Invalid background session ${kind} terminal fact`)
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {}
    }
    try {
      unlinkSync(tmp)
    } catch {}
  }
}

export async function listBackgroundSessions(): Promise<BackgroundSession[]> {
  let entries: string[]
  try {
    entries = await readdir(getBackgroundSessionMetadataDir())
  } catch {
    return []
  }

  const sessions: BackgroundSession[] = []
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue
    const session = await readSessionFile(
      join(getBackgroundSessionMetadataDir(), entry),
    )
    if (session) sessions.push(await applyAuthoritativeTerminalFacts(session))
  }

  return sessions.sort((a, b) => a.startedAt.localeCompare(b.startedAt))
}

export async function readBackgroundSessionForOwner(
  id: string,
): Promise<BackgroundSession | null> {
  assertSafeId(id)
  return await readSessionFile(metadataPathForId(id))
}

export async function assertBackgroundSessionNameAvailable(
  name: string | undefined,
): Promise<void> {
  if (!name) return
  const existing = (await listBackgroundSessions()).find(
    s => s.name === name && !isTerminalBackgroundSession(s),
  )
  if (existing) {
    throw new Error(
      `Background session name "${name}" already exists (${existing.id})`,
    )
  }
}

export async function createBackgroundSession(
  input: CreateBackgroundSessionInput,
): Promise<BackgroundSession> {
  if (!Number.isInteger(input.pid) || input.pid <= 0) {
    throw new Error(`Invalid background session pid: ${input.pid}`)
  }
  if (
    input.processMarker !== undefined &&
    !isValidBackgroundProcessMarker(input.processMarker)
  ) {
    throw new Error('Invalid background process marker')
  }
  await assertBackgroundSessionNameAvailable(input.name)
  const timestamp = iso(input.now)
  const logPaths = getBackgroundSessionLogPaths(input.id)
  const session: BackgroundSession = {
    id: input.id,
    ...(input.name ? { name: input.name } : {}),
    pid: input.pid,
    cwd: input.cwd,
    status: 'running',
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.model ? { model: input.model } : {}),
    sessionId: input.sessionId,
    ...(input.processMarker
      ? { processMarker: input.processMarker }
      : {}),
    startedAt: timestamp,
    updatedAt: timestamp,
    command: input.command,
    stdoutLogPath: input.stdoutLogPath ?? logPaths.stdoutLogPath,
    stderrLogPath: input.stderrLogPath ?? logPaths.stderrLogPath,
  }

  await ensureBackgroundSessionDirs()
  let createdStdoutLog = false
  let createdStderrLog = false
  let releaseReservedName: (() => Promise<void>) | undefined
  try {
    releaseReservedName = input.name
      ? await reserveBackgroundSessionName(input.name, input.id)
      : undefined
    if (input.logFilesPrecreated) {
      if (!(await backgroundSessionLogExists(session.stdoutLogPath))) {
        throw new Error(
          `Background session log file does not exist: ${session.stdoutLogPath}`,
        )
      }
      if (!(await backgroundSessionLogExists(session.stderrLogPath))) {
        throw new Error(
          `Background session log file does not exist: ${session.stderrLogPath}`,
        )
      }
    } else {
      await writeFile(session.stdoutLogPath, '', { flag: 'wx' })
      createdStdoutLog = true
      await writeFile(session.stderrLogPath, '', { flag: 'wx' })
      createdStderrLog = true
    }
    await writeNewSession(session)
  } catch (error) {
    if (createdStdoutLog) await unlink(session.stdoutLogPath).catch(() => {})
    if (createdStderrLog) await unlink(session.stderrLogPath).catch(() => {})
    await releaseReservedName?.()
    if (isErrno(error, 'EEXIST')) {
      throw new Error(`Background session id "${session.id}" already exists`)
    }
    throw error
  }
  return session
}

export async function resolveBackgroundSession(
  target: string,
): Promise<BackgroundSession> {
  const sessions = await listBackgroundSessions()
  const exactId = sessions.filter(s => s.id === target)
  if (exactId.length === 1) return exactId[0]

  const byName = sessions.filter(s => s.name === target)
  const liveByName = byName.filter(s => !isTerminalBackgroundSession(s))
  if (liveByName.length === 1) return liveByName[0]
  if (liveByName.length > 1) {
    throw new Error(`Background session name "${target}" is ambiguous`)
  }

  const idPrefix = sessions.filter(s => s.id.startsWith(target))
  if (idPrefix.length === 1) return idPrefix[0]
  if (idPrefix.length > 1) {
    throw new Error(`Background session id "${target}" is ambiguous`)
  }

  if (byName.length === 1) return byName[0]
  if (byName.length > 1) {
    throw new Error(`Background session name "${target}" is ambiguous`)
  }

  throw new Error(`No background session found for "${target}"`)
}


/**
 * Applies already-read terminal facts to a session. The strict `wait` path
 * reads facts itself so a malformed fact can be reported instead of ignored.
 */
function applyTerminalFacts(
  session: BackgroundSession,
  natural: BackgroundSessionTerminalFact | null,
  killed: BackgroundSessionTerminalFact | null,
): BackgroundSession {
  let effective = session
  if (
    natural?.pid === session.pid &&
    (session.status === 'running' ||
      session.status === 'unknown' ||
      session.status === 'stale')
  ) {
    effective = {
      ...session,
      status: natural.status,
      updatedAt: natural.finishedAt,
      finishedAt: natural.finishedAt,
      terminalReason: natural.terminalReason,
      ...(natural.exitCode !== undefined
        ? { exitCode: natural.exitCode }
        : {}),
      ...(natural.signal !== undefined ? { signal: natural.signal } : {}),
    }
  }
  if (killed?.pid === session.pid) {
    effective = {
      ...effective,
      status: 'killed',
      updatedAt: killed.finishedAt,
      finishedAt: effective.finishedAt ?? killed.finishedAt,
      terminalReason: 'explicit_kill',
    }
  }
  return effective
}

// ---------------------------------------------------------------------------
// `wait`-only strict read path (issue #2162).
//
// The display commands (ps/logs/attach/kill) intentionally collapse missing,
// unreadable, malformed, and invalid registry documents to null. That
// tolerance cannot support `wait`'s exit-code contract, so `wait` reads the
// pinned session and its terminal facts strictly instead. Nothing below is
// used by the display commands; do not widen it into a shared reader.
// ---------------------------------------------------------------------------

export type BackgroundSessionWaitErrorCode =
  | 'metadata_missing'
  | 'metadata_unreadable'
  | 'metadata_malformed'
  | 'metadata_replaced'
  | 'invalid_arguments'
  | 'not_found'
  | 'ambiguous'
  | 'unsupported'

export class BackgroundSessionWaitError extends Error {
  readonly code: BackgroundSessionWaitErrorCode
  readonly pinnedId: string | null

  constructor(
    code: BackgroundSessionWaitErrorCode,
    message: string,
    pinnedId: string | null = null,
  ) {
    super(message)
    this.name = 'BackgroundSessionWaitError'
    this.code = code
    this.pinnedId = pinnedId
  }
}

type StrictSessionRead =
  | { state: 'missing' }
  | { state: 'valid'; value: BackgroundSession; identity: FileIdentity }
  | { state: 'unreadable' }
  | { state: 'malformed' }
  | { state: 'id_mismatch'; value: BackgroundSession; identity: FileIdentity }

/** The (device, inode) identity of an opened registry file, used to tell
 * whether two spellings of a path opened the same file. Kept as bigint:
 * Node on Windows can expose 64-bit file IDs, and two distinct IDs above
 * 2^53 round to the same JavaScript number — a collision that could drop
 * a distinct candidate row or accept two separate files as one alias
 * (CodeRabbit #2497 review 5957376769). The string key built from these
 * values stays exact because bigint template interpolation never rounds. */
type FileIdentity = { dev: bigint; ino: bigint }

function sameFileIdentity(first: FileIdentity, second: FileIdentity): boolean {
  return first.dev === second.dev && first.ino === second.ino
}

/**
 * Reads a `wait`-path registry file without ever blocking on a
 * non-regular file. `open()` on a FIFO blocks until a writer appears, so
 * a plain `readFile` on a FIFO at a metadata or terminal-fact path stalls
 * the waiter forever; under Node the timeout exit then cannot run either,
 * because `process.exit()` waits for the blocked libuv threadpool worker
 * (CodeRabbit #2497). Open with O_NONBLOCK so the open itself cannot
 * block, then stat the opened handle — the type check applies to the file
 * actually read, so a swap between the check and the open cannot retarget
 * it — and refuse anything that is not a regular file. A non-regular file
 * reports as unreadable metadata, the same outcome a directory already
 * produced via EISDIR. The same guard covers the 130/143 signal path,
 * which reads through these same strict readers.
 */
async function readWaitRegistryFile(
  path: string,
): Promise<
  | { state: 'missing' }
  | { state: 'unreadable' }
  | { state: 'ok'; content: string; identity: FileIdentity }
> {
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(
      path,
      fsConstants.O_RDONLY | fsConstants.O_NONBLOCK,
    )
  } catch (error) {
    // A path that cannot exist is missing, not unreadable: a valid long
    // session name exceeds the 255-byte filename limit, so the
    // speculative exact-ID metadata path fails with ENAMETOOLONG before
    // the name/prefix scan can find the session (maintainer review
    // 5942761094 on #2497). True unreadable errors for paths that can
    // exist are unchanged.
    return isErrno(error, 'ENOENT') || isErrno(error, 'ENAMETOOLONG')
      ? { state: 'missing' }
      : { state: 'unreadable' }
  }
  try {
    const fileStat = await handle.stat({ bigint: true })
    if (!fileStat.isFile()) return { state: 'unreadable' }
    return {
      state: 'ok',
      content: await handle.readFile('utf8'),
      identity: { dev: fileStat.dev, ino: fileStat.ino },
    }
  } catch {
    return { state: 'unreadable' }
  } finally {
    await handle.close().catch(() => {})
  }
}

async function readSessionFileStrict(
  path: string,
  id: string,
): Promise<StrictSessionRead> {
  const read = await readWaitRegistryFile(path)
  if (read.state === 'missing') return { state: 'missing' }
  if (read.state === 'unreadable') return { state: 'unreadable' }
  let parsed: unknown
  try {
    parsed = jsonParse(read.content)
  } catch {
    return { state: 'malformed' }
  }
  if (isBackgroundSession(parsed, id)) {
    return { state: 'valid', value: parsed, identity: read.identity }
  }
  // A structurally valid session whose stored id differs from the
  // requested id is not a corrupt document: on a case-insensitive
  // registry the exact-ID path can open another session's file (for
  // example `wait BG-ab` opens `bg-ab.json`). Report it distinctly so
  // the resolver can treat that read as missing instead of failing
  // with a malformed-metadata error, while a file whose stored id
  // matches but fails other validation still reports `malformed`
  // (CodeRabbit #2497 review 5953263672).
  const storedId =
    parsed !== null && typeof parsed === 'object'
      ? (parsed as Partial<BackgroundSession>).id
      : undefined
  if (
    typeof storedId === 'string' &&
    storedId !== id &&
    isBackgroundSession(parsed, storedId)
  ) {
    return { state: 'id_mismatch', value: parsed, identity: read.identity }
  }
  return { state: 'malformed' }
}

type StrictTerminalFactRead =
  | { state: 'missing' }
  | { state: 'valid'; value: BackgroundSessionTerminalFact }
  | { state: 'unreadable' }
  | { state: 'malformed' }

async function readTerminalFactStrict(
  id: string,
  kind: 'natural' | 'killed',
): Promise<StrictTerminalFactRead> {
  const read = await readWaitRegistryFile(
    terminalFactPathForId(id, kind),
  )
  if (read.state === 'missing') return { state: 'missing' }
  if (read.state === 'unreadable') return { state: 'unreadable' }
  let parsed: unknown
  try {
    parsed = jsonParse(read.content)
  } catch {
    return { state: 'malformed' }
  }
  return isBackgroundSessionTerminalFact(parsed, id, kind)
    ? { state: 'valid', value: parsed }
    : { state: 'malformed' }
}

function throwWaitMetadataError(
  state: 'unreadable' | 'malformed',
  what: string,
  pinnedId: string | null,
): never {
  if (state === 'unreadable') {
    throw new BackgroundSessionWaitError(
      'metadata_unreadable',
      `${what} could not be read`,
      pinnedId,
    )
  }
  throw new BackgroundSessionWaitError(
    'metadata_malformed',
    `${what} is malformed`,
    pinnedId,
  )
}

async function readEffectiveSessionStrict(
  session: BackgroundSession,
  pinnedId: string | null,
): Promise<BackgroundSession> {
  const natural = await readTerminalFactStrict(session.id, 'natural')
  if (natural.state === 'unreadable' || natural.state === 'malformed') {
    throwWaitMetadataError(
      natural.state,
      `Terminal fact for background session ${session.id}`,
      pinnedId,
    )
  }
  const killed = await readTerminalFactStrict(session.id, 'killed')
  if (killed.state === 'unreadable' || killed.state === 'malformed') {
    throwWaitMetadataError(
      killed.state,
      `Terminal fact for background session ${session.id}`,
      pinnedId,
    )
  }
  const naturalFact = natural.state === 'valid' ? natural.value : null
  const killedFact = killed.state === 'valid' ? killed.value : null
  // A fact published by another PID is not this session's outcome:
  // applyTerminalFacts ignores pid-mismatched facts, matching the
  // non-strict registry reader, so name resolution can still select the
  // session. Actual metadata replacement is reported by the separate
  // pinned-PID check in readPinnedBackgroundSessionForWait, which stays
  // (CodeRabbit #2497).
  return applyTerminalFacts(session, naturalFact, killedFact)
}

/**
 * Strict `wait`-only selector resolution. Preserves the display commands'
 * selection order (exact ID, one live session with the exact name, one
 * unambiguous ID prefix, one terminal session with the exact name) but
 * distinguishes the failure modes `wait` must report: a missing exact-ID
 * file still allows name or prefix matching, while an unreadable or
 * malformed entry that could change matching fails with exit code 4.
 */
export type ResolveBackgroundSessionForWaitOptions = {
  isProcessAlive?: (pid: number) => boolean
  signalProcess?: (pid: number, signal: 0) => unknown
  getProcessCommandAsync?: (
    pid: number,
    options: { signal?: AbortSignal },
  ) => Promise<string | null>
  // Cancels the exact-name liveness probes: the waiter's client-or-
  // deadline signal aborts the in-flight probe, and no further probe
  // starts once it has fired (CodeRabbit #2497 review 5950772048).
  signal?: AbortSignal
  // Test-only hooks for the alias identity checks below: invoked when
  // an alias read disagrees with its canonical read (before the retry
  // re-reads) and after an alias is verified (before the candidate is
  // recorded). They let a test place a filesystem change at the exact
  // point the resolver observes it, instead of racing a timer
  // (CodeRabbit #2497 review 5961433156).
  _onAliasIdentityMismatchForTesting?: (attempt: number) => Promise<void>
  _afterAliasVerifiedForTesting?: () => Promise<void>
}

export async function resolveBackgroundSessionForWait(
  target: string,
  options?: ResolveBackgroundSessionForWaitOptions,
): Promise<BackgroundSession> {
  if (SAFE_ID_RE.test(target)) {
    const exact = await readSessionFileStrict(
      metadataPathForId(target),
      target,
    )
    if (exact.state === 'unreadable' || exact.state === 'malformed') {
      throwWaitMetadataError(
        exact.state,
        `Background session ${target} metadata`,
        null,
      )
    }
    if (exact.state === 'valid') {
      return await readEffectiveSessionStrict(exact.value, null)
    }
    // A missing exact-ID file — or one whose stored id differs from
    // the requested id (a case-insensitive registry opening another
    // session's file) — can still allow name or prefix matching.
  }

  let entries: string[]
  try {
    entries = await readdir(getBackgroundSessionMetadataDir())
  } catch (error) {
    if (isErrno(error, 'ENOENT')) {
      throw new BackgroundSessionWaitError(
        'not_found',
        `No background session found for "${target}"`,
      )
    }
    throw new BackgroundSessionWaitError(
      'metadata_unreadable',
      'Background session metadata could not be read',
    )
  }

  const candidates: BackgroundSession[] = []
  // One row per file: on a case-insensitive registry the same file can
  // be enumerated under two spellings (bg-other.json and BG-other.json),
  // and the mismatch branch below retains the verified row, so a second
  // spelling of the same file must not add a duplicate candidate — two
  // identical name rows would report an ambiguous name (CodeRabbit #2497
  // review 5956497652).
  const seenCandidateIdentities = new Set<string>()
  // One row per validated stored ID: a verified alias and its canonical
  // entry are the same session, but a metadata update can replace the
  // canonical file between the alias check and the canonical entry's
  // read, so the two rows carry different file identities for one
  // stored ID. Record only the first row — two rows for one id would
  // report an ambiguous name for a single session (CodeRabbit #2497
  // review 5961433156).
  const seenCandidateIds = new Set<string>()
  const addCandidateOnce = (
    session: BackgroundSession,
    identity: FileIdentity,
  ): void => {
    if (seenCandidateIds.has(session.id)) return
    const key = `${identity.dev}:${identity.ino}`
    if (seenCandidateIdentities.has(key)) return
    seenCandidateIdentities.add(key)
    seenCandidateIds.add(session.id)
    candidates.push(session)
  }
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue
    const id = entry.slice(0, -'.json'.length)
    if (!SAFE_ID_RE.test(id)) continue
    const read = await readSessionFileStrict(metadataPathForId(id), id)
    if (read.state === 'missing') continue
    if (read.state === 'id_mismatch') {
      // A stored-id mismatch is an alias only when the stored id names
      // a valid canonical row: on a case-insensitive registry the same
      // file is reachable under both spellings, and the canonical row
      // is enumerated under its real filename. A mismatch with no valid
      // canonical row is a stray document whose stored name or id could
      // match the target, so it fails the lookup instead of being
      // skipped silently — skipping it could pin the wrong session
      // (CodeRabbit #2497 review 5954753623).
      const canonical = await readSessionFileStrict(
        metadataPathForId(read.value.id),
        read.value.id,
      )
      if (canonical.state !== 'valid') {
        throwWaitMetadataError(
          canonical.state === 'unreadable' ? 'unreadable' : 'malformed',
          `Background session ${id} metadata`,
          null,
        )
      }
      // A valid canonical row makes the mismatch an alias only when
      // both reads opened the same file. A row in a different file
      // that claims the canonical id is a stray document, not an
      // alias: skipping it could pin the wrong session, so it fails
      // the lookup instead. When the identities match, the canonical
      // row may be enumerated only under its case variant on a
      // case-insensitive registry, so retain the verified row once
      // instead of discarding it — discarding it would let an
      // unrelated prefix match win over a live named session
      // (CodeRabbit #2497 review 5956497652).
      //
      // The two reads can disagree without the row being stray:
      // replaceSessionFile can rename a valid update into place
      // between them, so the alias read returns the old inode and
      // the canonical read the new one. Re-read both paths and retry
      // the comparison while either identity keeps changing; a stable
      // mismatch is still a genuinely different file and fails the
      // lookup. Refreshing only the alias read would compare a fresh
      // alias identity against a stale canonical one, so a second
      // update landing during the retry could still fail a row whose
      // two paths now agree (CodeRabbit #2497 reviews 5957376769 and
      // 5961433156). The retry is bounded so a file replaced on every
      // read cannot spin the resolver.
      const MAX_ALIAS_IDENTITY_RETRIES = 2
      let aliasRead = read
      let canonicalRead = canonical
      let aliasVerified = false
      for (
        let attempt = 0;
        attempt <= MAX_ALIAS_IDENTITY_RETRIES;
        attempt++
      ) {
        if (sameFileIdentity(aliasRead.identity, canonicalRead.identity)) {
          aliasVerified = true
          break
        }
        if (attempt === MAX_ALIAS_IDENTITY_RETRIES) break
        // Test hook (see ResolveBackgroundSessionForWaitOptions): lets
        // a test place the repoint between the mismatch and the retry's
        // re-reads.
        await options?._onAliasIdentityMismatchForTesting?.(attempt)
        const reread = await readSessionFileStrict(
          metadataPathForId(id),
          id,
        )
        if (
          reread.state !== 'id_mismatch' ||
          reread.value.id !== read.value.id
        ) {
          // The enumerated row changed shape while it was being
          // verified (for example it was replaced by a row for
          // another id): fail closed rather than guess which row
          // it is now.
          throwWaitMetadataError(
            reread.state === 'unreadable' ? 'unreadable' : 'malformed',
            `Background session ${id} metadata`,
            null,
          )
        }
        const rereadCanonical = await readSessionFileStrict(
          metadataPathForId(read.value.id),
          read.value.id,
        )
        if (rereadCanonical.state !== 'valid') {
          // The canonical row changed shape while it was being
          // verified: fail closed rather than guess which row it
          // is now.
          throwWaitMetadataError(
            rereadCanonical.state === 'unreadable' ? 'unreadable' : 'malformed',
            `Background session ${id} metadata`,
            null,
          )
        }
        aliasRead = reread
        canonicalRead = rereadCanonical
      }
      if (!aliasVerified) {
        throwWaitMetadataError(
          'malformed',
          `Background session ${id} metadata`,
          null,
        )
      }
      // Test hook (see ResolveBackgroundSessionForWaitOptions): lets a
      // test replace the canonical file after verification and before
      // the scan reads the canonical entry.
      await options?._afterAliasVerifiedForTesting?.()
      addCandidateOnce(aliasRead.value, aliasRead.identity)
      continue
    }
    if (read.state === 'unreadable' || read.state === 'malformed') {
      // The name lives inside the file, so any entry could be the named or
      // prefix-matched session; it cannot be skipped safely.
      throwWaitMetadataError(
        read.state,
        `Background session ${id} metadata`,
        null,
      )
    }
    addCandidateOnce(read.value, read.identity)
  }

  const exactId = candidates.filter(s => s.id === target)
  if (exactId.length === 1) {
    return await readEffectiveSessionStrict(exactId[0], null)
  }

  // Liveness is an effective-status property, so name candidates need their
  // terminal facts applied strictly before the live/terminal split — but
  // only for rows that could still be live. A row whose recorded status
  // is already terminal cannot become live, regardless of its terminal
  // facts, so its facts are read only when selection reaches it: an old
  // exited row with a malformed fact must not block a newer live row
  // with the same name (CodeRabbit #2497 review 5963778469). The
  // deferred rows are strict-read in the terminal-name fallback below,
  // where a malformed fact still reports exit 4 when the row is
  // selected.
  const byName = candidates.filter(s => s.name === target)
  const effectiveByName: BackgroundSession[] = []
  const deferredTerminalByName: BackgroundSession[] = []
  for (const session of byName) {
    if (isTerminalBackgroundSession(session)) {
      deferredTerminalByName.push(session)
    } else {
      effectiveByName.push(await readEffectiveSessionStrict(session, null))
    }
  }
  // A `status: running` row whose child is already gone must not win
  // exact-name resolution over a unique live ID-prefix match: a name
  // candidate counts as live only when read-only inspection says its
  // pinned PID is still alive and its recorded command still matches
  // (maintainer review 5948202472 on #2497). This reuses the async
  // process-identity verifier with the caller's cancellation signal,
  // writes nothing, and never refreshes registry status from `wait`.
  // A cancelled probe stops the scan: further candidates are not probed
  // once the waiter is gone (CodeRabbit #2497 review 5950772048).
  // Terminal candidates are unaffected — they fall through to the
  // terminal-name match below.
  const liveByName: BackgroundSession[] = []
  for (const session of effectiveByName) {
    if (isTerminalBackgroundSession(session)) continue
    if (options?.signal?.aborted) break
    const identity = await verifyBackgroundSessionProcessIdentityAsync(
      session,
      {
        isProcessAlive: options?.isProcessAlive,
        signalProcess: options?.signalProcess,
        getProcessCommandAsync: options?.getProcessCommandAsync,
        signal: options?.signal,
      },
    )
    if (identity.state === 'matches') liveByName.push(session)
  }
  if (liveByName.length === 1) return liveByName[0]
  if (liveByName.length > 1) {
    throw new BackgroundSessionWaitError(
      'ambiguous',
      `Background session name "${target}" is ambiguous`,
    )
  }

  const idPrefix = candidates.filter(s => s.id.startsWith(target))
  if (idPrefix.length === 1) {
    return await readEffectiveSessionStrict(idPrefix[0], null)
  }
  if (idPrefix.length > 1) {
    throw new BackgroundSessionWaitError(
      'ambiguous',
      `Background session id "${target}" is ambiguous`,
    )
  }

  // Terminal-name fallback: only now are the deferred terminal rows'
  // facts read, in scan order, so a malformed fact still reports exit 4
  // when its row is the selected one (CodeRabbit #2497 review 5963778469).
  for (const session of deferredTerminalByName) {
    effectiveByName.push(await readEffectiveSessionStrict(session, null))
  }
  if (effectiveByName.length === 1) return effectiveByName[0]
  if (effectiveByName.length > 1) {
    throw new BackgroundSessionWaitError(
      'ambiguous',
      `Background session name "${target}" is ambiguous`,
    )
  }

  throw new BackgroundSessionWaitError(
    'not_found',
    `No background session found for "${target}"`,
  )
}

export type BackgroundSessionWaitIdentity = Pick<
  BackgroundSession,
  'id' | 'pid' | 'processMarker'
>

/**
 * Strict `wait`-only re-read of an already-pinned session. A missing or
 * invalid record or a changed launch identity fails with exit code 4.
 */
export async function readPinnedBackgroundSessionForWait(
  pinned: BackgroundSessionWaitIdentity,
): Promise<BackgroundSession> {
  const read = await readSessionFileStrict(
    metadataPathForId(pinned.id),
    pinned.id,
  )
  if (read.state === 'missing') {
    throw new BackgroundSessionWaitError(
      'metadata_missing',
      `Background session ${pinned.id} metadata is missing`,
      pinned.id,
    )
  }
  if (
    read.state === 'unreadable' ||
    read.state === 'malformed' ||
    read.state === 'id_mismatch'
  ) {
    // A pinned re-read whose stored id differs is a replaced document,
    // not an absent one: fail with the metadata error, never retarget.
    throwWaitMetadataError(
      read.state === 'id_mismatch' ? 'malformed' : read.state,
      `Background session ${pinned.id} metadata`,
      pinned.id,
    )
  }
  // A launch is identified by its PID plus, when the launch recorded one,
  // its process marker; unmarked sessions use ID and PID alone.
  const pinnedMarker = pinned.processMarker
  if (
    read.value.pid !== pinned.pid ||
    (pinnedMarker !== undefined && read.value.processMarker !== pinnedMarker)
  ) {
    throw new BackgroundSessionWaitError(
      'metadata_replaced',
      `Background session ${pinned.id} metadata was replaced`,
      pinned.id,
    )
  }
  return await readEffectiveSessionStrict(read.value, pinned.id)
}

export async function refreshBackgroundSessionStatuses(options?: {
  isProcessAlive?: (pid: number) => boolean
  getProcessCommand?: (pid: number) => string | null
  now?: Date
  _beforeStatusWriteForTesting?: (
    session: BackgroundSession,
    nextStatus: BackgroundSessionStatus,
  ) => Promise<void>
}): Promise<BackgroundSession[]> {
  const timestamp = iso(options?.now)
  const sessions = await listBackgroundSessions()
  const refreshed: BackgroundSession[] = []

  for (const session of sessions) {
    if (session.status !== 'running' && session.status !== 'unknown') {
      refreshed.push(session)
      continue
    }

    const processState = verifyBackgroundSessionProcessIdentity(
      session,
      options,
    ).state
    const nextStatus: BackgroundSessionStatus =
      processState === 'matches'
        ? 'running'
        : processState === 'unreadable'
          ? 'unknown'
          : 'stale'

    if (session.status !== nextStatus) {
      const updated = {
        ...session,
        status: nextStatus,
        updatedAt: timestamp,
      }
      await options?._beforeStatusWriteForTesting?.(session, nextStatus)
      await writeSession(updated)
      refreshed.push(await applyAuthoritativeTerminalFacts(updated))
      continue
    }

    refreshed.push(session)
  }

  return refreshed
}

export type BackgroundSessionProcessIdentity = {
  state: 'not-running' | 'matches' | 'mismatch' | 'unreadable' | 'aborted'
  backgroundSessionId: string
  pid: number
}

export type BackgroundSessionProcessLiveness =
  | 'alive'
  | 'not-running'
  | 'unreadable'

export type BackgroundSessionProcessIdentityOptions = {
  isProcessAlive?: (pid: number) => boolean
  signalProcess?: (pid: number, signal: 0) => unknown
  getProcessCommand?: (pid: number) => string | null
}

export type BackgroundSessionProcessIdentityAsyncOptions =
  Omit<BackgroundSessionProcessIdentityOptions, 'getProcessCommand'> & {
    signal?: AbortSignal
    getProcessCommandAsync?: (
      pid: number,
      options: { signal?: AbortSignal },
    ) => Promise<string | null>
  }

// A spaced path or prompt is a single argv entry, but the raw command line
// quotes it, so a whitespace split fuses a quote onto the edge tokens. Windows
// `Get-CimInstance ... CommandLine` returns exactly this form — e.g.
//   "C:\Program Files\nodejs\node.exe" ...\cli.mjs --from-pr 1642 --print "refactor auth"
// splits to `"C:\Program`, `Files\nodejs\node.exe"`, ..., `"refactor`, `auth"`.
// The stored argv holds those same values unquoted, so trim a single leading
// and/or trailing quote from each token before comparing. POSIX `ps` output is
// unquoted, making this a no-op there, and it never widens the token-boundary
// match below (a stripped token still has to equal the stored one).
function tokenizeCommandLine(value: string): string[] {
  return value
    .split(/\s+/)
    .map(token => token.replace(/^["']|["']$/g, ''))
    .filter(token => token.length > 0)
}

function commandLineContainsArgs(commandLine: string, args: string[]): boolean {
  if (args.length === 0) return false
  // Match the stored args against whole whitespace-delimited tokens, in order,
  // rather than as a raw substring. Substring matching let a stored selector
  // like "1642" satisfy a lookup against an unrelated live token "16420" (e.g. a
  // reused PID whose command line merely contains those digits), so a dead
  // session stayed classified as running.
  //
  // A stored arg can itself contain whitespace — a prompt like "refactor auth"
  // is a single argv entry but `ps` renders it as separate words — so expand
  // each arg into its own tokens and require the flattened sequence to appear as
  // one CONTIGUOUS run of whole command tokens. An ordered-subsequence match
  // (skipping unrelated tokens between matches) would let a reused PID whose
  // command line merely interleaves the stored tokens pass — e.g. stored
  // ["node", "gakrcli", "1642"] satisfied by "node attacker gakrcli extra 1642
  // --serve" — reopening the same wrong-process `kill` risk for token insertion
  // collisions. The real launch invocation appears as an unbroken run (only the
  // interpreter path or trailing flags differ), so leading/trailing tokens are
  // fine but interspersed ones are not.
  const tokens = tokenizeCommandLine(commandLine)
  const argTokens = args.flatMap(tokenizeCommandLine)
  if (argTokens.length === 0) return false
  if (argTokens.length > tokens.length) return false
  for (let start = 0; start <= tokens.length - argTokens.length; start += 1) {
    let matched = true
    for (let offset = 0; offset < argTokens.length; offset += 1) {
      if (tokens[start + offset] !== argTokens[offset]) {
        matched = false
        break
      }
    }
    if (matched) return true
  }
  return false
}

function commandLineMatchesBackgroundSession(
  commandLine: string,
  session: BackgroundSession,
): boolean {
  // Match the session id as a whole token, not a raw substring: an id like
  // "sess-1" must not match an unrelated live command that merely contains
  // "sess-100" (the same reused-PID collision this guard fixes).
  if (commandLineContainsArgs(commandLine, [session.sessionId])) return true
  // PR resume launches write to the resumed transcript id without carrying
  // that id on argv, so use the stored launch invocation as the PID guard.
  return commandLineContainsArgs(commandLine, session.command)
}

function markedCommandLineIdentity(
  commandLine: string,
  session: BackgroundSession,
  processMarker: string,
): 'matches' | 'mismatch' | 'unreadable' {
  const markerToken = backgroundProcessMarkerToken(processMarker)
  const storedTokens = session.command.flatMap(tokenizeCommandLine)
  const expectedIndex = storedTokens.indexOf(markerToken)
  if (expectedIndex === -1) return 'unreadable'

  const liveTokens = tokenizeCommandLine(commandLine)
  const comparablePrefixLength = Math.min(expectedIndex, liveTokens.length)
  for (let index = 0; index < comparablePrefixLength; index += 1) {
    if (liveTokens[index] !== storedTokens[index]) return 'mismatch'
  }

  if (liveTokens.length <= expectedIndex) return 'unreadable'
  const candidate = liveTokens[expectedIndex]!
  if (candidate === markerToken) return 'matches'
  if (
    expectedIndex === liveTokens.length - 1 &&
    candidate.length > 0 &&
    markerToken.startsWith(candidate)
  ) {
    return 'unreadable'
  }
  return 'mismatch'
}

export function verifyBackgroundSessionProcessIdentity(
  session: BackgroundSession,
  options?: BackgroundSessionProcessIdentityOptions,
): BackgroundSessionProcessIdentity {
  const result = (
    state: BackgroundSessionProcessIdentity['state'],
  ): BackgroundSessionProcessIdentity => ({
    state,
    backgroundSessionId: session.id,
    pid: session.pid,
  })
  const getLiveness = () =>
    getBackgroundSessionProcessLiveness(session.pid, options)
  const liveness = getLiveness()
  if (liveness !== 'alive') return result(liveness)

  const readCommand = options?.getProcessCommand ?? getProcessCommand
  let command: string | null
  try {
    command = readCommand(session.pid)
  } catch {
    const latestLiveness = getLiveness()
    return result(
      latestLiveness === 'alive' ? 'unreadable' : latestLiveness,
    )
  }
  const latestLiveness = getLiveness()
  if (latestLiveness !== 'alive') return result(latestLiveness)
  if (command == null || command.trim() === '') {
    return result('unreadable')
  }
  if (session.processMarker !== undefined) {
    return result(
      markedCommandLineIdentity(command, session, session.processMarker),
    )
  }
  return result(
    commandLineMatchesBackgroundSession(command, session)
      ? 'matches'
      : 'mismatch',
  )
}

/**
 * Async form of {@link verifyBackgroundSessionProcessIdentity} for repeated
 * polling: the process-command lookup runs through the abortable async
 * wrapper instead of the synchronous `ps`/PowerShell call, so a slow lookup
 * cannot block signal handling. Liveness itself stays a synchronous
 * `kill(pid, 0)` probe, and the command-line matching rules are identical.
 * Injected lookups come only through `getProcessCommandAsync`: the
 * synchronous `getProcessCommand` override is excluded from the async
 * options, so a caller cannot supply an override this verifier would
 * silently ignore in favour of the real process.
 */
export async function verifyBackgroundSessionProcessIdentityAsync(
  session: BackgroundSession,
  options?: BackgroundSessionProcessIdentityAsyncOptions,
): Promise<BackgroundSessionProcessIdentity> {
  const result = (
    state: BackgroundSessionProcessIdentity['state'],
  ): BackgroundSessionProcessIdentity => ({
    state,
    backgroundSessionId: session.id,
    pid: session.pid,
  })
  const getLiveness = () =>
    getBackgroundSessionProcessLiveness(session.pid, options)
  const liveness = getLiveness()
  if (liveness !== 'alive') return result(liveness)

  const readCommand =
    options?.getProcessCommandAsync ?? getProcessCommandAsync
  // A lookup cut short by the caller's abort signal is not an unreadable
  // process: the command was never observed, so callers (notably the wait
  // timeout boundary) must not classify it as unknown state. The real
  // lookup returns null on abort rather than throwing, so the aborted
  // check runs on both the throw and the null paths below.
  const isAborted = () => options?.signal?.aborted === true
  if (isAborted()) return result('aborted')
  let command: string | null
  try {
    command = await readCommand(session.pid, { signal: options?.signal })
  } catch {
    const latestLiveness = getLiveness()
    if (latestLiveness !== 'alive') return result(latestLiveness)
    return result(isAborted() ? 'aborted' : 'unreadable')
  }
  const latestLiveness = getLiveness()
  if (latestLiveness !== 'alive') return result(latestLiveness)
  if (isAborted()) return result('aborted')
  if (command == null || command.trim() === '') {
    return result('unreadable')
  }
  if (session.processMarker !== undefined) {
    return result(
      markedCommandLineIdentity(command, session, session.processMarker),
    )
  }
  return result(
    commandLineMatchesBackgroundSession(command, session)
      ? 'matches'
      : 'mismatch',
  )
}

export function getBackgroundSessionProcessLiveness(
  pid: number,
  options?: BackgroundSessionProcessIdentityOptions,
): BackgroundSessionProcessLiveness {
  if (options?.isProcessAlive) {
    try {
      return options.isProcessAlive(pid) ? 'alive' : 'not-running'
    } catch {
      return 'unreadable'
    }
  }
  if (pid <= 1) return 'not-running'

  const signalProcess = options?.signalProcess ?? process.kill
  try {
    signalProcess(pid, 0)
    return 'alive'
  } catch (error) {
    return isErrno(error, 'ESRCH') ? 'not-running' : 'unreadable'
  }
}

export function isBackgroundSessionProcessAlive(
  session: BackgroundSession,
  options?: BackgroundSessionProcessIdentityOptions,
): boolean {
  return (
    verifyBackgroundSessionProcessIdentity(session, options).state === 'matches'
  )
}

function naturalTerminalFact(
  id: string,
  pid: number,
  termination: BackgroundSessionNaturalTermination,
  now: Date | undefined,
): BackgroundSessionTerminalFact {
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error('Invalid background session owner PID')
  }
  const finishedAt = iso(now)
  if (termination.signal !== undefined) {
    if (!isSafeSignal(termination.signal)) {
      throw new Error('Invalid background session termination signal')
    }
    return {
      version: 1,
      id,
      pid,
      status: 'failed',
      finishedAt,
      terminalReason: 'signal',
      signal: termination.signal,
    }
  }
  if (!isSafeExitCode(termination.exitCode)) {
    throw new Error('Invalid background session exit code')
  }
  return {
    version: 1,
    id,
    pid,
    status: termination.exitCode === 0 ? 'exited' : 'failed',
    finishedAt,
    terminalReason: 'exit_code',
    exitCode: termination.exitCode,
  }
}

function assertNaturalFinalizationOwner(
  session: BackgroundSession | null,
  id: string,
  ownerPid: number,
): asserts session is BackgroundSession {
  if (!session || session.id !== id || session.pid !== ownerPid) {
    throw new Error('Background session finalizer does not own this session')
  }
}

export async function recordBackgroundSessionNaturalTermination(
  id: string,
  termination: BackgroundSessionNaturalTermination,
  options: { ownerPid?: number; now?: Date } = {},
): Promise<BackgroundSession> {
  assertSafeId(id)
  const ownerPid = options.ownerPid ?? process.pid
  const session = await readSessionFile(metadataPathForId(id))
  assertNaturalFinalizationOwner(session, id, ownerPid)

  const effective = await applyAuthoritativeTerminalFacts(session)
  if (
    effective.status === 'killed' ||
    session.status === 'exited' ||
    session.status === 'failed'
  ) {
    return effective
  }
  if (
    session.status !== 'running' &&
    session.status !== 'unknown' &&
    session.status !== 'stale'
  ) {
    // Retain an exhaustive guard so future status additions require a deliberate
    // natural-finalization policy.
    throw new Error('Background session is not eligible for natural finalization')
  }

  await installTerminalFact(
    naturalTerminalFact(id, ownerPid, termination, options.now),
    'natural',
  )
  if (session.name) await releaseNameReservation(session.name, session.id)
  return await applyAuthoritativeTerminalFacts(session)
}

export function recordBackgroundSessionNaturalTerminationSync(
  id: string,
  termination: BackgroundSessionNaturalTermination,
  options: { ownerPid?: number; now?: Date } = {},
): void {
  assertSafeId(id)
  const ownerPid = options.ownerPid ?? process.pid
  const session = readSessionFileSync(metadataPathForId(id))
  assertNaturalFinalizationOwner(session, id, ownerPid)
  if (
    session.status === 'killed' ||
    session.status === 'exited' ||
    session.status === 'failed' ||
    readTerminalFactSync(id, 'killed')?.pid === ownerPid
  ) {
    return
  }
  if (
    session.status !== 'running' &&
    session.status !== 'unknown' &&
    session.status !== 'stale'
  ) {
    // Retain an exhaustive guard so future status additions require a deliberate
    // natural-finalization policy.
    throw new Error('Background session is not eligible for natural finalization')
  }

  installTerminalFactSync(
    naturalTerminalFact(id, ownerPid, termination, options.now),
    'natural',
  )
  if (session.name) releaseNameReservationSync(session.name, session.id)
}

export async function markBackgroundSessionKilled(
  target: string,
  options?: { now?: Date },
): Promise<BackgroundSession> {
  const session = await resolveBackgroundSession(target)
  const rawSession = await readSessionFile(metadataPathForId(session.id))
  if (!rawSession || rawSession.pid !== session.pid) {
    throw new Error('Background session changed before it could be marked killed')
  }
  await installTerminalFact(
    {
      version: 1,
      id: session.id,
      pid: session.pid,
      status: 'killed',
      finishedAt: iso(options?.now),
      terminalReason: 'explicit_kill',
    },
    'killed',
  )
  if (rawSession.name) {
    await releaseNameReservation(rawSession.name, rawSession.id)
  }
  return await applyAuthoritativeTerminalFacts(rawSession)
}

export async function backgroundSessionLogExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

/**
 * Awaits `promise` but resolves null when `signal` fires first. Callers use it
 * so a stalled filesystem read cannot wedge a caller that is shutting down; the
 * raced promise keeps its handlers attached, so a late rejection is observed.
 */
async function settleOnAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T | null> {
  if (!signal) return await promise
  if (signal.aborted) return null
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<null>(resolve => {
        onAbort = () => resolve(null)
        signal.addEventListener('abort', onAbort, { once: true })
      }),
    ])
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

export type RefreshBackgroundSessionStatusOptions =
  BackgroundSessionProcessIdentityOptions & {
    now?: Date
    signal?: AbortSignal
  }

/**
 * Refreshes one background session's status against its live process and any
 * terminal fact, returning the effective session or null when the read was
 * aborted or the metadata is missing. This is the single-session counterpart of
 * {@link refreshBackgroundSessionStatuses}, so a log follower can re-check only
 * the session it pinned instead of the whole registry.
 */
export async function refreshBackgroundSessionStatus(
  id: string,
  options: RefreshBackgroundSessionStatusOptions = {},
): Promise<BackgroundSession | null> {
  assertSafeId(id)
  const session = await settleOnAbort(
    readSessionFile(metadataPathForId(id)),
    options.signal,
  )
  if (!session) return null

  const effective = await settleOnAbort(
    applyAuthoritativeTerminalFacts(session),
    options.signal,
  )
  if (!effective) return null
  if (effective.status !== 'running' && effective.status !== 'unknown') {
    return effective
  }

  const identity = await settleOnAbort(
    Promise.resolve(verifyBackgroundSessionProcessIdentity(effective, options)),
    options.signal,
  )
  if (!identity) return null
  const nextStatus: BackgroundSessionStatus =
    identity.state === 'matches'
      ? 'running'
      : identity.state === 'unreadable'
        ? 'unknown'
        : 'stale'

  if (effective.status === nextStatus) return effective
  const updated: BackgroundSession = {
    ...effective,
    status: nextStatus,
    updatedAt: iso(options.now),
  }
  await settleOnAbort(writeSession(updated), options.signal)
  return updated
}

export function isTerminalBackgroundSession(
  session: BackgroundSession,
): boolean {
  return TERMINAL_STATUSES.has(session.status)
}
