/**
 * You.com Search API provider.
 *   POST {base}/v1/search  {"query": "...", "count": 10}
 * Auth: X-API-Key: <key>
 *
 * You.com returns up to 100 results per call from a unified web+news index.
 * Its free tier is gone, so this is a keyed-only backend: it is skipped
 * automatically when no key is configured.
 */

import { getYouApiKey, getYouBaseUrl } from '../../webToolsConfig.js'
import type { SearchHit, SearchInput, SearchProvider } from './types.js'
import {
  applyDomainFilters,
  getMaxResults,
  safeHostname,
  type ProviderOutput,
} from './types.js'

/** You.com caps a single call at 100 results. */
const MAX_RESULTS = 100

function mapHit(r: any): SearchHit {
  const snippet = Array.isArray(r?.snippets) ? r.snippets[0] : undefined
  return {
    title: r?.title ?? r?.url ?? '',
    url: r?.url ?? '',
    description: snippet ?? r?.description,
    source: r?.url ? safeHostname(r.url) : undefined,
  }
}

export const youProvider: SearchProvider = {
  name: 'you',

  isConfigured() {
    return Boolean(getYouApiKey())
  },

  async search(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput> {
    const start = performance.now()
    const apiKey = getYouApiKey()
    if (!apiKey) {
      throw new Error('You.com is not configured. Set an API key in /web-tools or YOU_API_KEY.')
    }

    const res = await fetch(`${getYouBaseUrl()}/v1/search`, {
      method: 'POST',
      headers: {
        'X-API-Key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        query: input.query,
        count: Math.min(getMaxResults(input), MAX_RESULTS),
      }),
      signal,
    })

    if (!res.ok) {
      throw new Error(
        `You.com search error ${res.status}: ${await res.text().catch(() => '')}`,
      )
    }

    const data = await res.json()
    const raw = data?.results?.web ?? data?.results ?? []
    const hits: SearchHit[] = (Array.isArray(raw) ? raw : []).map(mapHit).filter(hit => hit.url)

    return {
      hits: applyDomainFilters(hits, input),
      providerName: 'you',
      durationSeconds: (performance.now() - start) / 1000,
    }
  },
}
