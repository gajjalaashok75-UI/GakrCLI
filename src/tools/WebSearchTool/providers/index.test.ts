import { describe, expect, test, beforeEach, afterEach, mock } from 'bun:test'
import {
  acquireSharedMutationLock,
  releaseSharedMutationLock,
} from '../../../test/sharedMutationLock.js'

// `getProviderMode()` reads `/web-tools` settings from disk, which are not
// part of this test. Pin that lookup to "unset" so the env-var assertions
// below are deterministic. Spread the real module so nothing else is stubbed.
const nonce = `${Date.now()}-${Math.random()}`
const realWebToolsConfig = {
  ...(await import('../../webToolsConfig.js?real=' + nonce)),
}
/** Set by ordering tests to pin the saved priority list. */
let mockOrder: string[] | undefined
mock.module('../../webToolsConfig.js', () => ({
  ...realWebToolsConfig,
  getWebSearchAdapterSetting: () => undefined,
  getWebSearchOrder: () => mockOrder ?? realWebToolsConfig.getWebSearchOrder(),
}))

const {
  getProviderMode,
  getProviderChain,
  getAvailableProviders,
  getConfiguredApiProviders,
  isQuotaOrBillingError,
  buildFallbackNotice,
  runSearch,
} = await import('./index.js')

const originalFetch = globalThis.fetch

const savedEnv = {
  WEB_SEARCH_PROVIDER: process.env.WEB_SEARCH_PROVIDER,
  FIRECRAWL_API_KEY: process.env.FIRECRAWL_API_KEY,
  FIRECRAWL_API_URL: process.env.FIRECRAWL_API_URL,
  TAVILY_API_KEY: process.env.TAVILY_API_KEY,
  EXA_API_KEY: process.env.EXA_API_KEY,
  BRAVE_API_KEY: process.env.BRAVE_API_KEY,
  BING_API_KEY: process.env.BING_API_KEY,
  YOU_API_KEY: process.env.YOU_API_KEY,
  JINA_API_KEY: process.env.JINA_API_KEY,
  MOJEEK_API_KEY: process.env.MOJEEK_API_KEY,
  LINKUP_API_KEY: process.env.LINKUP_API_KEY,
  WEB_SEARCH_API: process.env.WEB_SEARCH_API,
  WEB_PROVIDER: process.env.WEB_PROVIDER,
  WEB_KEY: process.env.WEB_KEY,
}

