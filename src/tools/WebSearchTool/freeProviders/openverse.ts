/**
 * Openverse image backend — a keyless Creative Commons image index
 * (https://api.openverse.org). It aggregates Flickr, Wikimedia, museums and
 * other openly licensed sources, so it keeps returning images when the search
 * engines are blocking scraped traffic.
 */

import { fetchJson, safeHostname } from './http.js'
import type { FreeHit, FreeSearchProvider } from './types.js'

const OPENVERSE_ENDPOINT = 'https://api.openverse.org/v1/images/'
const MAX_PAGE_SIZE = 20

export const openverseProvider: FreeSearchProvider = {
  name: 'openverse',

  async searchImages(query, options) {
    const url = new URL(OPENVERSE_ENDPOINT)
    url.searchParams.set('q', query)
    url.searchParams.set('page_size', String(Math.min(MAX_PAGE_SIZE, options.limit)))

    const data = await fetchJson(url.toString(), {
      providerName: 'openverse',
      signal: options.signal,
      headers: { Accept: 'application/json' },
    })

    const results = Array.isArray(data?.results) ? data.results : []
    const hits: FreeHit[] = []

    for (const entry of results as Array<Record<string, unknown>>) {
      const imageUrl = typeof entry.url === 'string' ? entry.url : undefined
      if (!imageUrl) continue

      const pageUrl =
        typeof entry.foreign_landing_url === 'string' && entry.foreign_landing_url
          ? entry.foreign_landing_url
          : imageUrl
      const title =
        (typeof entry.title === 'string' && entry.title) ||
        safeHostname(pageUrl) ||
        'Image'

      hits.push({
        title,
        url: pageUrl,
        image_url: imageUrl,
        thumbnail_url:
          typeof entry.thumbnail === 'string' && entry.thumbnail
            ? entry.thumbnail
            : imageUrl,
        width: typeof entry.width === 'number' ? entry.width : undefined,
        height: typeof entry.height === 'number' ? entry.height : undefined,
        source: typeof entry.source === 'string' ? entry.source : undefined,
        ...(typeof entry.creator === 'string' && entry.creator
          ? { snippet: `By ${entry.creator}` }
          : {}),
        provider: 'openverse',
      })
      if (hits.length >= options.limit) break
    }

    return hits
  },
}
