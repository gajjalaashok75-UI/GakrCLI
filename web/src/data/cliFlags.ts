// Seeded from the commander option definitions in src/main.tsx.
// Hidden/internal flags (hideHelp) are intentionally excluded.

export interface CliFlag {
  flag: string
  arg?: string
  description: string
}

export interface FlagGroup {
  id: string
  label: string
  intro?: string
  flags: CliFlag[]
}

export interface Subcommand {
  name: string
  usage: string
  description: string
}

export const flagGroups: FlagGroup[] = [
  {
    id: 'core',
    label: 'core',
    flags: [
      { flag: '-v, --version', description: 'Show the installed version and exit.' },
      { flag: '-h, --help', description: 'Display help for the command.' },
      { flag: '-p, --print', description: 'Print the response and exit (useful for pipes and scripts). The workspace trust dialog is skipped — only use in directories you trust.' },
      { flag: '--bare', description: 'Minimal mode: skip hooks, LSP, plugin sync, attribution, auto-memory, keychain reads, and GAKRCLI.md auto-discovery. Provide context explicitly via --system-prompt, --add-dir, --mcp-config, --settings, --agents, or --plugin-dir.' },
      { flag: '-d, --debug', arg: '[filter]', description: 'Enable debug mode with optional category filtering (e.g. "api,hooks" or "!file").' },
      { flag: '--debug-file', arg: '<path>', description: 'Write debug logs to a specific file path (implicitly enables debug mode).' },
      { flag: '--verbose', description: 'Override the verbose mode setting from config.' },
    ],
  },
  {
    id: 'io',
    label: 'input & output formats',
    intro: 'These flags shape non-interactive runs with --print, e.g. in scripts and CI.',
    flags: [
      { flag: '--output-format', arg: '<format>', description: 'Output format (with --print): "text" (default), "json" (single result), or "stream-json" (realtime streaming).' },
      { flag: '--input-format', arg: '<format>', description: 'Input format (with --print): "text" (default) or "stream-json" (realtime streaming input).' },
      { flag: '--json-schema', arg: '<schema>', description: 'JSON Schema for structured output validation of the final result.' },
      { flag: '--include-hook-events', description: 'Include hook lifecycle events in the output stream (stream-json only).' },
      { flag: '--include-partial-messages', description: 'Include partial message chunks as they arrive (stream-json only).' },
      { flag: '--heartbeat', arg: '<duration>', description: 'Emit a liveness heartbeat while output is quiet (--print only, e.g. 30s or 2m).' },
      { flag: '--replay-user-messages', description: 'Re-emit user messages from stdin back on stdout for acknowledgment (stream-json in and out).' },
    ],
  },
  {
    id: 'model',
    label: 'model & provider',
    flags: [
      { flag: '--model', arg: '<model>', description: "Model for the session: an alias like 'sonnet' or 'opus', or a full model name." },
      { flag: '--provider', arg: '<provider>', description: 'AI provider to use (anthropic, openai, gemini, github, bedrock, vertex, ollama, …).' },
      { flag: '--effort', arg: '<level>', description: 'Effort level for model usage: low, medium, high, xhigh, max, or ultracode.' },
      { flag: '--fallback-model', arg: '<model>', description: 'Automatic fallback model when the default model is overloaded.' },
      { flag: '--agent', arg: '<agent>', description: "Agent for the current session. Overrides the 'agent' setting." },
      { flag: '--betas', arg: '<betas...>', description: 'Beta headers to include in API requests (API key users only).' },
    ],
  },
  {
    id: 'session',
    label: 'sessions',
    flags: [
      { flag: '-c, --continue', description: 'Continue the most recent conversation in the current directory.' },
      { flag: '-r, --resume', arg: '[id]', description: 'Resume a conversation by session ID, or open the interactive picker with an optional search term.' },
      { flag: '--fork-session', description: 'When resuming, branch the conversation into a new session ID. This does not create filesystem or worktree isolation.' },
      { flag: '--from-pr', arg: '[pr]', description: 'Resume a session linked to a PR by number/URL, or open the interactive picker.' },
      { flag: '--session-id', arg: '<uuid>', description: 'Use a specific session ID for the conversation (must be a valid UUID).' },
      { flag: '-n, --name', arg: '<name>', description: 'Set a display name for this session (shown in /resume and the terminal title).' },
      { flag: '--no-session-persistence', description: 'Disable session persistence — sessions are not saved to disk and cannot be resumed (--print only).' },
      { flag: '-w, --worktree', arg: '[name]', description: 'Run the session in an isolated git worktree, optionally named.' },
    ],
  },
  {
    id: 'permissions',
    label: 'permissions & tools',
    flags: [
      { flag: '--permission-mode', arg: '<mode>', description: 'Permission mode for the session: default, acceptEdits, plan, dontAsk, fullAccess, or bypassPermissions.' },
      { flag: '--allowed-tools', arg: '<tools...>', description: 'Comma or space-separated list of tool rules to allow (e.g. "Bash(git:*) Edit").' },
      { flag: '--disallowed-tools', arg: '<tools...>', description: 'Comma or space-separated list of tool rules to deny.' },
      { flag: '--tools', arg: '<tools...>', description: 'Restrict the built-in tool set: "" disables all tools, "default" enables all, or list names like "Bash,Edit,Read".' },
      { flag: '--dangerously-skip-permissions', description: 'Bypass all permission checks (alias: --yolo). Recommended only for sandboxes with no internet access.' },
      { flag: '--allow-dangerously-skip-permissions', description: 'Make permission bypass available as an option without enabling it by default.' },
      { flag: '--add-dir', arg: '<dirs...>', description: 'Additional directories to allow tool access to.' },
    ],
  },
  {
    id: 'prompt',
    label: 'system prompt',
    flags: [
      { flag: '--system-prompt', arg: '<prompt>', description: 'Replace the default system prompt for the session.' },
      { flag: '--append-system-prompt', arg: '<prompt>', description: 'Append to the default system prompt instead of replacing it.' },
    ],
  },
  {
    id: 'mcp',
    label: 'mcp',
    flags: [
      { flag: '--mcp-config', arg: '<configs...>', description: 'Load MCP servers from JSON files or strings (space-separated).' },
      { flag: '--strict-mcp-config', description: 'Only use MCP servers from --mcp-config, ignoring all other MCP configurations.' },
      { flag: '--mcp-debug', description: 'Deprecated: use --debug instead. Enables MCP debug mode.' },
    ],
  },
  {
    id: 'config',
    label: 'configuration',
    flags: [
      { flag: '--settings', arg: '<file-or-json>', description: 'Path to a settings JSON file, or a JSON string, with additional settings.' },
      { flag: '--setting-sources', arg: '<sources>', description: 'Comma-separated list of setting sources to load: user, project, local.' },
      { flag: '--agents', arg: '<json>', description: 'JSON object defining custom agents for the session.' },
      { flag: '--plugin-dir', arg: '<path>', description: 'Load plugins from a directory (repeatable).' },
      { flag: '--ide', description: 'Automatically connect to your IDE on startup if exactly one valid IDE is available.' },
      { flag: '--chrome', description: 'Enable the GakrCLI in Chrome integration (--no-chrome disables it).' },
      { flag: '--provider-env-file', arg: '<path>', description: 'Load provider environment variables from a file before validation (repeatable; values already set win).' },
      { flag: '--disable-slash-commands', description: 'Disable all skills for this session.' },
      { flag: '--file', arg: '<specs...>', description: 'File resources to download at startup, as file_id:relative_path.' },
    ],
  },
  {
    id: 'limits',
    label: 'limits & budgets',
    flags: [
      { flag: '--max-budget-usd', arg: '<amount>', description: 'Maximum dollar amount to spend on API calls (--print only).' },
      { flag: '--worktree', arg: '[name]', description: 'Run the session in a new git worktree, optionally named.' },
      { flag: '--tmux', description: 'Create a tmux session for the worktree (requires --worktree).' },
    ],
  },
]

