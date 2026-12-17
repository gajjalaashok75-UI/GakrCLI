import { describe, expect, test } from 'bun:test'
import type { AutoUpdaterDisabledReason } from './config.js'

test('global update lock, recovery, package-manager args, and channels', async () => {
  const child = Bun.spawn([
    process.execPath,
    'run',
    `${import.meta.dir}/../../scripts/fixtures/auto-updater-lock.ts`,
  ], {
    cwd: `${import.meta.dir}/../..`,
    env: { ...process.env, NODE_ENV: 'test' },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 12_000,
  })
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  expect(code, stderr).toBe(0)
  const result = JSON.parse(stdout) as {
    staleLockStatus: string
    staleLockPreserved: boolean
    uncertainStatus: string
    uncertainLockRetained: boolean
    uncertainInstalls: number
    failedStatus: string
    failedLockReleased: boolean
    failedInstallCall: { file: string; args: string[] }
    successStatus: string
    successLockReleased: boolean
    successInstallCall: { file: string; args: string[] }
    stable: string
    latest: string
    lookups: Array<{ file: string; args: string[] }>
  }
  expect(result.staleLockStatus).toBe('in_progress')
  expect(result.staleLockPreserved).toBe(true)
  expect(result.uncertainStatus).toBe('termination_uncertain')
  expect(result.uncertainLockRetained).toBe(true)
  expect(result.uncertainInstalls).toBe(1)
  expect(result.failedStatus).toBe('install_failed')
  expect(result.failedLockReleased).toBe(true)
  expect(result.failedInstallCall).toEqual({
    file: 'pnpm',
    args: ['add', '-g', '@gakr-gakr/gakrcli@2.0.0'],
  })
  expect(result.successStatus).toBe('success')
  expect(result.successLockReleased).toBe(true)
  expect(result.successInstallCall).toEqual({
    file: 'pnpm',
    args: ['add', '-g', '@gakr-gakr/gakrcli@2.0.0'],
  })
  expect(result.stable).toBe('2.0.0')
  expect(result.latest).toBe('2.0.0')
  expect(result.lookups.map(lookup => lookup.args)).toContainEqual([
    'view',
    '@gakr-gakr/gakrcli@stable',
    'version',
    '--prefer-online',
  ])
  expect(result.lookups.map(lookup => lookup.args)).toContainEqual([
    'view',
    '@gakr-gakr/gakrcli@latest',
    'version',
    '--prefer-online',
  ])
}, 20_000)

describe('automatic update environment flags', () => {
  test('DISABLE_AUTOUPDATER disables only automatic updates', async () => {
    const previousNodeEnv = process.env.NODE_ENV
    const previousDisable = process.env.DISABLE_AUTOUPDATER
    process.env.NODE_ENV = 'test'
    process.env.DISABLE_AUTOUPDATER = '1'
    try {
      const { getAutoUpdaterDisabledReason } = await import('./config.js')
      const reason: AutoUpdaterDisabledReason | null =
        getAutoUpdaterDisabledReason()
      expect(reason).toEqual({
        type: 'env',
        envVar: 'DISABLE_AUTOUPDATER',
      })
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previousNodeEnv
      if (previousDisable === undefined) delete process.env.DISABLE_AUTOUPDATER
      else process.env.DISABLE_AUTOUPDATER = previousDisable
    }
  }, 20_000)

  test('development mode disables automatic updates', async () => {
    const previousNodeEnv = process.env.NODE_ENV
    const previousDisable = process.env.DISABLE_AUTOUPDATER
    process.env.NODE_ENV = 'development'
    delete process.env.DISABLE_AUTOUPDATER
    try {
      const { getAutoUpdaterDisabledReason } = await import('./config.js')
      expect(getAutoUpdaterDisabledReason()).toEqual({ type: 'development' })
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previousNodeEnv
      if (previousDisable === undefined) delete process.env.DISABLE_AUTOUPDATER
      else process.env.DISABLE_AUTOUPDATER = previousDisable
    }
  }, 20_000)
})
