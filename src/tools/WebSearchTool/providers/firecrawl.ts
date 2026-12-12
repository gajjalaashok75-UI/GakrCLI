import {
  getFirecrawlApiKey,
  getFirecrawlApiUrl,
} from '../../webToolsConfig.js'
import type { SearchHit, SearchInput, SearchProvider } from './types.js'
import {
  applyDomainFilters,
  getMaxResults,
  safeHostname,
  type ProviderOutput,
} from './types.js'
import { firecrawlSearch } from '../../firecrawl/client.js'

export const firecrawlProvider: SearchProvider = {
  name: 'firecrawl',

  isConfigured() {
    return Boolean(getFirecrawlApiKey()) || Boolean(getFirecrawlApiUrl())
  },

  async search(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput> {
    const start = performance.now()
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

    let query = input.query
    if (input.blocked_domains?.length) {
      const exclusions = input.blocked_domains.map(d => `-site:${d}`).join(' ')
      query = `${query} ${exclusions}`
    }

    const data = await firecrawlSearch(query, {
      apiKey: getFirecrawlApiKey(),
      apiUrl: getFirecrawlApiUrl(),
      limit: getMaxResults(input),
      signal,
    })

    const hits = applyDomainFilters(
      (data.web ?? []).map(r => ({
        title: r.title ?? r.url,
        url: r.url,
        description: r.description,
      })),
      input,
    )

    return {
      hits,
      providerName: 'firecrawl',
      durationSeconds: (performance.now() - start) / 1000,
    }
  },

  async searchImages(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput> {
    const start = performance.now()
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

    const data = await firecrawlSearch(input.query, {
      apiKey: getFirecrawlApiKey(),
      apiUrl: getFirecrawlApiUrl(),
      limit: getMaxResults(input),
      sources: ['images'],
      signal,
    })

    const hits: SearchHit[] = (data.images ?? []).flatMap(image => {
      const pageUrl = image.url ?? image.imageUrl
      if (!pageUrl) return []
      return [
        {
          title: image.title ?? pageUrl,
          url: pageUrl,
          image_url: image.imageUrl,
          thumbnail_url: image.imageUrl,
          width: image.imageWidth,
          height: image.imageHeight,
          source: safeHostname(pageUrl),
        },
      ]
    })

    return {
      hits: applyDomainFilters(hits, input),
      providerName: 'firecrawl',
      durationSeconds: (performance.now() - start) / 1000,
    }
  },
}
