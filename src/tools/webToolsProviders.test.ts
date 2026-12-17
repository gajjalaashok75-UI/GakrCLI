import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  getGakrCLIConfigHomeDirOverrideForTesting,
  setGakrCLIConfigHomeDirForTesting,
} from '../utils/envUtils.js'
import { resetWebToolsSettingsCache } from './webToolsConfig.js'
import {
  getWebProvider,
  getWebProviderFieldValue,
  getWebProviders,
  setWebProviderFieldValue,
  WEB_PROVIDERS,
} from './webToolsProviders.js'

let tempDir: string
let previousOverride: string | undefined

beforeEach(() => {
  previousOverride = getGakrCLIConfigHomeDirOverrideForTesting()
  tempDir = mkdtempSync(join(tmpdir(), 'gakrcli-web-providers-'))
  setGakrCLIConfigHomeDirForTesting(tempDir)
  writeFileSync(join(tempDir, 'settings.json'), JSON.stringify({}))
  resetWebToolsSettingsCache()
})

afterEach(() => {
  setGakrCLIConfigHomeDirForTesting(previousOverride)
  resetWebToolsSettingsCache()
  rmSync(tempDir, { recursive: true, force: true })
})

describe('web provider catalog', () => {
  test('lists only keyed or configurable providers for each tool', () => {
    expect(getWebProviders('search').map(provider => provider.id)).toEqual([
      'firecrawl',
      'tavily',
      'exa',
      'jina',
      'linkup',
      'brave',
      'bing',
      'you',
      'mojeek',
      'custom',
    ])
    expect(getWebProviders('fetch').map(provider => provider.id)).toEqual([
      'firecrawl',
      'tavily',
      'exa',
      'jina',
      'linkup',
    ])
    expect(getWebProviders('image').map(provider => provider.id)).toEqual([
      'firecrawl',
      'tavily',
      'brave',
      'bing',
    ])
    expect(getWebProviders('video').map(provider => provider.id)).toEqual([
      'brave',
      'bing',
    ])
  })

  test('never lists keyless backends', () => {
    const ids = WEB_PROVIDERS.map(provider => provider.id)
    expect(ids).not.toContain('duckduckgo')
    expect(ids).not.toContain('bing-html')
    expect(ids).not.toContain('openverse')
    expect(ids).not.toContain('youtube')
    expect(ids).not.toContain('http')
  })

  test('one provider key configures every capability it serves', () => {
    writeFileSync(
      join(tempDir, 'settings.json'),
      JSON.stringify({ firecrawlApiKey: 'fc-key' }),
    )
    resetWebToolsSettingsCache()

    const firecrawl = getWebProvider('firecrawl')
    expect(firecrawl?.isConfigured()).toBe(true)
    expect(firecrawl?.capabilities).toEqual(['search', 'fetch', 'image'])
  })

  test('base URL fields stay empty until saved so defaults do not mark a provider configured', () => {
    const tavily = getWebProvider('tavily')!
    const urlField = tavily.fields.find(field => field.key === 'tavilyEndpointUrl')!
    expect(getWebProviderFieldValue({}, urlField)).toBe('')
    expect(tavily.isConfigured()).toBe(false)
  })

  test('field values parse numbers, uppercase methods, and dash-cleared auth', () => {
    const custom = getWebProvider('custom')!
    const method = custom.fields.find(field => field.key === 'customSearchMethod')!
    const timeout = custom.fields.find(field => field.key === 'customSearchTimeoutSec')!
    const authHeader = custom.fields.find(field => field.key === 'customSearchAuthHeader')!

    let settings = setWebProviderFieldValue({}, method, 'post')
    expect(settings.customSearchMethod).toBe('POST')
    settings = setWebProviderFieldValue(settings, timeout, '45')
    expect(settings.customSearchTimeoutSec).toBe(45)
    settings = setWebProviderFieldValue(settings, authHeader, '-')
    expect(settings.customSearchAuthHeader).toBe('')
  })
})
