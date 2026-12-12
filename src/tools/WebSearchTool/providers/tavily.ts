/**
 * Tavily Search API provider.
 * POST {tavilyEndpointUrl}/search (default https://api.tavily.com)
 * Auth: Authorization: Bearer tvly-xxxx
 *
 * The endpoint is configurable from `/web-tools` so a proxy/gateway can be
 * used instead of the hosted API.
 */

import {
  getTavilyApiKey,
  getTavilyBaseUrl,
} from '../../webToolsConfig.js'
import type { SearchHit, SearchInput, SearchProvider } from './types.js'
import {
  applyDomainFilters,
  getMaxResults,
  safeHostname,
  type ProviderOutput,
} from './types.js'

export const tavilyProvider: SearchProvider = {
  name: 'tavily',

  isConfigured() {
    return Boolean(getTavilyApiKey())
  },

  async search(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput> {
    const start = performance.now()
    const apiKey = getTavilyApiKey()
    if (!apiKey) {
      throw new Error('Tavily is not configured. Set an API key in /web-tools or TAVILY_API_KEY.')
    }

    const res = await fetch(`${getTavilyBaseUrl()}/search`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query: input.query,
        max_results: getMaxResults(input),
        include_answer: false,
      }),
      signal,
    })

    if (!res.ok) {
      throw new Error(`Tavily search error ${res.status}: ${await res.text().catch(() => '')}`)
    }

    const data = await res.json()

    const hits = (data.results ?? []).map((r: any) => ({
      title: r.title ?? '',
      url: r.url ?? '',
      description: r.content ?? r.snippet,
      source: r.url ? safeHostname(r.url) : undefined,
    }))

    return {
      hits: applyDomainFilters(hits, input),
      providerName: 'tavily',
      durationSeconds: (performance.now() - start) / 1000,
    }
  },

  /**
   * Tavily returns image URLs only — no page URL and no size — so each hit is
   * keyed by the image itself. They rank below hits that carry page context.
   */
  async searchImages(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput> {
    const start = performance.now()
    const apiKey = getTavilyApiKey()
    if (!apiKey) {
      throw new Error('Tavily is not configured. Set an API key in /web-tools or TAVILY_API_KEY.')
    }

    const res = await fetch(`${getTavilyBaseUrl()}/search`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query: input.query,
        max_results: getMaxResults(input),
        include_answer: false,
        include_images: true,
        include_image_descriptions: true,
      }),
      signal,
    })

    if (!res.ok) {
      throw new Error(`Tavily image search error ${res.status}: ${await res.text().catch(() => '')}`)
    }

    const data = await res.json()

    const hits: SearchHit[] = (data.images ?? []).flatMap((image: unknown) => {
      const url =
        typeof image === 'string' ? image : (image as { url?: string })?.url
      if (!url) return []
      const description =
        typeof image === 'string'
          ? undefined
          : (image as { description?: string }).description
      return [
        {
          title: description ?? safeHostname(url) ?? url,
          url,
          image_url: url,
          thumbnail_url: url,
          description,
          source: safeHostname(url),
        },
      ]
    })

    return {
      hits: applyDomainFilters(hits, input),
      providerName: 'tavily',
      durationSeconds: (performance.now() - start) / 1000,
    }
  },
}
