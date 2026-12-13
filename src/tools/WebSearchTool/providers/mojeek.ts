/**
 * Mojeek Search API provider.
 *   GET {base}/search?q=...&api_key=...&fmt=json&t=10
 * Auth: api_key query parameter (no Authorization header)
 *
 * Mojeek runs its own independent index and answers JSON when `fmt=json` is
 * set. A rejected key or an exhausted daily allowance comes back as HTTP 200
 * with `response.status` set to an error string, so the status is checked
 * explicitly — otherwise a limit would look like "no results".
 */

import { getMojeekApiKey, getMojeekBaseUrl } from '../../webToolsConfig.js'
import type { SearchHit, SearchInput, SearchProvider } from './types.js'
import {
  applyDomainFilters,
  getMaxResults,
  safeHostname,
  type ProviderOutput,
} from './types.js'

/** Mojeek returns at most 10 results per page. */
const MAX_RESULTS = 10

function mapHit(r: any): SearchHit {
  return {
    title: r?.title ?? r?.url ?? '',
    url: r?.url ?? '',
    description: r?.desc ?? r?.snippet ?? r?.description,
    published_at: r?.date,
    source: r?.url ? safeHostname(r.url) : undefined,
  }
}

export const mojeekProvider: SearchProvider = {
  name: 'mojeek',

  isConfigured() {
    return Boolean(getMojeekApiKey())
  },

  async search(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput> {
    const start = performance.now()
    const apiKey = getMojeekApiKey()
    if (!apiKey) {
      throw new Error('Mojeek is not configured. Set an API key in /web-tools or MOJEEK_API_KEY.')
    }

    const url = new URL(`${getMojeekBaseUrl()}/search`)
    url.searchParams.set('q', input.query)
    url.searchParams.set('api_key', apiKey)
    url.searchParams.set('fmt', 'json')
    url.searchParams.set('t', String(Math.min(getMaxResults(input), MAX_RESULTS)))

    const res = await fetch(url.toString(), {
      headers: { Accept: 'application/json' },
      signal,
    })

    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      throw new Error(`Mojeek search error ${res.status}: ${detail}`)
    }

    const data = await res.json()
    const status = data?.response?.status
    if (typeof status === 'string' && status.toUpperCase() !== 'OK') {
      throw new Error(`Mojeek search error: ${status}`)
    }

    const raw = data?.response?.results ?? data?.results ?? []
    const hits: SearchHit[] = (Array.isArray(raw) ? raw : []).map(mapHit).filter(hit => hit.url)

    return {
      hits: applyDomainFilters(hits, input),
      providerName: 'mojeek',
      durationSeconds: (performance.now() - start) / 1000,
    }
  },
}
