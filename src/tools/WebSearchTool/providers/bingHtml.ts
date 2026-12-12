/**
 * Bing keyless web provider — the public result page, not the paid API.
 *
 * DuckDuckGo blocks scraped traffic with a 202 "anomaly" page after a handful
 * of requests, which used to leave web search with no working backend when no
 * API key was configured. This provider sits behind DuckDuckGo in the chain and
 * needs no key.
 */

import { bingFreeProvider } from '../freeProviders/bing.js'
import type { SearchInput, SearchProvider } from './types.js'
import {
  applyDomainFilters,
  getMaxResults,
  type ProviderOutput,
} from './types.js'

export const bingHtmlProvider: SearchProvider = {
  name: 'bing-html',

  isConfigured() {
    // Keyless — always available.
    return true
  },

  async search(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput> {
    const start = performance.now()
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

    const hits = await bingFreeProvider.searchWeb!(input.query, {
      limit: getMaxResults(input),
      signal,
    })

    return {
      hits: applyDomainFilters(
        hits.map(hit => ({
          title: hit.title,
          url: hit.url,
          description: hit.snippet,
          source: hit.source,
        })),
        input,
      ),
      providerName: 'bing-html',
      durationSeconds: (performance.now() - start) / 1000,
    }
  },
}
