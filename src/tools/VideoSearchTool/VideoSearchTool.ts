import type { PermissionResult } from 'src/utils/permissions/PermissionResult.js'
import { z } from 'zod/v4'
import { buildTool, type ToolDef } from '../../Tool.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { runCommunityVideoSearch } from '../WebSearchTool/communityPort.js'
import { getVideoSearchPrompt, VIDEO_SEARCH_TOOL_NAME } from './prompt.js'
import {
  getToolUseSummary,
  renderToolResultMessage,
  renderToolUseMessage,
} from './UI.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    query: z.string().min(2).describe('The video search query to use'),
    max_results: z
      .number()
      .int()
      .min(1)
      .max(30)
      .optional()
      .describe('Maximum number of video results to return'),
    duration: z
      .enum(['short', 'medium', 'long'])
      .optional()
      .describe('Optional duration filter for videos'),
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

const videoHitSchema = lazySchema(() =>
  z.object({
    title: z.string().describe('Video title'),
    url: z.string().describe('Video URL'),
    snippet: z.string().optional().describe('Video description'),
    thumbnail_url: z.string().optional().describe('Video thumbnail URL'),
    image_url: z.string().optional().describe('Video image URL'),
    duration: z.string().optional().describe('Video duration, e.g. "8:32"'),
    published_at: z
      .string()
      .optional()
      .describe('ISO timestamp of when the video was published'),
    publisher: z.string().optional().describe('Uploader or channel name'),
    published_on: z
      .string()
      .optional()
      .describe('Platform the video was published on, e.g. "YouTube"'),
    view_count: z.number().optional().describe('View count when reported'),
    embed_url: z.string().optional().describe('Embeddable player URL'),
    provider: z.string().optional().describe('Provider that returned this hit'),
    position: z.number().optional().describe('Rank of the hit within its provider'),
  }),
)

const searchResultSchema = lazySchema(() =>
  z.object({
    tool_use_id: z.string().describe('ID of the tool use'),
    provider: z.string().optional().describe('Providers merged into this result set'),
    content: z.array(videoHitSchema()).describe('Array of video hits'),
  }),
)

export type SearchResult = z.infer<ReturnType<typeof searchResultSchema>>

const outputSchema = lazySchema(() =>
  z.object({
    query: z.string().describe('The video query that was executed'),
    results: z
      .array(z.union([searchResultSchema(), z.string()]))
      .describe('Video result links and/or text commentary'),
    providers: z
      .array(z.string())
      .describe('Providers that were queried, in parallel'),
    errors: z
      .array(z.string())
      .optional()
      .describe('Per-provider failures, when a provider returned no usable hits'),
    durationSeconds: z
      .number()
      .describe('Time taken to complete the video search operation'),
  }),
)

type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

type NormalizedHit = {
  title: string
  url: string
  snippet?: string
  thumbnail_url?: string
  image_url?: string
  duration?: string
  published_at?: string
  publisher?: string
  published_on?: string
  view_count?: number
  embed_url?: string
  provider?: string
  position?: number
}

type FirecrawlWebResult = {
  url?: string
  title?: string
  description?: string
  position?: number
}

