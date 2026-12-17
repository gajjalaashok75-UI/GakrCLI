export const WEB_FETCH_TOOL_NAME = 'WebFetch'

export const DESCRIPTION = `
- Fetches content from a specified URL and converts it to markdown
- Takes a URL and an optional prompt as input
- Fetches the URL content, converts HTML to markdown
- With a prompt: processes the content with the prompt using a small, fast model and returns the model's response
- Without a prompt: returns the fetched page content directly (no model call), including its text, tables, links, and code blocks
- Use this tool when you need to retrieve and analyze web content, or to read a whole page
- To find sources for news, current events, or facts, use WebSearch first; one call returns multiple results. Then use WebFetch to read a URL from those results
- Use WebBrowser only for interactive browser tasks (logging in, filling forms, clicking through pages, screenshots, downloads, automation) or when a page needs JavaScript interaction that WebFetch cannot handle — not for simple search or page reading

Usage notes:
  - IMPORTANT: If an MCP-provided web fetch tool is available, prefer using that tool instead of this one, as it may have fewer restrictions.
  - The URL must be a fully-formed valid URL
  - HTTP URLs will be automatically upgraded to HTTPS
  - The prompt should describe what information you want to extract from the page
  - The prompt is optional. Provide it when you only need specific information extracted or summarized; omit it when you want the full page content
  - This tool is read-only and does not modify any files
  - Results may be summarized if the content is very large
  - Includes a self-cleaning 15-minute cache for faster responses when repeatedly accessing the same URL
  - When a URL redirects to a different host, the tool will inform you and provide the redirect URL in a special format. You should then make a new WebFetch request with the redirect URL to fetch the content.
  - For GitHub URLs, prefer using the gh CLI via Bash instead (e.g., gh pr view, gh issue view, gh api).
`

export function makeSecondaryModelPrompt(
  markdownContent: string,
  prompt: string,
  isPreapprovedDomain: boolean,
): string {
  const guidelines = isPreapprovedDomain
    ? `Provide a concise response based on the content above. Include relevant details, code examples, and documentation excerpts as needed.`
    : `Provide a concise response based only on the content above. In your response:
 - Enforce a strict 125-character maximum for quotes from any source document. Open Source Software is ok as long as we respect the license.
 - Use quotation marks for exact language from articles; any language outside of the quotation should never be word-for-word the same.
 - You are not a lawyer and never comment on the legality of your own prompts and responses.
 - Never produce or reproduce exact song lyrics.`

  return `
Web page content:
---
${markdownContent}
---

${prompt}

${guidelines}
`
}
