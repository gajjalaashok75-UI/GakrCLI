export const IMAGE_SEARCH_TOOL_NAME = 'ImageSearch'

export function getImageSearchPrompt(): string {
  return `
- Searches the web for image references across several backends at once (DuckDuckGo, Bing, Openverse)
- Adds the image APIs of any configured provider (Firecrawl, Tavily, Brave, Bing) to the same request
- Returns image/page links that can be cited or opened by the user
- Keeps working when one backend is rate-limited or a key is rejected
- Supports optional domain filtering (allow/block)
- Use this tool when the user needs images. Use WebSearch for general web information and WebFetch to read a page

CRITICAL REQUIREMENT - You MUST follow this:
  - After answering the user's question, include a "Sources:" section at the end
  - In Sources, list relevant URLs as markdown hyperlinks: [Title](URL)
`
}
