export const VIDEO_SEARCH_TOOL_NAME = 'VideoSearch'

export function getVideoSearchPrompt(): string {
  return `
- Searches the web for videos across several backends at once (DuckDuckGo, Bing, YouTube)
- Adds Brave and Bing video APIs when those keys are configured
- Returns video links that can be cited or opened by the user
- Keeps working when one backend is rate-limited or a key is rejected
- Supports optional domain filtering (allow/block)
- Use this tool when the user needs videos. Use WebSearch for general web information and WebFetch to read a page

CRITICAL REQUIREMENT - You MUST follow this:
  - After answering the user's question, include a "Sources:" section at the end
  - In Sources, list relevant URLs as markdown hyperlinks: [Title](URL)
`
}
