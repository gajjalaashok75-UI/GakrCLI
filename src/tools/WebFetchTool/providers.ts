/**
 * Configured fetch providers for WebFetchTool.
 *
 * A provider that is configured in `/web-tools` is picked at random. On failure
 * the remaining configured providers are tried, then WebFetchTool falls back to
 * direct HTTP.
 */

import { createCombinedAbortSignal } from '../../utils/combinedAbortSignal.js'
import { firecrawlScrape } from '../firecrawl/client.js'
import {
  getExaApiKey,
  getExaBaseUrl,
  getFirecrawlApiKey,
  getFirecrawlApiUrl,
  getJinaApiKey,
  getJinaReaderBaseUrl,
  getLinkupApiKey,
  getLinkupBaseUrl,
  getTavilyApiKey,
  getTavilyBaseUrl,
  getWebFetchHttpTimeoutMs,
} from '../webToolsConfig.js'
import { shuffleProviders } from '../webToolsProviders.js'

export interface FetchProviderResult {
  markdown: string
  bytes: number
  providerName: string
}

export interface FetchProvider {
  name: string
  isConfigured(): boolean
  fetch(url: string, signal?: AbortSignal): Promise<FetchProviderResult>
}

function toResult(
  name: string,
  markdown: string,
): FetchProviderResult {
  if (!markdown.trim()) {
    throw new Error(`${name} returned no content.`)
  }
  return {
    markdown,
    bytes: Buffer.byteLength(markdown),
    providerName: name,
  }
}

async function fetchFirecrawl(
  url: string,
  signal?: AbortSignal,
): Promise<FetchProviderResult> {
  const result = await firecrawlScrape(url, {
    apiKey: getFirecrawlApiKey(),
    apiUrl: getFirecrawlApiUrl(),
    formats: ['markdown'],
    signal,
  })
  return toResult('firecrawl', result.markdown ?? '')
}

async function fetchTavily(
  url: string,
  signal?: AbortSignal,
): Promise<FetchProviderResult> {
  const apiKey = getTavilyApiKey()
  if (!apiKey) {
    throw new Error('Tavily is not configured. Set an API key in /web-tools.')
  }

  const res = await fetch(`${getTavilyBaseUrl()}/extract`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ urls: [url] }),
    signal,
  })

  if (!res.ok) {
    throw new Error(
      `Tavily extract error ${res.status}: ${await res.text().catch(() => '')}`,
    )
  }

  const data = await res.json()
  const markdown: string = data.results?.[0]?.raw_content ?? ''
  return toResult('tavily', markdown)
}

async function fetchExa(
  url: string,
  signal?: AbortSignal,
): Promise<FetchProviderResult> {
  const apiKey = getExaApiKey()
  if (!apiKey) {
    throw new Error('Exa is not configured. Set an API key in /web-tools.')
  }

  const res = await fetch(`${getExaBaseUrl()}/contents`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
    },
    body: JSON.stringify({ urls: [url], text: true }),
    signal,
  })

  if (!res.ok) {
    throw new Error(
      `Exa contents error ${res.status}: ${await res.text().catch(() => '')}`,
    )
  }

  const data = await res.json()
  const item = data.results?.[0] ?? data.contents?.[0]
  const markdown: string = item?.text ?? item?.content ?? item?.markdown ?? ''
  return toResult('exa', markdown)
}

async function fetchJina(
  url: string,
  signal?: AbortSignal,
): Promise<FetchProviderResult> {
  const apiKey = getJinaApiKey()
  if (!apiKey) {
    throw new Error('Jina is not configured. Set an API key in /web-tools.')
  }

  const res = await fetch(`${getJinaReaderBaseUrl()}/${url}`, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
      'X-Return-Format': 'markdown',
    },
    signal,
  })

  if (!res.ok) {
    throw new Error(
      `Jina Reader error ${res.status}: ${await res.text().catch(() => '')}`,
    )
  }

  const raw = await res.text()
  let markdown = raw
  try {
    const data = JSON.parse(raw)
    markdown =
      data?.data?.content ??
      data?.content ??
      data?.data?.text ??
      data?.text ??
      raw
  } catch {
    // Plain markdown response.
  }
  return toResult('jina', typeof markdown === 'string' ? markdown : raw)
}

async function fetchLinkup(
  url: string,
  signal?: AbortSignal,
): Promise<FetchProviderResult> {
  const apiKey = getLinkupApiKey()
  if (!apiKey) {
    throw new Error('Linkup is not configured. Set an API key in /web-tools.')
  }

  const res = await fetch(`${getLinkupBaseUrl()}/v1/fetch`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ url, includeRawContent: false }),
    signal,
  })

  if (!res.ok) {
    throw new Error(
      `Linkup fetch error ${res.status}: ${await res.text().catch(() => '')}`,
    )
  }

  const data = await res.json()
  const markdown: string = data.markdown ?? data.content ?? data.data?.markdown ?? ''
  return toResult('linkup', markdown)
}

const FETCH_PROVIDERS: FetchProvider[] = [
  {
    name: 'firecrawl',
    isConfigured: () =>
      Boolean(getFirecrawlApiKey()) || Boolean(getFirecrawlApiUrl()),
    fetch: fetchFirecrawl,
  },
  {
    name: 'tavily',
    isConfigured: () => Boolean(getTavilyApiKey()),
    fetch: fetchTavily,
  },
  {
    name: 'exa',
    isConfigured: () => Boolean(getExaApiKey()),
    fetch: fetchExa,
  },
  {
    name: 'jina',
    isConfigured: () => Boolean(getJinaApiKey()),
    fetch: fetchJina,
  },
  {
    name: 'linkup',
    isConfigured: () => Boolean(getLinkupApiKey()),
    fetch: fetchLinkup,
  },
]

export function getConfiguredFetchProviders(): FetchProvider[] {
  return FETCH_PROVIDERS.filter(provider => provider.isConfigured())
}

export interface FetchFailure {
  provider: string
  error: Error
}

export interface ConfiguredFetchOutcome {
  result?: FetchProviderResult
  failures: FetchFailure[]
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function fetchWithConfiguredProvider(
  url: string,
  signal?: AbortSignal,
  random: () => number = Math.random,
): Promise<ConfiguredFetchOutcome> {
  const providers = shuffleProviders(getConfiguredFetchProviders(), random)
  const failures: FetchFailure[] = []

  for (const provider of providers) {
    const { signal: combinedSignal, cleanup } = createCombinedAbortSignal(
      signal,
      { timeoutMs: getWebFetchHttpTimeoutMs() },
    )
    try {
      const result = await provider.fetch(url, combinedSignal)
      return { result, failures }
    } catch (error) {
      if (signal?.aborted) {
        throw error
      }
      const failure = error instanceof Error ? error : new Error(errorMessage(error))
      failures.push({ provider: provider.name, error: failure })
      console.error(
        `[web-fetch] ${provider.name} failed: ${failure.message}`,
      )
    } finally {
      cleanup()
    }
  }

  return { failures }
}

export function describeFetchFailures(
  failures: FetchFailure[],
  used: string,
): string | undefined {
  if (failures.length === 0) return undefined
  const details = failures
    .map(failure => `${failure.provider} failed (${errorMessage(failure.error)})`)
    .join('; ')
  return `${details}; used ${used} instead.`
}
