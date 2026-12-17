import type { PermissionResult } from 'src/utils/permissions/PermissionResult.js'
import { z } from 'zod/v4'
import { buildTool, type ToolDef } from '../../Tool.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { runCommunityImageSearch } from '../WebSearchTool/communityPort.js'
import { getFreeProviders } from '../WebSearchTool/freeProviders/index.js'
import {
  getKeyedMediaProviders,
  runKeyedMediaSearch,
} from '../WebSearchTool/providers/index.js'
import type { SearchHit } from '../WebSearchTool/providers/index.js'
import { getImageSearchPrompt, IMAGE_SEARCH_TOOL_NAME } from './prompt.js'
import {
  getToolUseSummary,
  renderToolResultMessage,
  renderToolUseMessage,
} from './UI.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    query: z.string().min(2).describe('The image search query to use'),
    max_results: z
      .number()
      .int()
      .min(1)
      .max(30)
      .optional()
      .describe('Maximum number of image results to return'),
    allowed_domains: z
      .array(z.string())
      .optional()
      .describe('Only include results from these domains'),
    blocked_domains: z
      .array(z.string())
      .optional()
      .describe('Never include results from these domains'),
  }),
)

type InputSchema = ReturnType<typeof inputSchema>
type Input = z.infer<InputSchema>

const imageHitSchema = lazySchema(() =>
  z.object({
    title: z.string().describe('Image or page title'),
    url: z.string().describe('Image page URL'),
    image_url: z.string().optional().describe('Direct URL of the full-size image'),
    thumbnail_url: z.string().optional().describe('Thumbnail URL if available'),
    source: z.string().optional().describe('Source site the image came from'),
    width: z.number().optional().describe('Image width in pixels'),
    height: z.number().optional().describe('Image height in pixels'),
    snippet: z.string().optional().describe('Description of the image or page'),
    provider: z.string().optional().describe('Provider that returned this hit'),
    position: z.number().optional().describe('Rank of the hit in the merged result list'),
  }),
)

const searchResultSchema = lazySchema(() =>
  z.object({
    tool_use_id: z.string().describe('ID of the tool use'),
    provider: z.string().optional().describe('Providers merged into this result set'),
    content: z.array(imageHitSchema()).describe('Array of image hits'),
  }),
)

export type SearchResult = z.infer<ReturnType<typeof searchResultSchema>>

const outputSchema = lazySchema(() =>
  z.object({
    query: z.string().describe('The image query that was executed'),
    results: z
      .array(z.union([searchResultSchema(), z.string()]))
      .describe('Image result links and/or text commentary'),
    providers: z
      .array(z.string())
      .describe('Providers queried for this search'),
    errors: z
      .array(z.string())
      .optional()
      .describe('Per-provider failures, when a provider returned no usable hits'),
    durationSeconds: z
      .number()
      .describe('Time taken to complete the image search operation'),
  }),
)

type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

type NormalizedHit = {
  title: string
  url: string
  image_url?: string
  thumbnail_url?: string
  source?: string
  width?: number
  height?: number
  snippet?: string
  provider?: string
  position?: number
}

function normalizeDomainRule(rule: string): string {
  return rule.trim().toLowerCase().replace(/^\.+/, '')
}

function hostMatchesDomain(hostname: string, domain: string): boolean {
  const normalizedHost = hostname.toLowerCase()
  const normalizedDomain = normalizeDomainRule(domain)
  return (
    normalizedHost === normalizedDomain ||
    normalizedHost.endsWith(`.${normalizedDomain}`)
  )
}

function filterByDomains(hits: NormalizedHit[], input: Input): NormalizedHit[] {
  let filtered = hits

  if (input.blocked_domains?.length) {
    filtered = filtered.filter(hit => {
      try {
        const host = new URL(hit.url).hostname
        return !input.blocked_domains!.some(domain =>
          hostMatchesDomain(host, domain),
        )
      } catch {
        return false
      }
    })
  }

  if (input.allowed_domains?.length) {
    filtered = filtered.filter(hit => {
      try {
        const host = new URL(hit.url).hostname
        return input.allowed_domains!.some(domain =>
          hostMatchesDomain(host, domain),
        )
      } catch {
        return false
      }
    })
  }

  return filtered
}

