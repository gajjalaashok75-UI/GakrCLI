/**
 * Shared types for the keyless search backends.
 *
 * These providers need no API key: DuckDuckGo, Bing's public result pages,
 * Openverse and YouTube. They are the last line of defence for image, video
 * and web search when every keyed provider is missing or rate-limited.
 */

export type FreeSearchKind = 'web' | 'image' | 'video'

export type VideoDuration = 'short' | 'medium' | 'long'

/** A single result. Field names match the CommunityHit shape the tools consume. */
export interface FreeHit {
  title: string
  url: string
  snippet?: string
  image_url?: string
  thumbnail_url?: string
  width?: number
  height?: number
  source?: string
  duration?: string
  published_at?: string
  publisher?: string
  published_on?: string
  view_count?: number
  embed_url?: string
  provider: string
  position?: number
}

export interface FreeSearchOptions {
  limit: number
  duration?: VideoDuration
  signal?: AbortSignal
}

export interface FreeSearchProvider {
  readonly name: string
  searchWeb?(query: string, options: FreeSearchOptions): Promise<FreeHit[]>
  searchImages?(query: string, options: FreeSearchOptions): Promise<FreeHit[]>
  searchVideos?(query: string, options: FreeSearchOptions): Promise<FreeHit[]>
}
