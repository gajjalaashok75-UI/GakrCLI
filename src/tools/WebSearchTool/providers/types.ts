/**
 * Search provider types.
 *
 * Every backend implements SearchProvider. The tool layer owns formatting;
 * shared logic (domain filtering) lives here so every provider applies the
 * same rules.
 */

export interface SearchHit {
  title: string
  url: string
  description?: string
  source?: string
  /** Direct image URL, when the provider returns one (image search). */
  image_url?: string
  thumbnail_url?: string
  width?: number
  height?: number
  /** Media length as `m:ss` or `h:mm:ss` (video search). */
  duration?: string
  publisher?: string
  /** ISO timestamp, when the provider reports it. */
  published_at?: string
  view_count?: number
  embed_url?: string
  /** Backend that returned the hit, when several are merged. */
  provider?: string
}

export interface SearchInput {
  query: string
  allowed_domains?: string[]
  blocked_domains?: string[]
  /** Maximum number of hits to return (provider default: 15) */
  num_results?: number
}

export const DEFAULT_MAX_RESULTS = 15

export function getMaxResults(input: SearchInput): number {
  const requested = input.num_results
  if (!requested || !Number.isFinite(requested)) return DEFAULT_MAX_RESULTS
  return Math.max(1, Math.min(50, Math.trunc(requested)))
}

export interface ProviderOutput {
  hits: SearchHit[]
  /** Provider name for logging / tool_use_id */
  providerName: string
  /** Duration of the provider call in seconds */
  durationSeconds: number
  /** User-facing note, e.g. when a provider failed and the chain fell back */
  notice?: string
}

export interface SearchProvider {
  /** Human-readable label (used in tool_use_id, logs) */
  readonly name: string
  /** Returns true when the env vars / config needed for this provider are present */
  isConfigured(): boolean
  /** Perform the search. Throw on unrecoverable errors. */
  search(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput>
  /** Image search, when the vendor API offers one. */
  searchImages?(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput>
  /** Video search, when the vendor API offers one. */
  searchVideos?(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput>
}

// ---------------------------------------------------------------------------
// Domain filtering — shared across ALL providers
// ---------------------------------------------------------------------------

/** Safely extract hostname from a URL string. Returns undefined on parse failure. */
export function safeHostname(url: string | undefined): string | undefined {
  if (!url) return undefined
  try { return new URL(url).hostname } catch { return undefined }
}

/**
 * Check if a hostname exactly matches a domain or is a subdomain of it.
 * Example: hostMatchesDomain('sub.example.com', 'example.com') → true
 *          hostMatchesDomain('badexample.com', 'example.com') → false
 */
export function hostMatchesDomain(host: string, domain: string): boolean {
  // User-supplied rules arrive as typed: `Example.com`, `.example.com`,
  // `example.com.` all mean the same domain as `example.com`.
  const normalizedHost = host.trim().toLowerCase().replace(/\.+$/, '')
  const normalizedDomain = domain
    .trim()
    .toLowerCase()
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
  if (!normalizedHost || !normalizedDomain) return false
  if (normalizedHost === normalizedDomain) return true
  // Subdomain: must end with `.domain` (not just `domain`)
  return normalizedHost.endsWith('.' + normalizedDomain)
}

export function applyDomainFilters(
  hits: SearchHit[],
  input: SearchInput,
): SearchHit[] {
  let out = hits
  if (input.blocked_domains?.length) {
    out = out.filter(h => {
      const host = safeHostname(h.url)
      if (!host) return true // can't confirm blocked → keep
      return !input.blocked_domains!.some(d => hostMatchesDomain(host, d))
    })
  }
  if (input.allowed_domains?.length) {
    out = out.filter(h => {
      const host = safeHostname(h.url)
      if (!host) return false // can't confirm allowed → drop
      return input.allowed_domains!.some(d => hostMatchesDomain(host, d))
    })
  }
  return out
}
