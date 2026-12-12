/**
 * YouTube video backend.
 *
 * YouTube's result page embeds the whole result set as `ytInitialData` JSON,
 * so no API key is needed. The `sp=EgIQAQ%3D%3D` parameter restricts the page
 * to videos only. Duration filtering happens here because combining the
 * video-only filter with a duration filter needs a hand-built protobuf.
 */

import {
  extractBalancedJson,
  fetchText,
  isBlockedResponse,
  stripTags,
} from './http.js'
import type {
  FreeHit,
  FreeSearchOptions,
  FreeSearchProvider,
} from './types.js'

const YOUTUBE_SEARCH = 'https://www.youtube.com/results'
const VIDEOS_ONLY_PARAM = 'EgIQAQ%3D%3D'

interface VideoRenderer {
  videoId?: string
  title?: { runs?: Array<{ text?: string }> }
  lengthText?: { simpleText?: string }
  publishedTimeText?: { simpleText?: string }
  viewCountText?: { simpleText?: string }
  ownerText?: { runs?: Array<{ text?: string }> }
  thumbnail?: { thumbnails?: Array<{ url?: string }> }
  descriptionSnippet?: { runs?: Array<{ text?: string }> }
  detailedMetadataSnippets?: Array<{
    snippetText?: { runs?: Array<{ text?: string }> }
  }>
}

function collectVideoRenderers(node: unknown, found: VideoRenderer[]): void {
  if (!node || typeof node !== 'object') return
  const record = node as Record<string, unknown>
  const renderer = record.videoRenderer as VideoRenderer | undefined
  if (renderer?.videoId) found.push(renderer)
  for (const value of Object.values(record)) {
    collectVideoRenderers(value, found)
  }
}

function joinRuns(runs: Array<{ text?: string }> | undefined): string | undefined {
  if (!runs?.length) return undefined
  const text = runs.map(run => run.text ?? '').join('').trim()
  return text || undefined
}

function parseViewCount(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const match = /([\d.,]+)\s*([KMB])?/i.exec(raw)
  if (!match) return undefined
  const value = Number(match[1]!.replace(/,/g, ''))
  if (!Number.isFinite(value)) return undefined
  const scale = match[2]?.toUpperCase()
  const multiplier = scale === 'K' ? 1e3 : scale === 'M' ? 1e6 : scale === 'B' ? 1e9 : 1
  return Math.round(value * multiplier)
}

export function parseYouTubeResults(html: string, limit: number): FreeHit[] {
  const markerIndex = html.indexOf('ytInitialData')
  if (markerIndex === -1) return []

  const json = extractBalancedJson(html, markerIndex)
  if (!json) return []

  let data: unknown
  try {
    data = JSON.parse(json)
  } catch {
    return []
  }

  const renderers: VideoRenderer[] = []
  collectVideoRenderers(data, renderers)

  const hits: FreeHit[] = []
  const seen = new Set<string>()

  for (const renderer of renderers) {
    const videoId = renderer.videoId
    const title = joinRuns(renderer.title?.runs)
    if (!videoId || !title || seen.has(videoId)) continue
    seen.add(videoId)

    const description =
      joinRuns(renderer.detailedMetadataSnippets?.[0]?.snippetText?.runs) ??
      joinRuns(renderer.descriptionSnippet?.runs)

    hits.push({
      title: stripTags(title),
      url: `https://www.youtube.com/watch?v=${videoId}`,
      ...(description ? { snippet: stripTags(description) } : {}),
      duration: renderer.lengthText?.simpleText,
      thumbnail_url: renderer.thumbnail?.thumbnails?.at(-1)?.url,
      publisher: joinRuns(renderer.ownerText?.runs),
      published_on: 'YouTube',
      published_at: renderer.publishedTimeText?.simpleText,
      view_count: parseViewCount(renderer.viewCountText?.simpleText),
      embed_url: `https://www.youtube.com/embed/${videoId}`,
      provider: 'youtube',
    })
    if (hits.length >= limit) break
  }

  return hits
}

export const youtubeProvider: FreeSearchProvider = {
  name: 'youtube',

  async searchVideos(query, options) {
    const url = new URL(YOUTUBE_SEARCH)
    url.searchParams.set('search_query', query)
    url.searchParams.set('sp', VIDEOS_ONLY_PARAM)

    const res = await fetchText(url.toString(), {
      providerName: 'youtube',
      signal: options.signal,
      referer: 'https://www.youtube.com/',
    })

    if (isBlockedResponse(res.status, res.body)) {
      throw new Error('YouTube is rate-limiting this network')
    }
    if (!res.ok) {
      throw new Error(`YouTube search error ${res.status}`)
    }

    // The runner applies the duration filter, so ask for extra candidates.
    return parseYouTubeResults(
      res.body,
      options.duration ? options.limit * 3 : options.limit,
    )
  },
}