type FirecrawlNewsResult = {
  title?: string
  url?: string
  snippet?: string
  date?: string
  imageUrl?: string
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

function isFirecrawlEnabled(): boolean {
  return Boolean(process.env.FIRECRAWL_API_KEY)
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
      const keys = [hit.url, hit.thumbnail_url, hit.embed_url].filter(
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
  if (hit.duration) details.push(`duration: ${hit.duration}`)
  if (hit.publisher) details.push(`publisher: ${hit.publisher}`)
  if (hit.published_on) details.push(`on: ${hit.published_on}`)
  if (hit.published_at) details.push(`published: ${hit.published_at}`)
  if (hit.view_count !== undefined) details.push(`views: ${hit.view_count}`)
  if (hit.thumbnail_url) details.push(`thumbnail: ${hit.thumbnail_url}`)
  if (hit.embed_url) details.push(`embed: ${hit.embed_url}`)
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
): Output {
  const results: Output['results'] = []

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
        ? `No video results for query "${query}". Providers attempted: ${providerList}. Errors: ${errors.join('; ')}`
        : `No video results for query "${query}". Providers attempted: ${providerList}.`,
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

async function runDuckDuckGoVideoSearch(
  input: Input,
  maxResults: number,
): Promise<NormalizedHit[]> {
  const community = await runCommunityVideoSearch({
    query: input.query,
    max_results: maxResults,
    duration: input.duration,
    allowed_domains: input.allowed_domains,
    blocked_domains: input.blocked_domains,
    retry_attempts: 2,
    retry_backoff_seconds: 1,
  })

  if (community.hits.length === 0 && community.error) {
    throw new Error(community.error)
  }

  return filterByDomains(community.hits as NormalizedHit[], input)
}

async function runFirecrawlVideoSearch(
  input: Input,
  maxResults: number,
): Promise<NormalizedHit[]> {
  const { FirecrawlClient } = await import('@mendable/firecrawl-js')
  const app = new FirecrawlClient({ apiKey: process.env.FIRECRAWL_API_KEY! })

  const durationHint = input.duration ? ` ${input.duration}` : ''
  const data = await app.search(`${input.query} video${durationHint}`, {
    sources: ['web', 'news'],
    limit: maxResults,
    ...(input.allowed_domains?.length
      ? { includeDomains: input.allowed_domains }
      : {}),
    ...(input.blocked_domains?.length
      ? { excludeDomains: input.blocked_domains }
      : {}),
  })

  const webHits: NormalizedHit[] = (
    (data.web ?? []) as FirecrawlWebResult[]
  ).flatMap((entry, index) => {
    if (!entry.url) {
      return []
    }
    return [
      {
        title: entry.title ?? entry.url,
        url: entry.url,
        snippet: entry.description,
        provider: 'firecrawl',
        position: entry.position ?? index + 1,
      },
    ]
  })

  const newsHits: NormalizedHit[] = (
    (data.news ?? []) as FirecrawlNewsResult[]
  ).flatMap((entry, index) => {
    if (!entry.url) {
      return []
    }
    return [
      {
        title: entry.title ?? entry.url,
        url: entry.url,
        snippet: entry.snippet,
        published_at: entry.date,
        thumbnail_url: entry.imageUrl,
        provider: 'firecrawl',
        position: entry.position ?? index + 1,
      },
    ]
  })

  return filterByDomains([...webHits, ...newsHits], input)
}

async function runVideoSearch(input: Input): Promise<Output> {
  const startTime = performance.now()
  const maxResults = input.max_results ?? 8
  const toolUseId = 'video-search'

  const tasks: Array<{ name: string; run: () => Promise<NormalizedHit[]> }> = [
    {
      name: 'duckduckgo',
      run: () => runDuckDuckGoVideoSearch(input, maxResults),
    },
  ]

  if (isFirecrawlEnabled()) {
    tasks.push({
      name: 'firecrawl',
      run: () => runFirecrawlVideoSearch(input, maxResults),
    })
  }

  const providers = tasks.map(task => task.name)
  const settled = await Promise.allSettled(tasks.map(task => task.run()))

  const groups: NormalizedHit[][] = []
  const errors: string[] = []

  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      groups.push(result.value)
    } else {
      const message =
        result.reason instanceof Error
          ? result.reason.message
          : String(result.reason)
      errors.push(`${tasks[index]!.name}: ${message}`)
    }
  })

  const hits = mergeHits(groups, maxResults)

  return formatOutputFromHits(
    input.query,
    toolUseId,
    hits,
    providers,
    errors,
    startTime,
  )
}

export const VideoSearchTool = buildTool({
  name: VIDEO_SEARCH_TOOL_NAME,
  searchHint: 'search the web for video references',
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  async description(input) {
    return `GakrCLI wants to search videos for: ${input.query}`
  },
  userFacingName() {
    return 'Video Search'
  },
  getToolUseSummary,
  getActivityDescription(input) {
    const summary = getToolUseSummary(input)
    return summary ? `Searching videos for ${summary}` : 'Searching videos'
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
      message: 'VideoSearch requires permission.',
      suggestions: [
        {
          type: 'addRules',
          rules: [{ toolName: VIDEO_SEARCH_TOOL_NAME }],
          behavior: 'allow',
          destination: 'localSettings',
        },
      ],
    }
  },
  async prompt() {
    return getVideoSearchPrompt()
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
    return { data: await runVideoSearch(input) }
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    const { query, results, providers, errors } = output

    let formattedOutput = `Video search results for query: "${query}"\n`
    if (providers?.length) {
      formattedOutput += `Providers queried in parallel: ${providers.join(', ')}\n`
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