function mergeHits(groups: NormalizedHit[][], maxResults: number): NormalizedHit[] {
  const seen = new Set<string>()
  const merged: NormalizedHit[] = []
  const longest = Math.max(0, ...groups.map(group => group.length))

  // Interleave providers so the top results are not all from one source.
  for (let index = 0; index < longest; index++) {
    for (const group of groups) {
      const hit = group[index]
      if (!hit) {
        continue
      }
      const keys = [hit.image_url, hit.thumbnail_url, hit.url].filter(
        (key): key is string => Boolean(key),
      )
      if (keys.some(key => seen.has(key))) {
        continue
      }
      for (const key of keys) {
        seen.add(key)
      }
      merged.push(hit)
      if (merged.length >= maxResults) {
        return merged
      }
    }
  }

  return merged
}

function formatHitLine(hit: NormalizedHit, index: number): string {
  const details: string[] = []
  if (hit.image_url) details.push(`image: ${hit.image_url}`)
  if (hit.thumbnail_url && hit.thumbnail_url !== hit.image_url) {
    details.push(`thumbnail: ${hit.thumbnail_url}`)
  }
  if (hit.width && hit.height) details.push(`size: ${hit.width}x${hit.height}`)
  if (hit.source) details.push(`source: ${hit.source}`)
  if (hit.provider) details.push(`provider: ${hit.provider}`)
  if (hit.position) details.push(`rank: ${hit.position}`)

  let line = `${index + 1}. ${hit.title} — ${hit.url}`
  if (details.length) {
    line += `\n   ${details.join(' | ')}`
  }
  if (hit.snippet) {
    line += `\n   ${hit.snippet}`
  }
  return line
}

function formatOutputFromHits(
  query: string,
  toolUseId: string,
  hits: NormalizedHit[],
  providers: string[],
  errors: string[],
  startTime: number,
  notice?: string,
): Output {
  const results: Output['results'] = []

  if (notice) results.push(notice)

  if (hits.length > 0) {
    results.push({
      tool_use_id: toolUseId,
      provider: providers.join(','),
      content: hits,
    })
  } else {
    const providerList = providers.join(', ')
    results.push(
      errors.length > 0
        ? `No image results for query "${query}". Providers attempted: ${providerList}. Errors: ${errors.join('; ')}`
        : `No image results for query "${query}". Providers attempted: ${providerList}.`,
    )
  }

  return {
    query,
    results,
    providers,
    ...(errors.length > 0 ? { errors } : {}),
    durationSeconds: (performance.now() - startTime) / 1000,
  }
}

async function runKeylessImageSearch(
  input: Input,
  maxResults: number,
): Promise<{ hits: NormalizedHit[]; errors?: string[] }> {
  const community = await runCommunityImageSearch({
    query: input.query,
    max_results: maxResults,
    allowed_domains: input.allowed_domains,
    blocked_domains: input.blocked_domains,
  })

  return {
    hits: filterByDomains(community.hits as NormalizedHit[], input),
    ...(community.error ? { errors: [community.error] } : {}),
  }
}

function toImageHit(hit: SearchHit): NormalizedHit {
  return {
    title: hit.title,
    url: hit.url,
    image_url: hit.image_url,
    thumbnail_url: hit.thumbnail_url,
    source: hit.source,
    width: hit.width,
    height: hit.height,
    snippet: hit.description,
    provider: hit.provider,
  }
}

