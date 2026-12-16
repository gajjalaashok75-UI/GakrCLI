import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'

const sandbox = mkdtempSync(join(tmpdir(), 'gakr-voice-store-'))
process.env.GAKR_CONFIG_DIR = sandbox

const {
  isModelInstalled,
  manifestDir,
  readManifest,
  removeModel,
  withModelLock,
  writeManifest,
} = await import('./store.js')

beforeAll(() => {
  process.env.GAKR_CONFIG_DIR = sandbox
})

afterAll(() => {
  process.env.GAKR_CONFIG_DIR = sandbox
  rmSync(sandbox, { recursive: true, force: true })
})

const tiny = { id: 'moonshine-tiny', repo: 'onnx-community/moonshine-tiny-ONNX', revision: 'main' }
const base = { id: 'moonshine-base', repo: 'onnx-community/moonshine-base-ONNX', revision: 'main' }

const lockDir = join(sandbox, 'voice-models', '.locks')
const lockFile = (name: string): string => join(lockDir, `${name}.lock`)

function writeLock(
  name: string,
  record: { pid: number; token?: string; createdAt?: string },
): void {
  mkdirSync(lockDir, { recursive: true })
  writeFileSync(
    lockFile(name),
    JSON.stringify({
      token: record.token ?? 'other-token',
      createdAt: record.createdAt ?? new Date().toISOString(),
      ...record,
    }),
    'utf8',
  )
}

function spawnWorker(): { pid: number; kill: () => void; exited: Promise<number> } {
  const child = Bun.spawn(['bun', '-e', 'setInterval(() => {}, 1000)'], {
    stdout: 'ignore',
    stderr: 'ignore',
  })
  return {
    pid: child.pid,
    kill: () => child.kill(),
    exited: child.exited,
  }
}

