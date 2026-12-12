import type { PermissionResult } from 'src/utils/permissions/PermissionResult.js'

import { z } from 'zod/v4'
import { PRODUCT_DISPLAY_NAME } from '../../constants/product.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { getWebSearchPrompt, WEB_SEARCH_TOOL_NAME } from './prompt.js'
import {
  getToolUseSummary,
  renderToolResultMessage,
  renderToolUseMessage,
  renderToolUseProgressMessage,
} from './UI.js'
import {
  getAvailableProviders,
  runSearch,
  type ProviderOutput,
} from './providers/index.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    query: z.string().min(2).describe('The search query to use'),
    allowed_domains: z
      .array(z.string())
      .optional()
      .describe('Only include search results from these domains'),
    blocked_domains: z
      .array(z.string())
      .optional()
      .describe('Never include search results from these domains'),
    num_results: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .describe('Number of search results to return'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

type Input = z.infer<InputSchema>

const searchResultSchema = lazySchema(() => {
  const searchHitSchema = z.object({
    title: z.string().describe('The title of the search result'),
    url: z.string().describe('The URL of the search result'),
    description: z
      .string()
      .optional()
      .describe('Snippet or excerpt returned by the provider'),
    source: z
      .string()
      .optional()
      .describe('Source site reported by the provider'),
    provider: z.string().optional().describe('Provider that returned this hit'),
    position: z.number().optional().describe('Rank of the hit within the result set'),
  })

  return z.object({
    tool_use_id: z.string().describe('ID of the tool use'),
    provider: z.string().optional().describe('Provider that answered the search'),
    content: z.array(searchHitSchema).describe('Array of search hits'),
  })
})

export type SearchResult = z.infer<ReturnType<typeof searchResultSchema>>

const outputSchema = lazySchema(() =>
  z.object({
    query: z.string().describe('The search query that was executed'),
    results: z
      .array(z.union([searchResultSchema(), z.string()]))
      .describe('Search results and/or text commentary from the backend'),
    provider: z
      .string()
      .optional()
      .describe('Provider that answered the search'),
    durationSeconds: z
      .number()
      .describe('Time taken to complete the search operation'),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>

export type Output = z.infer<OutputSchema>

// Re-export WebSearchProgress from centralized types to break import cycles
export type { WebSearchProgress } from '../../types/tools.js'

import type { WebSearchProgress } from '../../types/tools.js'

// ---------------------------------------------------------------------------
// Shared formatting: ProviderOutput → Output
// ---------------------------------------------------------------------------

function formatProviderOutput(po: ProviderOutput, query: string): Output {
  const results: (SearchResult | string)[] = []

  if (po.notice) {
    results.push(po.notice)
  }

  if (po.hits.length > 0) {
    results.push({
      tool_use_id: `${po.providerName}-search`,
      provider: po.providerName,
      content: po.hits.map((hit, index) => ({
        title: hit.title,
        url: hit.url,
        description: hit.description,
        source: hit.source,
        provider: po.providerName,
        position: index + 1,
      })),
    })
  }

  if (results.length === 0) results.push('No results found.')

  return {
    query,
    results,
    provider: po.providerName,
    durationSeconds: po.durationSeconds,
  }
}

function formatHitLine(
  hit: SearchResult['content'][number],
  index: number,
): string {
  const details: string[] = []
  if (hit.source) details.push(`source: ${hit.source}`)
  if (hit.provider) details.push(`provider: ${hit.provider}`)
  if (hit.position) details.push(`rank: ${hit.position}`)

  let line = `${index + 1}. ${hit.title} — ${hit.url}`
  if (details.length) {
    line += `\n   ${details.join(' | ')}`
  }
  if (hit.description) {
    line += `\n   ${hit.description}`
  }
  return line
}

export const __test = {
  formatProviderOutput,
}

// ---------------------------------------------------------------------------
// Tool export
// ---------------------------------------------------------------------------

export const WebSearchTool = buildTool({
  name: WEB_SEARCH_TOOL_NAME,
  searchHint: 'search the web for current information',
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  async description(input) {
    return `${PRODUCT_DISPLAY_NAME} wants to search the web for: ${input.query}`
  },
  userFacingName() {
    return 'Web Search'
  },
  getToolUseSummary,
  getActivityDescription(input) {
    const summary = getToolUseSummary(input)
    return summary ? `Searching for ${summary}` : 'Searching the web'
  },
  isEnabled() {
    // DuckDuckGo needs no key, so a backend is always available.
    return getAvailableProviders().length > 0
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
  async checkPermissions(_input): Promise<PermissionResult> {
    return {
      behavior: 'passthrough',
      message: 'WebSearchTool requires permission.',
      suggestions: [
        {
          type: 'addRules',
          rules: [{ toolName: WEB_SEARCH_TOOL_NAME }],
          behavior: 'allow',
          destination: 'localSettings',
        },
      ],
    }
  },
  async prompt() {
    return getWebSearchPrompt()
  },
  renderToolUseMessage,
  renderToolUseProgressMessage,
  renderToolResultMessage,
  extractSearchText() {
    // renderToolResultMessage shows only "Did N searches in Xs" chrome —
    // the results[] content never appears on screen. Heuristic would index
    // string entries in results[] (phantom match). Nothing to search.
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
  async call(input, context) {
    const providerOutput = await runSearch(
      {
        query: input.query,
        allowed_domains: input.allowed_domains,
        blocked_domains: input.blocked_domains,
        num_results: input.num_results,
      },
      context.abortController.signal,
    )

    return { data: formatProviderOutput(providerOutput, input.query) }
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    const { query, results, provider } = output

    let formattedOutput = `Web search results for query: "${query}"\n`
    if (provider) {
      formattedOutput += `Provider: ${provider}\n`
    }
    formattedOutput += '\n'

    // Process the results array - it can contain both string summaries and search result objects.
    // Guard against null/undefined entries that can appear after JSON round-tripping
    // (e.g., from compaction or transcript deserialization).
    ;(results ?? []).forEach(result => {
      if (result == null) {
        return
      }
      if (typeof result === 'string') {
        // Text summary
        formattedOutput += result + '\n\n'
      } else {
        // Search result with links
        if (result.content?.length > 0) {
          formattedOutput +=
            result.content.map((hit, index) => formatHitLine(hit, index)).join('\n\n') +
            '\n\n'
        } else {
          formattedOutput += 'No links found.\n\n'
        }
      }
    })

    formattedOutput +=
      '\nREMINDER: You MUST include the sources above in your response to the user using markdown hyperlinks.'

    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: formattedOutput.trim(),
    }
  },
} satisfies ToolDef<InputSchema, Output, WebSearchProgress>)
