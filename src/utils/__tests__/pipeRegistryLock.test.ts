import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  existsSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { determineRole } from '../pipeRegistry.js'

let root: string
const originalEnv = { ...process.env }

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pipe-registry-lock-'))
  process.env = { ...originalEnv }
  delete process.env.GAKR_PROJECT_DIR
  process.env.GAKR_CONFIG_DIR = join(root, 'config')
  process.env.GAKR_SKILL_LEARNING_HOME = join(root, 'learning')
})

afterEach(() => {
  process.env = { ...originalEnv }
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

function lockPath(): string {
  return join(process.env.GAKR_CONFIG_DIR!, 'pipes', 'registry.lock')
}

function seedPeerLock(content: string): void {
  mkdirSync(join(process.env.GAKR_CONFIG_DIR!, 'pipes'), { recursive: true })
  writeFileSync(lockPath(), content, 'utf8')
}

describe('pipeRegistry file lock', () => {
  test('recovers a lock left behind by a dead process', async () => {
    seedPeerLock('999999999:stale-token')
    // Determining the role must not hang past LOCK_TIMEOUT_MS and must
    // succeed by removing the stale lock.
    const result = await determineRole('machine-a')
    expect(result.role).toBe('main')
    expect(existsSync(lockPath())).toBe(false)
  })

  test('never deletes a live peer lock on timeout, and release is a no-op', async () => {
    // Simulate a live peer holding a fresh lock. The child process stays
    // alive for the whole test, so `process.kill(peer.pid, 0)` succeeds.
    const peer = Bun.spawn(
      [process.execPath, '-e', 'setTimeout(() => {}, 30000)'],
      { stdio: ['ignore', 'ignore', 'ignore'] },
    )
    const peerLockContent = `${peer.pid}:peer-token`
    try {
      seedPeerLock(peerLockContent)

      // determineRole waits LOCK_TIMEOUT_MS (2s), then proceeds unlocked —
      // crucially WITHOUT deleting the peer's lock.
      const result = await determineRole('machine-a')
      expect(result.role).toBe('main')

      // The peer's lock must still be intact, byte for byte.
      expect(existsSync(lockPath())).toBe(true)
      expect(readFileSync(lockPath(), 'utf8')).toBe(peerLockContent)
    } finally {
      peer.kill()
    }
  })
})
