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
  getTavilyApiKey,
  getTavilyBaseUrl,
  getWebFetchAdapter,
  getWebFetchHttpTimeoutMs,
  getWebSearchAdapterSetting,
  resetWebToolsSettingsCache,
} from './webToolsConfig.js'

const ENV_KEYS = ['TAVILY_API_KEY', 'BRAVE_API_KEY'] as const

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

describe('tavily endpoint', () => {
  test('defaults to the hosted API', () => {
    expect(getTavilyBaseUrl()).toBe('https://api.tavily.com')
  })

  test('normalizes a configured endpoint', () => {
    writeSettings({ tavilyEndpointUrl: 'https://tavily.internal/proxy/' })
    expect(getTavilyBaseUrl()).toBe('https://tavily.internal/proxy')
  })
})

describe('adapter selection', () => {
  test('search adapter defaults to unset (auto chain)', () => {
    expect(getWebSearchAdapterSetting()).toBeUndefined()
  })

  test('search adapter is read from the panel', () => {
    writeSettings({ webSearchAdapter: 'duckduckgo' })
    expect(getWebSearchAdapterSetting()).toBe('duckduckgo')
  })

  test('fetch adapter defaults to tavily and honors http', () => {
    expect(getWebFetchAdapter()).toBe('tavily')
    writeSettings({ webFetchAdapter: 'http' })
    expect(getWebFetchAdapter()).toBe('http')
  })

  test('fetch HTTP timeout defaults to 60s and honors the panel value', () => {
    expect(getWebFetchHttpTimeoutMs()).toBe(60_000)
    writeSettings({ webFetchHttpTimeoutMs: 12_345 })
    expect(getWebFetchHttpTimeoutMs()).toBe(12_345)
  })

  test('invalid timeout values fall back to the default', () => {
    writeSettings({ webFetchHttpTimeoutMs: -5 })
    expect(getWebFetchHttpTimeoutMs()).toBe(60_000)
  })
})
