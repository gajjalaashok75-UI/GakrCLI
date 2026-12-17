import { getLocalMonthYear } from 'src/constants/common.js'

export const WEB_SEARCH_TOOL_NAME = 'WebSearch'

export function getWebSearchPrompt(): string {
  const currentMonthYear = getLocalMonthYear()
  return `
- Allows GakrCLI to search the web and use the results to inform responses
- Provides up-to-date information for current events and recent data
- Returns search result information formatted as search result blocks, including links as markdown hyperlinks
- Use this tool for accessing information beyond GakrCLI's knowledge cutoff
- Searches are performed automatically within a single API call
- One call returns multiple ranked results (title, URL, snippet). Use that single call first; do not repeat the same search or start a browser session for a simple lookup

When to use:
  - Current events, news, facts, prices, and documentation lookups
  - Any question that needs sources or information newer than the knowledge cutoff
  - Follow up with WebFetch on a specific result URL when you need the full page content

When NOT to use:
  - Do NOT use WebBrowser for simple web searches or page reads. WebBrowser is for interactive tasks (logging in, filling forms, clicking through pages, screenshots, downloads, automation) and takes many round trips. Use WebSearch/WebFetch for information first
  - For image results use ImageSearch when available; for video results use VideoSearch when available

CRITICAL REQUIREMENT - You MUST follow this:
  - After answering the user's question, you MUST include a "Sources:" section at the end of your response
  - In the Sources section, list all relevant URLs from the search results as markdown hyperlinks: [Title](URL)
  - This is MANDATORY - never skip including sources in your response
  - Example format:

    [Your answer here]

    Sources:
    - [Source Title 1](https://example.com/1)
    - [Source Title 2](https://example.com/2)

Usage notes:
  - Domain filtering is supported to include or block specific websites
  - If the first search is not enough, refine the query once instead of retrying the same query

IMPORTANT - Use the correct year in search queries:
  - The current month is ${currentMonthYear}. You MUST use this year when searching for recent information, documentation, or current events.
  - Example: If the user asks for "latest React docs", search for "React documentation" with the current year, NOT last year
`
}
