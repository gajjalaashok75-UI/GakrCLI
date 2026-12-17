// Isolated updater lock probe: mocked package-manager and process boundaries.
import { mock } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withMockMacro } from '../../src/test/mockMacro.js'

const root = mkdtempSync(join(tmpdir(), 'gakrcli-update-lock-'))
process.env.GAKR_CONFIG_DIR = root
process.env.NODE_ENV = 'test'

const lockPath = join(root, '.update.lock')
let packageManager: 'npm' | 'pnpm' | 'yarn' | 'bun' = 'npm'
let installResult: { stdout: string; stderr: string; code: number; error?: string } = {
  stdout: '',
  stderr: '',
  code: 0,
}
const installs: Array<{ file: string; args: string[] }> = []
const lookups: Array<{ file: string; args: string[] }> = []

const realDebug = {
  ...(await import(`../../src/utils/debug.js?real=${Math.random()}`)),
}
const realLog = {
  ...(await import(`../../src/utils/log.js?real=${Math.random()}`)),
}
const realAnalytics = {
  ...(await import(`../../src/services/analytics/index.js?real=${Math.random()}`)),
}
const realShell = {
  ...(await import(`../../src/utils/shellConfig.js?real=${Math.random()}`)),
}
mock.module('../../src/services/analytics/index.js', () => ({
  ...realAnalytics,
  logEvent: () => {},
}))
mock.module('../../src/utils/debug.js', () => ({
  ...realDebug,
  logForDebugging: () => {},
  logAntError: () => {},
}))
mock.module('../../src/utils/log.js', () => ({
  ...realLog,
  logError: () => {},
}))
mock.module('../../src/utils/shellConfig.js', () => ({
  ...realShell,
  filterGakrCLIAliases: (lines: string[]) => ({ filtered: lines, hadAlias: false }),
  getShellConfigPaths: () => ({}),
  readFileLines: async () => null,
  writeFileLines: async () => {},
}))
const realGpm = {
  ...(await import(`../../src/utils/globalPackageManager.js?real=${Math.random()}`)),
}
mock.module('../../src/utils/globalPackageManager.js', () => ({
  ...realGpm,
  detectGlobalPackageManager: async () => packageManager,
}))
mock.module('../../src/utils/execFileNoThrow.js', () => ({
  execFileNoThrowWithCwd: async (file: string, args: string[]) => {
    if (args.includes('config') || args.includes('pm')) {
      return { stdout: root, stderr: '', code: 0 }
    }
    if (args[0] === 'view') {
      lookups.push({ file, args })
      return { stdout: '2.0.0\n', stderr: '', code: 0 }
    }
    installs.push({ file, args })
    return installResult
  },
}))

try {
  await withMockMacro(
    { PACKAGE_URL: '@gakr-gakr/gakrcli', VERSION: '1.0.0', DISPLAY_VERSION: '1.0.0' },
    async () => {
      const {
        getLatestVersion,
        installGlobalPackage,
      } = await import('../../src/utils/autoUpdater.js')

      // A stale lock must never be stolen, even when its mtime is old.
      writeFileSync(lockPath, '12345')
      utimesSync(lockPath, new Date(0), new Date(0))
      const staleLockStatus = await installGlobalPackage('2.0.0')
      const staleLockPreserved =
        readFileSync(lockPath, 'utf8') === '12345' && installs.length === 0
      rmSync(lockPath, { force: true })

      // An uncertain termination must keep the lock for manual recovery.
      installResult = {
        stdout: '',
        stderr: '',
        code: 1,
        error: 'Command timed out after 100ms',
      }
      const uncertainStatus = await installGlobalPackage('2.0.0')
      const uncertainLockRetained =
        existsSync(lockPath) && readFileSync(lockPath, 'utf8') === String(process.pid)
      const uncertainInstalls = installs.length
      rmSync(lockPath, { force: true })

      // A failed install releases the lock.
      packageManager = 'pnpm'
      installResult = { stdout: '', stderr: 'failed', code: 1 }
      const failedStatus = await installGlobalPackage('2.0.0')
      const failedLockReleased = !existsSync(lockPath)
      const failedInstallCall = installs.at(-1)

      // A successful pnpm install uses pnpm add -g and releases the lock.
      installResult = { stdout: '', stderr: '', code: 0 }
      const successStatus = await installGlobalPackage('2.0.0')
      const successLockReleased = !existsSync(lockPath)
      const successInstallCall = installs.at(-1)

      const stable = await getLatestVersion('stable')
      const latest = await getLatestVersion('latest')

      console.log(
        JSON.stringify({
          staleLockStatus,
          staleLockPreserved,
          uncertainStatus,
          uncertainLockRetained,
          uncertainInstalls,
          failedStatus,
          failedLockReleased,
          failedInstallCall,
          successStatus,
          successLockReleased,
          successInstallCall,
          stable,
          latest,
          lookups,
        }),
      )
    },
  )
} finally {
  rmSync(root, { recursive: true, force: true })
  mock.restore()
}