function restoreEnv() {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

function clearApiKeys() {
  for (const key of [
    'FIRECRAWL_API_KEY',
    'FIRECRAWL_API_URL',
    'TAVILY_API_KEY',
    'EXA_API_KEY',
    'BRAVE_API_KEY',
    'BING_API_KEY',
    'YOU_API_KEY',
    'JINA_API_KEY',
    'MOJEEK_API_KEY',
    'LINKUP_API_KEY',
    'WEB_SEARCH_API',
    'WEB_PROVIDER',
    'WEB_KEY',
  ]) {
    delete process.env[key]
  }
}

beforeEach(async () => {
  await acquireSharedMutationLock('WebSearchTool/providers/index.test.ts')
  clearApiKeys()
  mockOrder = undefined
})

afterEach(() => {
  try {
    restoreEnv()
    globalThis.fetch = originalFetch
  } finally {
    releaseSharedMutationLock()
  }
})

// ---------------------------------------------------------------------------
// getProviderMode
// ---------------------------------------------------------------------------

describe('getProviderMode', () => {
  test('returns auto by default', () => {
    delete process.env.WEB_SEARCH_PROVIDER
    expect(getProviderMode()).toBe('auto')
  })

  test.each(['firecrawl', 'tavily', 'exa', 'brave', 'bing', 'ddg'] as const)(
    'returns the explicitly configured mode %s',
    mode => {
      process.env.WEB_SEARCH_PROVIDER = mode
      expect(getProviderMode()).toBe(mode)
    },
  )

  test('maps the /web-tools display name duckduckgo to ddg', () => {
    process.env.WEB_SEARCH_PROVIDER = 'duckduckgo'
    expect(getProviderMode()).toBe('ddg')
  })

  test('falls back to auto for unknown or removed modes', () => {
    for (const mode of ['nonexistent_provider', 'native']) {
      process.env.WEB_SEARCH_PROVIDER = mode
      expect(getProviderMode()).toBe('auto')
    }
  })

  test('accepts the restored providers as explicit modes', () => {
    for (const mode of ['you', 'jina', 'mojeek', 'linkup']) {
      process.env.WEB_SEARCH_PROVIDER = mode
      expect(getProviderMode()).toBe(mode)
    }
  })
})

// ---------------------------------------------------------------------------
// getProviderChain
// ---------------------------------------------------------------------------

describe('getProviderChain', () => {
  test('auto mode always ends with the keyless fallbacks', () => {
    const chain = getProviderChain('auto')
    expect(chain.map(p => p.name)).toEqual(['duckduckgo', 'bing-html'])
  })

  test('auto mode tries configured API providers before DuckDuckGo', () => {
    process.env.TAVILY_API_KEY = 'test-key'
    expect(getProviderChain('auto').map(p => p.name)).toEqual([
      'tavily',
      'duckduckgo',
      'bing-html',
    ])
  })

  test('auto mode keeps registry priority order', () => {
    process.env.TAVILY_API_KEY = 'test-key'
    process.env.BRAVE_API_KEY = 'test-key'
    process.env.BING_API_KEY = 'test-key'
    expect(getProviderChain('auto').map(p => p.name)).toEqual([
      'tavily',
      'brave',
      'bing',
      'duckduckgo',
      'bing-html',
    ])
  })

  test('explicit configured provider falls back to the keyless backends', () => {
    process.env.EXA_API_KEY = 'test-key'
    expect(getProviderChain('exa').map(p => p.name)).toEqual([
      'exa',
      'duckduckgo',
      'bing-html',
    ])
  })

  test('explicit provider without a key resolves to the keyless backends', () => {
    expect(getProviderChain('exa').map(p => p.name)).toEqual([
      'duckduckgo',
      'bing-html',
    ])
  })

  test('ddg mode returns only DuckDuckGo', () => {
    expect(getProviderChain('ddg').map(p => p.name)).toEqual(['duckduckgo'])
  })

  test('does not include a custom provider anymore', () => {
    expect(getProviderChain('auto').some(p => p.name === 'custom')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// getAvailableProviders / getConfiguredApiProviders
// ---------------------------------------------------------------------------

describe('provider availability', () => {
  test('the keyless backends are always available without any key', () => {
    expect(getAvailableProviders().map(p => p.name)).toEqual([
      'duckduckgo',
      'bing-html',
    ])
    expect(getConfiguredApiProviders()).toEqual([])
  })

  test('a configured provider key makes that provider available', () => {
    process.env.BRAVE_API_KEY = 'test-key'
    expect(getConfiguredApiProviders().map(p => p.name)).toEqual(['brave'])
    expect(getAvailableProviders().map(p => p.name)).toEqual([
      'brave',
      'duckduckgo',
      'bing-html',
    ])
  })

  test('auto mode follows the saved priority order', () => {
    process.env.BRAVE_API_KEY = 'brave-key'
    process.env.TAVILY_API_KEY = 'tavily-key'
    mockOrder = ['tavily', 'brave']

    expect(getConfiguredApiProviders().map(p => p.name)).toEqual(['tavily', 'brave'])
    expect(getProviderChain('auto').map(p => p.name)).toEqual([
      'tavily',
      'brave',
      'duckduckgo',
      'bing-html',
    ])
  })

  test('auto mode skips providers without a key but keeps the order', () => {
    process.env.BRAVE_API_KEY = 'brave-key'
    process.env.EXA_API_KEY = 'exa-key'
    mockOrder = ['exa', 'tavily', 'brave']

    expect(getProviderChain('auto').map(p => p.name)).toEqual([
      'exa',
      'brave',
      'duckduckgo',
      'bing-html',
    ])
  })

  test('a provider missing from the saved order still runs, last', () => {
    process.env.BRAVE_API_KEY = 'brave-key'
    process.env.LINKUP_API_KEY = 'linkup-key'
    // Saved before Linkup existed.
    mockOrder = ['brave']

    expect(getProviderChain('auto').map(p => p.name)).toEqual([
      'brave',
      'linkup',
      'duckduckgo',
      'bing-html',
    ])
  })

  test('explicit selection ignores the saved order', () => {
    process.env.BRAVE_API_KEY = 'brave-key'
    process.env.TAVILY_API_KEY = 'tavily-key'
    mockOrder = ['tavily', 'brave']

    expect(getProviderChain('brave').map(p => p.name)).toEqual([
      'brave',
      'duckduckgo',
      'bing-html',
    ])
    expect(getProviderChain('tavily').map(p => p.name)).toEqual([
      'tavily',
      'duckduckgo',
      'bing-html',
    ])
  })

  test('a configured custom endpoint never joins auto mode', () => {
    process.env.WEB_SEARCH_API = 'https://search.example.com/search'
    process.env.BRAVE_API_KEY = 'brave-key'

    expect(getAvailableProviders().map(p => p.name)).not.toContain('custom')
    expect(getProviderChain('auto').map(p => p.name)).not.toContain('custom')
    expect(getProviderChain('custom').map(p => p.name)).toEqual([
      'custom',
      'duckduckgo',
      'bing-html',
    ])
  })
})

// ---------------------------------------------------------------------------
// Fallback detection / notice
// ---------------------------------------------------------------------------

describe('isQuotaOrBillingError', () => {
  test('treats HTTP limit and auth statuses as fallback-worthy', () => {
    for (const status of [401, 402, 403, 429]) {
      expect(isQuotaOrBillingError(new Error(`search error ${status}: nope`))).toBe(true)
    }
  })

  test('treats quota/billing wording as fallback-worthy', () => {
    for (const message of [
      'quota exceeded',
      'rate limit reached',
      'insufficient credits',
      'billing problem on account',
      'payment required',
    ]) {
      expect(isQuotaOrBillingError(new Error(message))).toBe(true)
    }
  })

  test('does not treat unrelated network errors as quota errors', () => {
    expect(isQuotaOrBillingError(new Error('fetch failed: ENOTFOUND'))).toBe(false)
    expect(isQuotaOrBillingError(new Error('request timed out'))).toBe(false)
  })
})

describe('buildFallbackNotice', () => {
  test('names the failed provider, the reason, and the provider used', () => {
    const notice = buildFallbackNotice(
      'tavily',
      new Error('429 Too Many Requests'),
      'duckduckgo',
    )
    expect(notice).toContain('tavily')
    expect(notice).toContain('limit or has a billing problem')
    expect(notice).toContain('Fell back to duckduckgo')
  })

  test('calls out an invalid API key instead of a billing problem', () => {
    const notice = buildFallbackNotice(
      'tavily',
      new Error('401 Unauthorized: missing or invalid API key.'),
      'duckduckgo',
    )
    expect(notice).toContain('rejected its API key')
    expect(notice).not.toContain('billing')
  })

  test('uses generic wording for non-limit failures', () => {
    const notice = buildFallbackNotice(
      'brave',
      new Error('fetch failed'),
      'duckduckgo',
    )
    expect(notice).toContain('failed')
    expect(notice).not.toContain('billing')
  })
})

// ---------------------------------------------------------------------------
// runSearch
// ---------------------------------------------------------------------------

describe('runSearch', () => {
  test('AbortError stops the chain immediately', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(
      runSearch({ query: 'test' }, controller.signal),
    ).rejects.toThrow()
  })

  test('a selected provider hitting its limit falls back to DuckDuckGo with a notice', async () => {
    process.env.WEB_SEARCH_PROVIDER = 'tavily'
    process.env.TAVILY_API_KEY = 'tvly-test'

    globalThis.fetch = (async (input: any) => {
      const url = String(input)
      if (url.includes('api.tavily.com')) {
        return new Response('quota exceeded for this plan', { status: 429 })
      }
      return new Response(
        `<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fd&amp;rut=1">Example</a>`,
        { status: 200 },
      )
    }) as unknown as typeof fetch

    const out = await runSearch({ query: 'q' })

    expect(out.providerName).toBe('duckduckgo')
    expect(out.hits.map(h => h.url)).toEqual(['https://example.com/d'])
    expect(out.notice).toContain('tavily')
    expect(out.notice).toContain('Fell back to duckduckgo')
  })

  test('a selected provider without a key uses DuckDuckGo and says why', async () => {
    process.env.WEB_SEARCH_PROVIDER = 'bing'
    globalThis.fetch = (async () =>
      new Response(
        `<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fb&amp;rut=1">Example</a>`,
        { status: 200 },
      )) as unknown as typeof fetch

    const out = await runSearch({ query: 'q' })

    expect(out.providerName).toBe('duckduckgo')
    expect(out.notice).toContain('bing is not configured')
    expect(out.notice).toContain('DuckDuckGo')
  })
})
