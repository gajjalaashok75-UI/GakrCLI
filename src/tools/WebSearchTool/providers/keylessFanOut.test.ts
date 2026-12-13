/**
 * Parallel keyless stage tests.
 *
 * The keyless backends scrape fixed vendor hosts, so `fetch` is stubbed here —
 * the only way to simulate DuckDuckGo's rate-limit page and Bing's HTML answer
 * without a proxy.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  acquireSharedMutationLock,
  releaseSharedMutationLock,
} from '../../../test/sharedMutationLock.js'
import {
  getGakrCLIConfigHomeDirOverrideForTesting,
  setGakrCLIConfigHomeDirForTesting,
} from '../../../utils/envUtils.js'
import { resetWebToolsSettingsCache } from '../../webToolsConfig.js'
import { runSearch } from './index.js'

const ENV_KEYS = [
  'WEB_SEARCH_PROVIDER',
  'FIRECRAWL_API_KEY',
  'TAVILY_API_KEY',
  'EXA_API_KEY',
  'BRAVE_API_KEY',
  'BING_API_KEY',
  'YOU_API_KEY',
  'JINA_API_KEY',
  'MOJEEK_API_KEY',
  'LINKUP_API_KEY',
] as const

const BING_WEB_HTML = `
<ol id="b_results">
  <li class="b_algo">
    <h2><a href="https://example.net/plain">Bing Plain Result</a></h2>
    <div class="b_caption"><p class="b_lineclamp2">A bing snippet.</p></div>
  </li>
</ol>`

const DDG_WEB_HTML = `
<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fd&amp;rut=1">DuckDuckGo Result</a>
<a class="result__snippet">A duckduckgo snippet.</a>`

const originalFetch = globalThis.fetch
const originalEnv = new Map<string, string | undefined>()
let tempDir: string
let previousOverride: string | undefined
let calls: string[] = []
let routes: Array<{ match: (url: string) => boolean; status?: number; body: string }> = []

function installFetch(): void {
  calls = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input.toString()
    calls.push(url)
    const route = routes.find(candidate => candidate.match(url))
    if (!route) return new Response('not found', { status: 404 })
    return new Response(route.body, { status: route.status ?? 200 })
  }) as unknown as typeof fetch
}

beforeEach(async () => {
  await acquireSharedMutationLock('WebSearchTool/providers/keylessFanOut.test.ts')
  previousOverride = getGakrCLIConfigHomeDirOverrideForTesting()
  tempDir = mkdtempSync(join(tmpdir(), 'gakrcli-keyless-'))
  setGakrCLIConfigHomeDirForTesting(tempDir)
  writeFileSync(join(tempDir, 'settings.json'), JSON.stringify({}))
  resetWebToolsSettingsCache()
  for (const key of ENV_KEYS) {
    originalEnv.set(key, process.env[key])
    delete process.env[key]
  }
  installFetch()
  routes = []
})

afterEach(() => {
  try {
    globalThis.fetch = originalFetch
    for (const key of ENV_KEYS) {
      const value = originalEnv.get(key)
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    originalEnv.clear()
    setGakrCLIConfigHomeDirForTesting(previousOverride)
    resetWebToolsSettingsCache()
    rmSync(tempDir, { recursive: true, force: true })
  } finally {
    releaseSharedMutationLock()
  }
})

describe('parallel keyless stage', () => {
  test('queries both backends and answers with the one that worked', async () => {
    routes = [
      { match: url => url.includes('duckduckgo.com'), status: 202, body: 'anomaly in the request' },
      { match: url => url.includes('bing.com/search'), body: BING_WEB_HTML },
    ]

    const output = await runSearch({ query: 'parallel keyless fanout one' })

    expect(output.providerName).toBe('bing-html')
    expect(output.hits[0]).toMatchObject({
      title: 'Bing Plain Result',
      url: 'https://example.net/plain',
      description: 'A bing snippet.',
      provider: 'bing-html',
    })
    expect(calls.some(url => url.includes('duckduckgo.com'))).toBe(true)
    expect(calls.some(url => url.includes('bing.com/search'))).toBe(true)
    expect(output.notice).toContain('duckduckgo')
    expect(output.notice).toContain('Fell back to bing-html')
  })

  test('merges hits from both backends when both answer', async () => {
    routes = [
      { match: url => url.includes('duckduckgo.com'), body: DDG_WEB_HTML },
      { match: url => url.includes('bing.com/search'), body: BING_WEB_HTML },
    ]

    const output = await runSearch({ query: 'parallel keyless fanout two' })

    const urls = output.hits.map(hit => hit.url).sort()
    expect(urls).toEqual(['https://example.com/d', 'https://example.net/plain'])
    expect(output.providerName).toBe('duckduckgo+bing-html')
    expect(output.notice).toBeUndefined()
  })

  test('reports both backend failures as one combined error', async () => {
    routes = [
      { match: url => url.includes('duckduckgo.com'), status: 202, body: 'anomaly' },
      { match: url => url.includes('bing.com'), status: 429, body: 'slow down' },
    ]

    const error = await runSearch({ query: 'parallel keyless fanout three' }).then(
      () => null,
      (err: Error) => err,
    )

    expect(error).toBeInstanceOf(Error)
    expect(error!.message).toContain('duckduckgo')
    expect(error!.message).toContain('bing-html')
  })

  test('an explicit keyless selection queries only that backend', async () => {
    process.env.WEB_SEARCH_PROVIDER = 'ddg'
    routes = [
      { match: url => url.includes('duckduckgo.com'), body: DDG_WEB_HTML },
      { match: url => url.includes('bing.com/search'), body: BING_WEB_HTML },
    ]

    const output = await runSearch({ query: 'parallel keyless fanout four' })

    expect(output.providerName).toBe('duckduckgo')
    expect(calls.some(url => url.includes('duckduckgo.com'))).toBe(true)
    expect(calls.some(url => url.includes('bing.com'))).toBe(false)
  })

  test('a keyed provider failure falls back to the parallel keyless pass', async () => {
    process.env.WEB_SEARCH_PROVIDER = 'tavily'
    process.env.TAVILY_API_KEY = 'tvly-test'
    routes = [
      { match: url => url.includes('api.tavily.com'), status: 429, body: 'quota exceeded' },
      { match: url => url.includes('duckduckgo.com'), status: 202, body: 'anomaly' },
      { match: url => url.includes('bing.com/search'), body: BING_WEB_HTML },
    ]

    const output = await runSearch({ query: 'parallel keyless fanout five' })

    expect(output.providerName).toBe('bing-html')
    expect(output.hits[0]?.url).toBe('https://example.net/plain')
    expect(output.notice).toContain('tavily')
    expect(output.notice).toContain('Fell back to bing-html')
  })
})
