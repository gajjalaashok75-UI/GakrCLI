import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  getGakrCLIConfigHomeDirOverrideForTesting,
  setGakrCLIConfigHomeDirForTesting,
} from '../utils/envUtils.js'
import {
  getBraveApiKey,
  getBraveBaseUrl,
  getExaBaseUrl,
  getJinaBaseUrl,
  getJinaReaderBaseUrl,
  getLinkupBaseUrl,
  getTavilyApiKey,
  getTavilyBaseUrl,
  getWebFetchHttpTimeoutMs,
  resetWebToolsSettingsCache,
} from './webToolsConfig.js'

const ENV_KEYS = [
  'TAVILY_API_KEY',
  'TAVILY_API_URL',
  'BRAVE_API_KEY',
  'BRAVE_API_BASE_URL',
  'EXA_API_BASE_URL',
  'JINA_API_BASE_URL',
  'JINA_READER_BASE_URL',
  'LINKUP_API_BASE_URL',
] as const

let tempDir: string
let previousOverride: string | undefined
const originalEnv = new Map<string, string | undefined>()

function writeSettings(settings: Record<string, unknown>): void {
  writeFileSync(join(tempDir, 'settings.json'), JSON.stringify(settings))
  resetWebToolsSettingsCache()
}

beforeEach(() => {
  previousOverride = getGakrCLIConfigHomeDirOverrideForTesting()
  tempDir = mkdtempSync(join(tmpdir(), 'gakrcli-web-tools-test-'))
  setGakrCLIConfigHomeDirForTesting(tempDir)
  for (const key of ENV_KEYS) {
    originalEnv.set(key, process.env[key])
    delete process.env[key]
  }
  resetWebToolsSettingsCache()
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = originalEnv.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  originalEnv.clear()
  setGakrCLIConfigHomeDirForTesting(previousOverride)
  resetWebToolsSettingsCache()
  rmSync(tempDir, { recursive: true, force: true })
})

describe('web tool API keys', () => {
  test('fall back to environment variables', () => {
    process.env.TAVILY_API_KEY = 'tvly-env'
    resetWebToolsSettingsCache()
    expect(getTavilyApiKey()).toBe('tvly-env')
  })

  test('prefer the value configured in /web-tools', () => {
    process.env.TAVILY_API_KEY = 'tvly-env'
    writeSettings({ tavilyApiKey: 'tvly-panel' })
    expect(getTavilyApiKey()).toBe('tvly-panel')
  })

  test('are undefined when neither the panel nor the env sets them', () => {
    expect(getBraveApiKey()).toBeUndefined()
  })

  test('pick up a change written by the panel after the cache is refreshed', () => {
    expect(getTavilyApiKey()).toBeUndefined()
    writeSettings({ tavilyApiKey: 'tvly-new' })
    expect(getTavilyApiKey()).toBe('tvly-new')
  })
})

describe('provider base URLs', () => {
  test('default to the hosted APIs', () => {
    expect(getTavilyBaseUrl()).toBe('https://api.tavily.com')
    expect(getExaBaseUrl()).toBe('https://api.exa.ai')
    expect(getBraveBaseUrl()).toBe('https://api.search.brave.com')
    expect(getJinaBaseUrl()).toBe('https://s.jina.ai')
    expect(getJinaReaderBaseUrl()).toBe('https://r.jina.ai')
    expect(getLinkupBaseUrl()).toBe('https://api.linkup.so')
  })

  test('prefer values configured in /web-tools', () => {
    writeSettings({
      tavilyEndpointUrl: 'https://tavily.internal/proxy/',
      exaApiBaseUrl: 'https://exa.internal/',
      braveApiBaseUrl: 'https://brave.internal/',
      jinaApiBaseUrl: 'https://jina.internal/',
      jinaReaderBaseUrl: 'https://reader.internal/',
      linkupApiBaseUrl: 'https://linkup.internal/',
    })
    expect(getTavilyBaseUrl()).toBe('https://tavily.internal/proxy')
    expect(getExaBaseUrl()).toBe('https://exa.internal')
    expect(getBraveBaseUrl()).toBe('https://brave.internal')
    expect(getJinaBaseUrl()).toBe('https://jina.internal')
    expect(getJinaReaderBaseUrl()).toBe('https://reader.internal')
    expect(getLinkupBaseUrl()).toBe('https://linkup.internal')
  })

  test('read environment fallbacks', () => {
    process.env.BRAVE_API_BASE_URL = 'https://brave-env.example/'
    process.env.EXA_API_BASE_URL = 'https://exa-env.example/'
    process.env.JINA_READER_BASE_URL = 'https://reader-env.example/'
    expect(getBraveBaseUrl()).toBe('https://brave-env.example')
    expect(getExaBaseUrl()).toBe('https://exa-env.example')
    expect(getJinaReaderBaseUrl()).toBe('https://reader-env.example')
  })
})

describe('web fetch HTTP fallback', () => {
  test('timeout defaults to 60s and honors the saved value', () => {
    expect(getWebFetchHttpTimeoutMs()).toBe(60_000)
    writeSettings({ webFetchHttpTimeoutMs: 12_345 })
    expect(getWebFetchHttpTimeoutMs()).toBe(12_345)
  })

  test('invalid timeout values fall back to the default', () => {
    writeSettings({ webFetchHttpTimeoutMs: -5 })
    expect(getWebFetchHttpTimeoutMs()).toBe(60_000)
  })
})
