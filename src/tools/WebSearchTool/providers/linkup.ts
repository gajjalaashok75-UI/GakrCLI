/**
 * Linkup Search provider.
 *   POST {base}/v1/search
 *   {"q": "...", "depth": "standard", "outputType": "searchResults", "maxResults": 10}
 * Auth: Authorization: Bearer <key>
 *
 * `outputType` is required by the API: without "searchResults" Linkup answers
 * with a sourced answer (or rejects the call), never with a result list.
 * Domain restrictions are sent upstream, so Linkup filters before it spends
 * its search budget.
 */

import { getLinkupApiKey, getLinkupBaseUrl } from '../../webToolsConfig.js'
import type { SearchHit, SearchInput, SearchProvider } from './types.js'
import {
  applyDomainFilters,
  getMaxResults,
  safeHostname,
  type ProviderOutput,
} from './types.js'

/** Linkup accepts up to 100 domains per request. */
const MAX_DOMAINS = 100

function mapHit(r: any): SearchHit {
  return {
    title: r?.name ?? r?.title ?? r?.url ?? '',
    url: r?.url ?? '',
    description: r?.content ?? r?.snippet ?? r?.description,
    published_at: r?.publishedAt,
    source: r?.url ? safeHostname(r.url) : undefined,
  }
}

export const linkupProvider: SearchProvider = {
  name: 'linkup',

  isConfigured() {
    return Boolean(getLinkupApiKey())
  },

  async search(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput> {
    const start = performance.now()
    const apiKey = getLinkupApiKey()
    if (!apiKey) {
      throw new Error('Linkup is not configured. Set an API key in /web-tools or LINKUP_API_KEY.')
    }

    const body: Record<string, unknown> = {
      q: input.query,
      depth: 'standard',
      outputType: 'searchResults',
      maxResults: getMaxResults(input),
    }
    if (input.allowed_domains?.length) {
      body.includeDomains = input.allowed_domains.slice(0, MAX_DOMAINS)
    }
    if (input.blocked_domains?.length) {
      body.excludeDomains = input.blocked_domains.slice(0, MAX_DOMAINS)
    }

    const res = await fetch(`${getLinkupBaseUrl()}/v1/search`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    })

    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      throw new Error(`Linkup search error ${res.status}: ${detail}`)
    }

    const data = await res.json()
    const raw = data?.results ?? []
    const hits: SearchHit[] = (Array.isArray(raw) ? raw : []).map(mapHit).filter(hit => hit.url)

    return {
      hits: applyDomainFilters(hits, input),
      providerName: 'linkup',
      durationSeconds: (performance.now() - start) / 1000,
    }
  },
}
