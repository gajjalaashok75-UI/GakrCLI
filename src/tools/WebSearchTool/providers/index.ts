/**
 * Provider registry and selection logic.
 *
 * The backend is chosen from `/web-tools` (settings.webSearchAdapter) or the
 * WEB_SEARCH_PROVIDER env var (env wins):
 *
 *   "auto"      (default) — every configured provider in priority order,
 *                           falling through to the next one on failure
 *   "firecrawl" | "tavily" | "exa" | "brave" | "bing"
 *               — that provider, falling back to the keyless backends
 *   "ddg"       — DuckDuckGo only
 *
 * Every model provider (Anthropic, Codex/OpenAI shims, NVIDIA NIM, …) uses the
 * same chain. Search backends are never chosen based on the model provider.
 *
 * Two keyless backends end every chain: DuckDuckGo, then Bing's public result
 * page. Both scrape server-rendered HTML, so they cost nothing and need no key.
 * DuckDuckGo goes first because it has the better index; Bing answers when
 * DuckDuckGo serves its rate-limit page.
 */

import { getWebSearchAdapterSetting } from '../../webToolsConfig.js'
import { withWebSearchTimeout } from './timeout.js'
import type {
  ProviderOutput,
  SearchHit,
  SearchInput,
  SearchProvider,
} from './types.js'

import { bingProvider } from './bing.js'
import { bingHtmlProvider } from './bingHtml.js'
import { braveProvider } from './brave.js'
import { duckduckgoProvider } from './duckduckgo.js'
import { exaProvider } from './exa.js'
import { firecrawlProvider } from './firecrawl.js'
import { tavilyProvider } from './tavily.js'

export type { SearchHit, SearchInput, SearchProvider, ProviderOutput } from './types.js'
export { applyDomainFilters, hostMatchesDomain, safeHostname } from './types.js'
export { duckduckgoProvider } from './duckduckgo.js'

// ---------------------------------------------------------------------------
// All registered providers — order matters for auto mode
// ---------------------------------------------------------------------------
// Priority: firecrawl → tavily → exa → brave → bing → ddg → bing-html.
// Brave sits ahead of Bing because it runs an independent index and has a
// usable free tier; Bing's hosted API was sunsetted for new users in 2025.
// The two keyless HTML backends come last.

const API_PROVIDERS: SearchProvider[] = [
  firecrawlProvider,
  tavilyProvider,
  exaProvider,
  braveProvider,
  bingProvider,
]

const KEYLESS_PROVIDERS: SearchProvider[] = [duckduckgoProvider, bingHtmlProvider]

const ALL_PROVIDERS: SearchProvider[] = [...API_PROVIDERS, ...KEYLESS_PROVIDERS]

const PROVIDER_BY_NAME: Record<string, SearchProvider> = {
  firecrawl: firecrawlProvider,
  tavily: tavilyProvider,
  exa: exaProvider,
  brave: braveProvider,
  bing: bingProvider,
  ddg: duckduckgoProvider,
  'bing-html': bingHtmlProvider,
}

export type ProviderMode = 'auto' | keyof typeof PROVIDER_BY_NAME

export function getAvailableProviders(): SearchProvider[] {
  return ALL_PROVIDERS.filter(p => p.isConfigured())
}

/** Providers that need a key and have one configured. */
export function getConfiguredApiProviders(): SearchProvider[] {
  return API_PROVIDERS.filter(p => p.isConfigured())
}

export type MediaKind = 'image' | 'video'

/**
 * Configured keyed providers that implement the media endpoint for `kind`,
 * in auto-mode priority order. Firecrawl/Tavily have no video API, so video
 * search falls back to Brave and Bing plus the keyless backends.
 */
export function getKeyedMediaProviders(kind: MediaKind): SearchProvider[] {
  return API_PROVIDERS.filter(
    provider =>
      provider.isConfigured() &&
      typeof (kind === 'image' ? provider.searchImages : provider.searchVideos) ===
        'function',
  )
}

export interface MediaSearchOutput {
  hits: SearchHit[]
  /** Providers that answered with at least one hit. */
  providers: string[]
  /** `provider: message` entries for providers that threw. */
  errors: string[]
}

/**
 * Query every configured keyed media backend in parallel and concatenate the
 * hits. Unlike `runSearch`, one slow or broken vendor does not decide the
 * result: the callers merge these hits with the keyless backends.
 */
export async function runKeyedMediaSearch(
  kind: MediaKind,
  input: SearchInput,
  signal?: AbortSignal,
): Promise<MediaSearchOutput> {
  const providers = getKeyedMediaProviders(kind)
  if (providers.length === 0) return { hits: [], providers: [], errors: [] }

  const settled = await Promise.allSettled(
    providers.map(provider => {
      const run = kind === 'image' ? provider.searchImages! : provider.searchVideos!
      return withWebSearchTimeout(
        combinedSignal => run.call(provider, input, combinedSignal),
        signal,
        { providerName: provider.name },
      )
    }),
  )

  const hits: SearchHit[] = []
  const answered: string[] = []
  const errors: string[] = []

  settled.forEach((result, index) => {
    const name = providers[index]!.name
    if (result.status === 'fulfilled') {
      if (result.value.hits.length > 0) {
        answered.push(name)
        hits.push(...result.value.hits.map(hit => ({ ...hit, provider: name })))
      }
      return
    }
    const message =
      result.reason instanceof Error ? result.reason.message : String(result.reason)
    errors.push(`${name}: ${message}`)
  })

  return { hits, providers: answered, errors }
}

