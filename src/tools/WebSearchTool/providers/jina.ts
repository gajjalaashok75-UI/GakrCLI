/**
 * Jina Search provider.
 *   GET {base}/{query}?num=10
 * Auth: Authorization: Bearer <key>
 * Headers: Accept: application/json, X-Respond-With: no-content
 *
 * `X-Respond-With: no-content` returns titles, URLs and descriptions without
 * reading every result page, which keeps the call fast and cheap (1 credit
 * instead of 1 per result). Override with JINA_RESPOND_WITH=markdown|text|html
 * when full page content is wanted, or JINA_RESPOND_WITH=off to send no header.
 */

import { getJinaApiKey, getJinaBaseUrl, getJinaRespondWith } from '../../webToolsConfig.js'
import type { SearchHit, SearchInput, SearchProvider } from './types.js'
import {
  applyDomainFilters,
  getMaxResults,
  safeHostname,
  type ProviderOutput,
} from './types.js'

/** Jina caps a single search at 20 results. */
const MAX_RESULTS = 20

/** Content is truncated when Jina returns full pages instead of snippets. */
const MAX_DESCRIPTION_CHARS = 400

function describe(r: any): string | undefined {
  const raw = r?.description ?? r?.snippet ?? r?.content
  if (typeof raw !== 'string' || !raw.trim()) return undefined
  const text = raw.replace(/\s+/g, ' ').trim()
  return text.length > MAX_DESCRIPTION_CHARS
    ? `${text.slice(0, MAX_DESCRIPTION_CHARS - 1)}…`
    : text
}

function mapHit(r: any): SearchHit {
  return {
    title: r?.title ?? r?.url ?? '',
    url: r?.url ?? '',
    description: describe(r),
    published_at: r?.publishedTime ?? r?.published_time,
    source: r?.url ? safeHostname(r.url) : undefined,
  }
}

/** `data` is an array for search results, but a single object for some modes. */
function extractResults(data: any): any[] {
  const raw = data?.data ?? data?.results ?? []
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object') return [raw]
  return []
}

export const jinaProvider: SearchProvider = {
  name: 'jina',

  isConfigured() {
    return Boolean(getJinaApiKey())
  },

  async search(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput> {
    const start = performance.now()
    const apiKey = getJinaApiKey()
    if (!apiKey) {
      throw new Error('Jina is not configured. Set an API key in /web-tools or JINA_API_KEY.')
    }

    const url = new URL(`${getJinaBaseUrl()}/${encodeURIComponent(input.query)}`)
    url.searchParams.set('num', String(Math.min(getMaxResults(input), MAX_RESULTS)))

    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    }
    const respondWith = getJinaRespondWith()
    if (respondWith) headers['X-Respond-With'] = respondWith

    const res = await fetch(url.toString(), { headers, signal })

    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      throw new Error(`Jina search error ${res.status}: ${detail}`)
    }

    const data = await res.json()
    const hits: SearchHit[] = extractResults(data).map(mapHit).filter(hit => hit.url)

    return {
      hits: applyDomainFilters(hits, input),
      providerName: 'jina',
      durationSeconds: (performance.now() - start) / 1000,
    }
  },
}
