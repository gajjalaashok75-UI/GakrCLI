import { describe, expect, test } from 'bun:test'
import { homedir, tmpdir } from 'os'
import { join, resolve, sep } from 'path'
import {
  convertToSandboxRuntimeConfig,
  SandboxManager,
} from './sandbox-adapter'

describe('SandboxManager adapter', () => {
  test('always exposes a safe sandbox stderr annotation helper', () => {
    expect(typeof SandboxManager.annotateStderrWithSandboxFailures).toBe('function')
    expect(SandboxManager.annotateStderrWithSandboxFailures('ls', 'output')).toBeString()
  })
})

describe('sandbox denyWrite for an explicit config home', () => {
  const withConfigDir = (value: string | undefined, fn: () => void) => {
    const previous = process.env.GAKR_CONFIG_DIR
    try {
      if (value === undefined) delete process.env.GAKR_CONFIG_DIR
      else process.env.GAKR_CONFIG_DIR = value
      fn()
    } finally {
      if (previous === undefined) delete process.env.GAKR_CONFIG_DIR
      else process.env.GAKR_CONFIG_DIR = previous
    }
  }

  test('denies the configured config home root', () => {
    const configDir = join(tmpdir(), 'gakrcli-config-home')
    withConfigDir(configDir, () => {
      const { denyWrite } = convertToSandboxRuntimeConfig({}).filesystem
      expect(denyWrite).toContain(resolve(configDir))
    })
  })

  test('denies a relative config home override', () => {
    withConfigDir('./relative gakrcli config', () => {
      const { denyWrite } = convertToSandboxRuntimeConfig({}).filesystem
      const root = resolve('./relative gakrcli config')
      expect(denyWrite).toContain(root)
      expect(denyWrite).toContain(join(root, 'settings.json'))
    })
  })

  test('denies the NFC-normalized config home root', () => {
    const tempRoot = tmpdir()
    const decomposed = join(tempRoot, 'cafe\u0301-config')
    withConfigDir(decomposed, () => {
      const { denyWrite } = convertToSandboxRuntimeConfig({}).filesystem
      const root = resolve(tempRoot, 'caf\u00e9-config')
      expect(denyWrite).toContain(root)
      expect(denyWrite).not.toContain(resolve(decomposed))
    })
  })

  test('leaves the default home alone when the override is unset or empty', () => {
    const defaultRoot = resolve(join(homedir(), '.gakrcli').normalize('NFC'))
    withConfigDir(undefined, () => {
      const unset = convertToSandboxRuntimeConfig({}).filesystem.denyWrite
      expect(unset).not.toContain(defaultRoot)
    })
    withConfigDir('', () => {
      const empty = convertToSandboxRuntimeConfig({}).filesystem.denyWrite
      expect(empty).not.toContain(defaultRoot)
    })
  })

  test('root deny covers non-settings config state', () => {
    const configDir = join(tmpdir(), 'gakrcli-config-state')
    withConfigDir(configDir, () => {
      const { denyWrite } = convertToSandboxRuntimeConfig({}).filesystem
      const configHome = resolve(configDir)
      const representativePaths = [
        join(configHome, 'agents', 'helper.md'),
        join(configHome, 'commands', 'helper.md'),
        join(configHome, 'skills', 'helper', 'SKILL.md'),
        join(configHome, 'plugins', 'helper', 'hooks', 'hooks.json'),
      ]
      for (const configHomePath of representativePaths) {
        expect(
          denyWrite.some(
            deniedRoot =>
              configHomePath === deniedRoot ||
              configHomePath.startsWith(`${deniedRoot}${sep}`),
          ),
        ).toBe(true)
      }
    })
  })
})