describe('model store', () => {
  test('a model without a manifest is not installed', async () => {
    expect(await isModelInstalled(tiny)).toBe(false)
    expect(await readManifest(tiny)).toBeNull()
  })

  test('manifest round-trips and marks the model installed', async () => {
    const dir = manifestDir(tiny)
    await writeManifest(dir, {
      modelId: 'moonshine-tiny',
      revision: 'main',
      engineId: 'moonshine-onnx',
      installedAt: new Date().toISOString(),
      sizeBytes: 1234,
      files: [{ path: 'encoder.onnx', bytes: 1234 }],
    })
    expect(await isModelInstalled(tiny)).toBe(true)
    const manifest = await readManifest(tiny)
    expect(manifest?.sizeBytes).toBe(1234)
    expect(manifest?.engineId).toBe('moonshine-onnx')
  })

  test('a manifest for a different model id is rejected', async () => {
    const dir = manifestDir(base)
    await writeManifest(dir, {
      modelId: 'moonshine-tiny',
      revision: 'main',
      engineId: 'moonshine-onnx',
      installedAt: new Date().toISOString(),
      sizeBytes: 1,
      files: [],
    })
    expect(await readManifest(base)).toBeNull()
  })

  test('removing a model deletes its directory', async () => {
    await removeModel(tiny)
    expect(await isModelInstalled(tiny)).toBe(false)
  })

  test('the model lock runs work and is released afterwards', async () => {
    const value = await withModelLock('moonshine-base', async () => 42)
    expect(value).toBe(42)
    const second = await withModelLock('moonshine-base', async () => 43)
    expect(second).toBe(43)
  })

  test('the lock propagates errors and still releases', async () => {
    await expect(
      withModelLock('moonshine-base', async () => {
        throw new Error('inside lock')
      }),
    ).rejects.toThrow('inside lock')
    expect(await withModelLock('moonshine-base', async () => 'ok')).toBe('ok')
  })

  test('two concurrent operations in the same process cannot overlap', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const first = withModelLock('same-process', async () => {
      await gate
      return 'first'
    })
    await expect(
      withModelLock('same-process', async () => 'second'),
    ).rejects.toThrow(/already modifying/)
    release()
    expect(await first).toBe('first')
    expect(await withModelLock('same-process', async () => 'third')).toBe(
      'third',
    )
  })

  test('a live lock owned by another process blocks acquisition', async () => {
    const worker = spawnWorker()
    try {
      writeLock('live-other', { pid: worker.pid })
      await expect(
        withModelLock('live-other', async () => 'never'),
      ).rejects.toThrow(/already modifying/)
    } finally {
      worker.kill()
      await worker.exited
    }
    expect(await withModelLock('live-other', async () => 'after')).toBe('after')
  })

  test('a stale lock left by a dead process is replaced', async () => {
    const worker = spawnWorker()
    const pid = worker.pid
    worker.kill()
    await worker.exited
    writeLock('dead-owner', { pid })
    expect(await withModelLock('dead-owner', async () => 'recovered')).toBe(
      'recovered',
    )
  })

  test('a lock with a live pid but an old heartbeat is treated as stale', async () => {
    const worker = spawnWorker()
    try {
      writeLock('old-heartbeat', { pid: worker.pid })
      const old = (Date.now() - 5 * 60_000) / 1000
      utimesSync(lockFile('old-heartbeat'), old, old)
      expect(await withModelLock('old-heartbeat', async () => 'reused-pid')).toBe(
        'reused-pid',
      )
    } finally {
      worker.kill()
      await worker.exited
    }
  })

  test('two separate processes cannot hold the same lock at once', async () => {
    const storeUrl = pathToFileURL(
      join(process.cwd(), 'src/voice/stt/store.ts'),
    ).href
    const workerCode = `
      try {
        const { withModelLock } = await import(process.env.STORE_URL);
        const result = await withModelLock(process.env.LOCK_NAME, async () => {
          await Bun.write(process.env.WIN_FILE, String(process.pid));
          while (!(await Bun.file(process.env.RELEASE_FILE).exists())) {
            await Bun.sleep(10);
          }
          return 'acquired';
        });
        console.log('RESULT:' + result);
      } catch (error) {
        console.log('ERROR:' + (error instanceof Error ? error.message : String(error)));
        await Bun.write(process.env.WIN_FILE + '.err', String(error && error.stack || error));
      }
    `
    const winFile = join(sandbox, 'race-winner.txt')
    const releaseFile = join(sandbox, 'race-release.txt')
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (typeof value === 'string') env[key] = value
    }
    env.STORE_URL = storeUrl
    env.LOCK_NAME = 'cross-process'
    env.WIN_FILE = winFile
    env.RELEASE_FILE = releaseFile
    env.GAKR_CONFIG_DIR = sandbox
    const workerFile = join(sandbox, 'lock-worker.mjs')
    writeFileSync(workerFile, workerCode, 'utf8')

    const first = Bun.spawn(['bun', workerFile], {
      env,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const deadline = Date.now() + 2500
    while (!existsSync(winFile)) {
      if (Date.now() > deadline) {
        const err = existsSync(winFile + '.err')
          ? readFileSync(winFile + '.err', 'utf8')
          : 'no worker error file'
        throw new Error(`worker never acquired lock: ${err}`)
      }
      await Bun.sleep(10)
    }

    const second = Bun.spawn(['bun', workerFile], {
      env,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const secondOut = await new Response(second.stdout).text()
    expect(await second.exited).toBe(0)
    expect(secondOut).toContain('ERROR:')
    expect(secondOut).toContain('already modifying')

    writeFileSync(releaseFile, 'release', 'utf8')
    const firstOut = await new Response(first.stdout).text()
    expect(await first.exited).toBe(0)
    expect(firstOut).toContain('RESULT:acquired')
    expect(readFileSync(winFile, 'utf8').trim()).toMatch(/^\d+$/)

    expect(await withModelLock('cross-process', async () => 'free')).toBe('free')
  })
})
