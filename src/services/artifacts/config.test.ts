import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  getGakrCLIConfigHomeDirOverrideForTesting,
  setGakrCLIConfigHomeDirForTesting,
} from '../../utils/envUtils.js'
import {
  getArtifactProviderProject,
  getArtifactProviderToken,
  isArtifactProviderConfigured,
  resetArtifactSettingsCache,
} from './config.js'

let tempDir: string
let previousOverride: string | undefined

beforeEach(() => {
  previousOverride = getGakrCLIConfigHomeDirOverrideForTesting()
  tempDir = mkdtempSync(join(tmpdir(), 'gakrcli-artifacts-config-test-'))
  setGakrCLIConfigHomeDirForTesting(tempDir)
  resetArtifactSettingsCache()
  delete process.env.GAKR_ARTIFACT_NETLIFY_TOKEN
  delete process.env.GAKR_ARTIFACT_VERCEL_TOKEN
})

afterEach(() => {
  setGakrCLIConfigHomeDirForTesting(previousOverride)
  resetArtifactSettingsCache()
  rmSync(tempDir, { recursive: true, force: true })
})

test('reads saved artifact settings before environment fallback', () => {
  writeFileSync(
    join(tempDir, 'settings.json'),
    JSON.stringify({
      artifactNetlifyToken: 'saved-netlify',
      artifactNetlifySite: 'my-site',
    }),
  )
  process.env.GAKR_ARTIFACT_NETLIFY_TOKEN = 'env-netlify'

  expect(getArtifactProviderToken('netlify')).toBe('saved-netlify')
  expect(getArtifactProviderProject('netlify')).toBe('my-site')
  expect(isArtifactProviderConfigured('netlify')).toBe(true)
  expect(getArtifactProviderToken('vercel')).toBeUndefined()
})

test('falls back to provider env token when settings are absent', () => {
  process.env.GAKR_ARTIFACT_VERCEL_TOKEN = 'env-vercel'

  expect(getArtifactProviderToken('vercel')).toBe('env-vercel')
  expect(isArtifactProviderConfigured('vercel')).toBe(true)
  expect(isArtifactProviderConfigured('netlify')).toBe(false)
})
