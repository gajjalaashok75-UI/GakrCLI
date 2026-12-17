/**
 * Web provider catalog for `/web-tools` and the web tools.
 *
 * One provider entry describes every tool it serves, so configuring a key once
 * enables the same provider for search, fetch, image search and video search
 * wherever the vendor supports that capability.
 */

import {
  getBingApiKey,
  getBraveApiKey,
  getCustomSearchSettings,
  getExaApiKey,
  getFirecrawlApiKey,
  getFirecrawlApiUrl,
  getJinaApiKey,
  getLinkupApiKey,
  getMojeekApiKey,
  getTavilyApiKey,
  getYouApiKey,
  type WebToolsSettings,
} from './webToolsConfig.js'

export type WebToolKind = 'search' | 'fetch' | 'image' | 'video'

export interface WebProviderField {
  key: keyof WebToolsSettings
  label: string
  placeholder: string
  /** Hide the value while typing and on the review step. */
  mask?: boolean
  /** Shown when the setting is not saved; not written back unless edited. */
  defaultInitial?: string
  /** Parse the trimmed input before saving. */
  parse?: 'number' | 'upper'
  /** A single "-" saves an explicit empty string instead of clearing. */
  dashClears?: boolean
}

export interface WebProviderInfo {
  id: string
  label: string
  description: string
  capabilities: WebToolKind[]
  fields: WebProviderField[]
  isConfigured: () => boolean
}

export const WEB_PROVIDERS: WebProviderInfo[] = [
  {
    id: 'firecrawl',
    label: 'Firecrawl',
    description: 'Web search, page fetch, and image search',
    capabilities: ['search', 'fetch', 'image'],
    fields: [
      {
        key: 'firecrawlApiKey',
        label: 'API Key',
        placeholder: 'fc-...',
        mask: true,
      },
      {
        key: 'firecrawlApiUrl',
        label: 'API URL',
        placeholder: 'https://api.firecrawl.dev',
      },
    ],
    isConfigured: () =>
      Boolean(getFirecrawlApiKey()) || Boolean(getFirecrawlApiUrl()),
  },
  {
    id: 'tavily',
    label: 'Tavily',
    description: 'Web search, page extract, and image search',
    capabilities: ['search', 'fetch', 'image'],
    fields: [
      {
        key: 'tavilyApiKey',
        label: 'API Key',
        placeholder: 'tvly-...',
        mask: true,
      },
      {
        key: 'tavilyEndpointUrl',
        label: 'Endpoint URL',
        placeholder: 'https://api.tavily.com',
      },
    ],
    isConfigured: () => Boolean(getTavilyApiKey()),
  },
  {
    id: 'exa',
    label: 'Exa',
    description: 'Web search and page content fetch',
    capabilities: ['search', 'fetch'],
    fields: [
      {
        key: 'exaApiKey',
        label: 'API Key',
        placeholder: 'exa-...',
        mask: true,
      },
      {
        key: 'exaApiBaseUrl',
        label: 'API Base URL',
        placeholder: 'https://api.exa.ai',
      },
    ],
    isConfigured: () => Boolean(getExaApiKey()),
  },
  {
    id: 'jina',
    label: 'Jina',
    description: 'Web search and page content reader',
    capabilities: ['search', 'fetch'],
    fields: [
      {
        key: 'jinaApiKey',
        label: 'API Key',
        placeholder: 'jina-...',
        mask: true,
      },
      {
        key: 'jinaApiBaseUrl',
        label: 'Search Base URL',
        placeholder: 'https://s.jina.ai',
      },
      {
        key: 'jinaReaderBaseUrl',
        label: 'Reader Base URL',
        placeholder: 'https://r.jina.ai',
      },
    ],
    isConfigured: () => Boolean(getJinaApiKey()),
  },
  {
    id: 'linkup',
    label: 'Linkup',
    description: 'Web search and page content fetch',
    capabilities: ['search', 'fetch'],
    fields: [
      {
        key: 'linkupApiKey',
        label: 'API Key',
        placeholder: 'Linkup API key',
        mask: true,
      },
      {
        key: 'linkupApiBaseUrl',
        label: 'API Base URL',
        placeholder: 'https://api.linkup.so',
      },
    ],
    isConfigured: () => Boolean(getLinkupApiKey()),
  },
  {
    id: 'brave',
    label: 'Brave',
    description: 'Web, image, and video search',
    capabilities: ['search', 'image', 'video'],
    fields: [
      {
        key: 'braveApiKey',
        label: 'API Key',
        placeholder: 'BSA...',
        mask: true,
      },
      {
        key: 'braveApiBaseUrl',
        label: 'API Base URL',
        placeholder: 'https://api.search.brave.com',
      },
    ],
    isConfigured: () => Boolean(getBraveApiKey()),
  },
  {
    id: 'bing',
    label: 'Bing',
    description: 'Web, image, and video search',
    capabilities: ['search', 'image', 'video'],
    fields: [
      {
        key: 'bingApiKey',
        label: 'API Key',
        placeholder: 'Bing subscription key',
        mask: true,
      },
      {
        key: 'bingApiBaseUrl',
        label: 'API Base URL',
        placeholder: 'https://api.bing.microsoft.com',
      },
    ],
    isConfigured: () => Boolean(getBingApiKey()),
  },
  {
    id: 'you',
    label: 'You.com',
    description: 'Web search',
    capabilities: ['search'],
    fields: [
      {
        key: 'youApiKey',
        label: 'API Key',
        placeholder: 'You.com API key',
        mask: true,
      },
      {
        key: 'youApiBaseUrl',
        label: 'API Base URL',
        placeholder: 'https://ydc-index.io',
      },
    ],
    isConfigured: () => Boolean(getYouApiKey()),
  },
  {
    id: 'mojeek',
    label: 'Mojeek',
    description: 'Independent-index web search',
    capabilities: ['search'],
    fields: [
      {
        key: 'mojeekApiKey',
        label: 'API Key',
        placeholder: 'Mojeek API key',
        mask: true,
      },
      {
        key: 'mojeekApiBaseUrl',
        label: 'API Base URL',
        placeholder: 'https://api.mojeek.com',
      },
    ],
    isConfigured: () => Boolean(getMojeekApiKey()),
  },
  {
    id: 'custom',
    label: 'Custom',
    description: 'SearXNG, SerpAPI, or a generic JSON search endpoint',
    capabilities: ['search'],
    fields: [
      {
        key: 'customSearchPreset',
        label: 'Preset',
        placeholder: 'searxng | serpapi | (blank for generic)',
      },
      {
        key: 'customSearchUrl',
        label: 'Endpoint URL',
        placeholder: 'https://searx.example.com/search',
      },
      {
        key: 'customSearchMethod',
        label: 'Method',
        placeholder: 'GET',
        defaultInitial: 'GET',
        parse: 'upper',
      },
      {
        key: 'customSearchQueryParam',
        label: 'Query param',
        placeholder: 'q',
        defaultInitial: 'q',
      },
      {
        key: 'customSearchJsonPath',
        label: 'Results path',
        placeholder: 'results (dotted path, blank = auto-detect)',
      },
      {
        key: 'customSearchParams',
        label: 'Extra params',
        placeholder: '{"language":"en"}',
      },
      {
        key: 'customSearchHeaders',
        label: 'Headers',
        placeholder: 'X-Api-Version: 2; Accept-Language: en',
      },
      {
        key: 'customSearchBodyTemplate',
        label: 'POST body',
        placeholder: '{"q":"{query}","limit":10}',
      },
      {
        key: 'customSearchApiKey',
        label: 'API Key',
        placeholder: 'sent as header or ?api_key= depending on preset',
        mask: true,
      },
      {
        key: 'customSearchAuthHeader',
        label: 'Auth header',
        placeholder: 'Authorization (blank = preset default, "-" = none)',
        dashClears: true,
      },
      {
        key: 'customSearchAuthScheme',
        label: 'Auth scheme',
        placeholder: 'Bearer (blank = default, "-" = bare token)',
        dashClears: true,
      },
      {
        key: 'customSearchTimeoutSec',
        label: 'Timeout (s)',
        placeholder: '30',
        defaultInitial: '30',
        parse: 'number',
      },
    ],
    isConfigured: () => {
      const settings = getCustomSearchSettings()
      return Boolean(settings.preset?.trim() || settings.url?.trim())
    },
  },
]