async function runImageSearch(input: Input): Promise<Output> {
  const startTime = performance.now()
  const maxResults = input.max_results ?? 8
  const toolUseId = 'image-search'
  const keyed = getKeyedMediaProviders('image')

  let hits: NormalizedHit[] = []
  let providers: string[] = []
  let errors: string[] = []
  let notice: string | undefined

  const runKeylessFallback = async () => {
    const fallback = await runKeylessImageSearch(input, maxResults)
    hits = fallback.hits
    providers = getFreeProviders('image').map(provider => provider.name)
    errors = fallback.errors ?? []
  }

  if (keyed.length > 0) {
    const result = await runKeyedMediaSearch('image', {
      query: input.query,
      num_results: maxResults,
      allowed_domains: input.allowed_domains,
      blocked_domains: input.blocked_domains,
    })

    if (result.providers.length > 0) {
      hits = filterByDomains(result.hits.map(toImageHit), input)
      providers = result.providers
      errors = result.errors
    } else {
      const attempted = keyed.map(provider => provider.name).join(', ')
      await runKeylessFallback()
      errors = [...result.errors, ...errors]
      notice = `Configured image providers failed (${attempted}); used keyless backends.`
    }
  } else {
    await runKeylessFallback()
  }

  // Renumber so `position` is the rank in the merged list, not per provider.
  const finalHits = mergeHits([hits], maxResults).map((hit, index) => ({
    ...hit,
    position: index + 1,
  }))

  return formatOutputFromHits(
    input.query,
    toolUseId,
    finalHits,
    providers,
    errors,
    startTime,
    notice,
  )
}

export const ImageSearchTool = buildTool({
  name: IMAGE_SEARCH_TOOL_NAME,
  searchHint: 'search the web for image references',
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  async description(input) {
    return `GakrCLI wants to search images for: ${input.query}`
  },
  userFacingName() {
    return 'Image Search'
  },
  getToolUseSummary,
  getActivityDescription(input) {
    const summary = getToolUseSummary(input)
    return summary ? `Searching images for ${summary}` : 'Searching images'
  },
  isEnabled() {
    return true
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly() {
    return true
  },
  toAutoClassifierInput(input) {
    return input.query
  },
  async checkPermissions(): Promise<PermissionResult> {
    return {
      behavior: 'passthrough',
      message: 'ImageSearch requires permission.',
      suggestions: [
        {
          type: 'addRules',
          rules: [{ toolName: IMAGE_SEARCH_TOOL_NAME }],
          behavior: 'allow',
          destination: 'localSettings',
        },
      ],
    }
  },
  async prompt() {
    return getImageSearchPrompt()
  },
  renderToolUseMessage,
  renderToolResultMessage,
  extractSearchText() {
    return ''
  },
  async validateInput(input) {
    const { query, allowed_domains, blocked_domains } = input
    if (!query.length) {
      return {
        result: false,
        message: 'Error: Missing query',
        errorCode: 1,
      }
    }
    if (allowed_domains?.length && blocked_domains?.length) {
      return {
        result: false,
        message:
          'Error: Cannot specify both allowed_domains and blocked_domains in the same request',
        errorCode: 2,
      }
    }
    return { result: true }
  },
  async call(input) {
    return { data: await runImageSearch(input) }
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    const { query, results, providers, errors } = output

    let formattedOutput = `Image search results for query: "${query}"\n`
    if (providers?.length) {
      formattedOutput += `Providers queried: ${providers.join(', ')}\n`
    }
    if (errors?.length) {
      formattedOutput += `Provider errors: ${errors.join('; ')}\n`
    }
    formattedOutput += '\n'

    for (const result of results ?? []) {
      if (typeof result === 'string') {
        formattedOutput += result + '\n\n'
      } else if (result.content?.length > 0) {
        formattedOutput +=
          result.content.map((hit, index) => formatHitLine(hit, index)).join('\n\n') +
          '\n\n'
      } else {
        formattedOutput += 'No links found.\n\n'
      }
    }

    formattedOutput +=
      '\nREMINDER: Include relevant source links above in your response using markdown hyperlinks.'

    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: formattedOutput.trim(),
    }
  },
} satisfies ToolDef<InputSchema, Output>)