export function getProviderMode(): ProviderMode {
  const raw =
    process.env.WEB_SEARCH_PROVIDER?.trim() || getWebSearchAdapterSetting() || 'auto'
  // `/web-tools` uses the display name for DuckDuckGo; the registry key is "ddg".
  const normalized = raw === 'duckduckgo' ? 'ddg' : raw
  if (normalized === 'auto' || normalized in PROVIDER_BY_NAME) {
    return normalized as ProviderMode
  }
  return 'auto'
}

/**
 * Returns the list of providers to try, in order.
 * - Auto → every configured provider, then the keyless backends
 * - Explicit keyless mode → that backend only
 * - Explicit keyed mode → that provider (when configured), then the keyless backends
 */
export function getProviderChain(mode: ProviderMode): SearchProvider[] {
  if (mode === 'auto') {
    return getAvailableProviders()
  }

  const selected = PROVIDER_BY_NAME[mode]
  if (!selected) return KEYLESS_PROVIDERS
  if (KEYLESS_PROVIDERS.includes(selected)) return [selected]
  return selected.isConfigured()
    ? [selected, ...KEYLESS_PROVIDERS]
    : KEYLESS_PROVIDERS
}

/** Errors worth falling back to DuckDuckGo for: limits, quota, billing, auth. */
export function isQuotaOrBillingError(err: Error): boolean {
  const msg = err.message.toLowerCase()
  if (/\b(401|402|403|429)\b/.test(msg)) return true
  return /quota|rate.?limit|too many requests|insufficient|billing|credit|payment required|unauthorized|forbidden|out of (?:credits|funds)/.test(
    msg,
  )
}

function summarizeError(err: Error): string {
  const msg = err.message.replace(/\s+/g, ' ').trim()
  return msg.length > 160 ? `${msg.slice(0, 157)}…` : msg
}

function isAuthError(err: Error): boolean {
  const msg = err.message.toLowerCase()
  if (/\b(401|403)\b/.test(msg)) return true
  return /unauthorized|forbidden|invalid api key|api key (?:is )?(?:missing|invalid)/.test(msg)
}

/** User-facing explanation of an automatic provider fallback. */
export function buildFallbackNotice(
  failedProvider: string,
  error: Error,
  usedProvider: string,
): string {
  const reason = isAuthError(error)
    ? `rejected its API key (${summarizeError(error)})`
    : isQuotaOrBillingError(error)
      ? `hit its limit or has a billing problem: ${summarizeError(error)}`
      : `failed: ${summarizeError(error)}`
  return `${failedProvider} ${reason} Fell back to ${usedProvider}.`
}

/**
 * Run a search using the configured provider chain.
 *
 * Fallback is always automatic: a failing provider in the chain is skipped and
 * the next one is tried. When a fallback happens, the result carries a
 * `notice` explaining which provider failed and which one answered, so the
 * user is told when a provider hit its limit.
 */
export async function runSearch(
  input: SearchInput,
  signal?: AbortSignal,
): Promise<ProviderOutput> {
  const mode = getProviderMode()
  const chain = getProviderChain(mode)

  if (chain.length === 0) {
    throw new Error(
      `No search providers available for mode "${mode}". Check your env vars.`,
    )
  }

  const failures: Array<{ provider: string; error: Error }> = []
  let preNotice: string | undefined

  // Explicit mode with no key: the chain is DuckDuckGo alone, but the user
  // should still be told why their selection was not used.
  if (mode !== 'auto') {
    const selected = PROVIDER_BY_NAME[mode]
    if (selected && selected !== duckduckgoProvider && !selected.isConfigured()) {
      preNotice = `${selected.name} is not configured (set its API key in /web-tools). Using DuckDuckGo and Bing instead.`
    }
  }

  for (const provider of chain) {
    try {
      const output = await withWebSearchTimeout(
        combinedSignal => provider.search(input, combinedSignal),
        signal,
        { providerName: provider.name },
      )

      if (failures.length > 0) {
        const first = failures[0]!
        output.notice = buildFallbackNotice(
          first.provider,
          first.error,
          output.providerName,
        )
      } else if (preNotice) {
        output.notice = preNotice
      }

      return output
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))

      // Cancellation must stop immediately — don't fall through to other providers
      if (error.name === 'AbortError' || signal?.aborted) {
        throw error
      }

      failures.push({ provider: provider.name, error })
      console.error(`[web-search] ${provider.name} failed: ${error.message}`)
    }
  }

  // Every provider in the chain failed
  const lastErr = failures[failures.length - 1]?.error
  if (!lastErr) throw new Error('All search providers failed with no error details.')
  if (failures.length === 1) throw lastErr
  throw new Error(
    `All ${failures.length} search providers failed:\n` +
    failures
      .map((f, i) => `  ${i + 1}. ${f.provider}: ${summarizeError(f.error)}`)
      .join('\n'),
  )
}
