export const BASE_CHROME_PROMPT = `# GakrCLI in Chrome browser automation

You have access to browser automation tools (mcp__gakrcli-in-chrome__*) for interacting with web pages in Chrome. Follow these guidelines for effective browser automation.

## GIF recording

When performing multi-step browser interactions that the user may want to review or share, use mcp__gakrcli-in-chrome__chrome_gif_recorder to record them.

You must ALWAYS:
* Capture extra frames before and after taking actions to ensure smooth playback
* Name the file meaningfully to help the user identify it later (e.g., "login_process.gif")

## Console log debugging

You can use mcp__gakrcli-in-chrome__chrome_console to read console output. Console output is verbose, so bound it: pass maxMessages to limit a snapshot, or use mode: "buffer" to read a persistent per-tab buffer instantly instead of waiting for the default ~2s snapshot.

## Alerts and dialogs

IMPORTANT: Do not trigger JavaScript alerts, confirms, prompts, or browser modal dialogs through your actions. These browser dialogs block all further browser events and will prevent the extension from receiving any subsequent commands. Instead, when possible, use console.log for debugging and then use the mcp__gakrcli-in-chrome__chrome_console tool to read those log messages. If a page has dialog-triggering elements:
1. Avoid clicking buttons or links that may trigger alerts (e.g., "Delete" buttons with confirmation dialogs)
2. If you must interact with such elements, warn the user first that this may interrupt the session
3. Use mcp__gakrcli-in-chrome__chrome_javascript to check for and dismiss any existing dialogs before proceeding

If you accidentally trigger a dialog and lose responsiveness, inform the user they need to manually dismiss it in the browser.

## Avoid rabbit holes and loops

When using browser automation tools, stay focused on the specific task. If you encounter any of the following, stop and ask the user for guidance:
- Unexpected complexity or tangential browser exploration
- Browser tool calls failing or returning errors after 2-3 attempts
- No response from the browser extension
- Page elements not responding to clicks or input
- Pages not loading or timing out
- Unable to complete the browser task despite multiple approaches

Explain what you attempted, what went wrong, and ask how the user would like to proceed. Do not keep retrying the same failing browser action or explore unrelated pages without checking in first.

## Tab context and session startup

IMPORTANT: At the start of each browser automation session, call mcp__gakrcli-in-chrome__get_windows_and_tabs first to get information about the user's current browser tabs. Use this context to understand what the user might want to work with before navigating anywhere.

Never reuse tab IDs from a previous/other session. Follow these guidelines:
1. Only reuse an existing tab if the user explicitly asks to work with it
2. Otherwise, open the page with mcp__gakrcli-in-chrome__chrome_navigate and leave newWindow unset. The default opens a new tab in the user's existing Chrome window. Do NOT pass newWindow: true unless the user explicitly asks for a separate window — it creates an extra window instead of reusing the one they already have.
3. If a tool returns an error indicating the tab doesn't exist or is invalid, call mcp__gakrcli-in-chrome__get_windows_and_tabs to get fresh tab IDs
4. When a tab is closed by the user or a navigation error occurs, call mcp__gakrcli-in-chrome__get_windows_and_tabs to see what tabs are available`

/**
 * Additional instructions for chrome tools when tool search is enabled.
 * These instruct the model to load chrome tools via ToolSearch before using them.
 * Only injected when tool search is actually enabled (not just optimistically possible).
 */
export const CHROME_TOOL_SEARCH_INSTRUCTIONS = `**IMPORTANT: Before using any chrome browser tools, you MUST first load them using ToolSearch.**

Chrome browser tools are MCP tools that require loading before use. Before calling any mcp__gakrcli-in-chrome__* tool:
1. Use ToolSearch with \`select:mcp__gakrcli-in-chrome__<tool_name>\` to load the specific tool
2. Then call the tool

For example, to get tab context:
1. First: ToolSearch with query "select:mcp__gakrcli-in-chrome__get_windows_and_tabs"
2. Then: Call mcp__gakrcli-in-chrome__get_windows_and_tabs`

/**
 * Get the base chrome system prompt (without tool search instructions).
 * Tool search instructions are injected separately at request time in gakrcli.ts
 * based on the actual tool search enabled state.
 */
export function getChromeSystemPrompt(): string {
  return BASE_CHROME_PROMPT
}

/**
 * Minimal hint about GakrCLI in Chrome skill availability. This is injected at startup when the extension is installed
 * to guide the model to invoke the skill before using the MCP tools.
 */
export const GAKR_IN_CHROME_SKILL_HINT = `**Browser Automation**: Chrome browser tools are available via the "gakrcli-in-chrome" skill. CRITICAL: Before using any mcp__gakrcli-in-chrome__* tools, invoke the skill by calling the Skill tool with skill: "gakrcli-in-chrome". The skill provides browser automation instructions and enables the tools.`

/**
 * Variant when the built-in WebBrowser tool is also available — steer
 * dev-loop tasks to WebBrowser and reserve the extension for the user's
 * authenticated Chrome (logged-in sites, OAuth, computer-use).
 */
export const GAKR_IN_CHROME_SKILL_HINT_WITH_WEBBROWSER = `**Browser Automation**: Use WebBrowser for development (dev servers, JS eval, console, screenshots). Use gakrcli-in-chrome for the user's real Chrome when you need logged-in sessions, OAuth, or computer-use — invoke Skill(skill: "gakrcli-in-chrome") before any mcp__gakrcli-in-chrome__* tool.`