export const subcommands: Subcommand[] = [
  {
    name: 'mcp',
    usage: 'gakrcli mcp <serve|add-json|add-from-gakrcli-desktop|remove|list|get|reset-project-choices>',
    description: 'Configure and manage MCP servers, or run GakrCLI itself as an MCP server (mcp serve).',
  },
  {
    name: 'ssh',
    usage: 'gakrcli ssh <host> [dir]',
    description: 'Run GakrCLI on a remote host over SSH. Deploys the binary and tunnels API auth back through your local machine — no remote setup needed.',
  },
  {
    name: 'server',
    usage: 'gakrcli server [--port] [--host] [--unix] [--workspace]',
    description: 'Start a session server that other clients can connect to, with idle and concurrency limits.',
  },
  {
    name: 'gateway',
    usage: 'gakrcli gateway <status|start [platform]|stop|configure|help>',
    description: 'Configure and run the messaging gateway worker for Telegram, Discord, and Slack.',
  },
  {
    name: 'skills',
    usage: 'gakrcli skills <list|show|validate|install|remove>',
    description: 'List, inspect, validate, install, and remove skills.',
  },
  {
    name: 'plugin',
    usage: 'gakrcli plugin <install|uninstall|enable|disable|update|list|validate|marketplace>',
    description: 'Manage plugins and marketplaces (alias: gakrcli plugins).',
  },
  {
    name: 'auth',
    usage: 'gakrcli auth <login|status|logout|xai>',
    description: 'Sign in, inspect authentication status, and sign out. auth xai manages xAI OAuth credentials.',
  },
  {
    name: 'agents',
    usage: 'gakrcli agents',
    description: 'List the agents configured for the current setting sources.',
  },
  {
    name: 'doctor',
    usage: 'gakrcli doctor [report] [--json] [--out <file>]',
    description: 'Diagnose the installation and runtime, optionally writing a redacted report.',
  },
  {
    name: 'auto-mode',
    usage: 'gakrcli auto-mode <defaults|config|critique>',
    description: 'Inspect the auto mode classifier configuration and get feedback on custom rules.',
  },
  {
    name: 'update',
    usage: 'gakrcli update',
    description: 'Check for updates and install the latest version (alias: upgrade).',
  },
  {
    name: 'install',
    usage: 'gakrcli install [stable|latest|<version>] [--force]',
    description: 'Install a GakrCLI native build, optionally pinning a version.',
  },
  {
    name: 'setup-token',
    usage: 'gakrcli setup-token',
    description: 'Set up a long-lived authentication token.',
  },
]