export function getWebProviders(kind: WebToolKind): WebProviderInfo[] {
  return WEB_PROVIDERS.filter(provider => provider.capabilities.includes(kind))
}

export function getWebProviderFieldValue(
  settings: WebToolsSettings,
  field: WebProviderField,
): string {
  const value = settings[field.key]
  if (value !== undefined && value !== null) return String(value)
  return field.defaultInitial ?? ''
}

export function setWebProviderFieldValue(
  settings: WebToolsSettings,
  field: WebProviderField,
  input: string,
): WebToolsSettings {
  const trimmed = input.trim()
  if (field.dashClears && trimmed === '-') {
    return { ...settings, [field.key]: '' }
  }
  if (!trimmed) {
    return { ...settings, [field.key]: undefined }
  }
  if (field.parse === 'number') {
    const parsed = Number(trimmed)
    return {
      ...settings,
      [field.key]: Number.isFinite(parsed) && parsed > 0 ? parsed : undefined,
    }
  }
  const value = field.parse === 'upper' ? trimmed.toUpperCase() : trimmed
  return { ...settings, [field.key]: value }
}

export function getWebProvider(id: string): WebProviderInfo | undefined {
  return WEB_PROVIDERS.find(provider => provider.id === id)
}

export function shuffleProviders<T>(
  items: readonly T[],
  random: () => number = Math.random,
): T[] {
  const shuffled = [...items]
  for (let index = shuffled.length - 1; index > 0; index--) {
    const swapIndex = Math.floor(random() * (index + 1))
    ;[shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex]!, shuffled[index]!]
  }
  return shuffled
}
