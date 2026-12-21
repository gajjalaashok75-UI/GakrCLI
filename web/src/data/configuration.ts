// Seeded from src/utils/settings/types.ts (SettingsSchema), the global config
// schema in src/utils/config.ts, and the env var definitions under src/utils/.

export interface SettingsFile {
  path: string
  scope: string
  notes: string
}

export const settingsFiles: SettingsFile[] = [
  {
    path: '~/.gakrcli/settings.json',
    scope: 'user',
    notes: 'Global settings for every project on the machine. GAKR_CONFIG_DIR moves the whole config home elsewhere.',
  },
  {
    path: '.gakrcli/settings.json',
    scope: 'project',
    notes: 'Shared project settings, committed to the repo.',
  },
  {
    path: '.gakrcli/settings.local.json',
    scope: 'local',
    notes: 'Per-machine overrides for one project; typically gitignored.',
  },
  {
    path: 'managed settings (enterprise drop-in)',
    scope: 'managed',
    notes: 'Policy settings delivered by an administrator. Managed permission and MCP rules can be locked so user and project layers cannot widen them.',
  },
  {
    path: '~/.gakrcli.json',
    scope: 'global app config',
    notes: 'Not settings.json: this file holds app state and preferences such as theme, verbose, editor mode, and the per-project entries (including MCP enable/disable) under projects[<abs path>].',
  },
  {
    path: '~/.gakrcli/keybindings.json',
    scope: 'user',
    notes: 'Keyboard shortcut overrides; GAKR_CONFIG_DIR moves this under the configured config home.',
  },
  {
    path: '~/.gakrcli/memory/ and GAKRCLI.md',
    scope: 'instructions & memory',
    notes: 'GAKRCLI.md (or .gakrcli/GAKRCLI.md) is project instructions loaded at session start. Auto-memory markdown files and session summaries live under the config home.',
  },
]

export interface SettingOption {
  key: string
  description: string
}

export const settingOptions: SettingOption[] = [
  { key: 'model', description: "Default model (alias like 'sonnet' or a full model name)." },
  { key: 'effortLevel', description: 'Default reasoning effort: low, medium, high, xhigh, max, or ultracode.' },
  { key: 'agent', description: 'Default agent for new sessions.' },
  { key: 'permissions', description: 'Allow/ask/deny rules plus defaultMode, additionalDirectories, and the sandbox-related knobs.' },
  { key: 'env', description: 'Environment variables applied to every session. Values that would reroute provider traffic are filtered out of project and local layers.' },
  { key: 'hooks', description: 'Shell hooks that run on tool and session events (PreToolUse, PostToolUse, SessionStart, …).' },
  { key: 'sandbox', description: 'Sandbox behavior: enablement, auto-allow of sandboxed bash, excluded commands, and network settings.' },
  { key: 'enableAllProjectMcpServers', description: 'Approve every server declared in a project .mcp.json without prompting.' },
  { key: 'allowedMcpServers / deniedMcpServers', description: 'Managed-allowlist control over which MCP servers may run.' },
  { key: 'autoUpdatesChannel', description: 'Release channel used by the auto-updater (stable or latest).' },
  { key: 'autoMemoryEnabled', description: 'Turn auto-memory reads and writes off, e.g. for regulated repositories.' },
  { key: 'autoDreamEnabled', description: 'Enable background memory consolidation (auto-dream).' },
  { key: 'includeCoAuthoredBy / attribution', description: 'Control the co-author trailer and commit attribution text on commits the agent creates.' },
  { key: 'language', description: 'Display language for the interface (en, zh, or auto).' },
  { key: 'statusLine', description: 'Status line configuration: what it shows and the command or template behind it.' },
  { key: 'webBrowser', description: 'WebBrowser tool options such as headless/headed mode, window size, and position.' },
  { key: 'fastMode', description: 'Default fast mode for the session, plus whether a per-session opt-in is required.' },
  { key: 'smartRouting', description: 'Experimental auto-routing: classify each turn as simple or strong and use the configured model for that role.' },
  { key: 'artifactNetlifyToken / artifactNetlifySite / artifactVercelToken / artifactVercelProject', description: 'Saved by /artifacts: backend tokens and optional default site/project for Netlify and Vercel publishing.' },
]

export interface EnvVar {
  name: string
  description: string
}

export const envVars: EnvVar[] = [
  { name: 'GAKR_CONFIG_DIR', description: 'Move the config home (settings, keybindings, memory, plugins). Defaults to ~/.gakrcli.' },
  { name: 'GAKRCLI_WORKSPACE_DIR', description: 'Override the workspace root that holds projects, sessions, and history. Defaults to <config home>/workspace.' },
  { name: 'ANTHROPIC_API_KEY', description: 'Anthropic API key. In --bare mode this is the only accepted Anthropic credential.' },
  { name: 'ANTHROPIC_AUTH_TOKEN', description: 'Bearer token alternative to an Anthropic API key.' },
  { name: 'OPENAI_API_KEY', description: 'Key for OpenAI-compatible providers and gateways.' },
  { name: 'OPENAI_BASE_URL', description: 'Base URL of an OpenAI-compatible /v1 endpoint (OpenRouter, LM Studio, LiteLLM, Ollama, …).' },
  { name: 'OPENAI_MODEL', description: 'Model name to request from the OpenAI-compatible endpoint.' },
  { name: 'GEMINI_API_KEY', description: 'Google Gemini API key (GOOGLE_API_KEY is also read).' },
  { name: 'GEMINI_BASE_URL', description: 'Override the Gemini endpoint.' },
  { name: 'GEMINI_MODEL', description: 'Gemini model override.' },
  { name: 'MISTRAL_API_KEY', description: 'Mistral API key for the native Mistral route.' },
  { name: 'MISTRAL_MODEL / MISTRAL_BASE_URL', description: 'Mistral model and endpoint overrides.' },
  { name: 'NVIDIA_API_KEY', description: 'NVIDIA NIM key (https://integrate.api.nvidia.com/v1).' },
  { name: 'NVIDIA_MODEL / NVIDIA_BASE_URL', description: 'NVIDIA NIM model and endpoint overrides.' },
  { name: 'GITHUB_TOKEN', description: 'GitHub token for GitHub Models and PR workflows (GH_TOKEN is also read).' },
  { name: 'NEARAI_API_KEY', description: 'NEAR AI unified gateway key.' },
  { name: 'MIMO_API_KEY', description: 'Xiaomi MiMo API key.' },
  { name: 'OPENCODE_API_KEY', description: 'OpenCode Zen / Go gateway key.' },
  { name: 'MINIMAX_API_KEY', description: 'MiniMax key, used through an OpenAI-compatible endpoint.' },
  { name: 'GAKR_CODE_USE_<PROVIDER>', description: 'Select a provider route without /provider: _OPENAI, _GEMINI, _MISTRAL, _NVIDIA, _BEDROCK, _VERTEX, _FOUNDRY, _GITHUB.' },
  { name: 'GAKR_CODE_EXPERIMENTAL_CODE_MODE', description: 'Turn on experimental Code Mode: the model orchestrates tools through JavaScript in the REPL sandbox.' },
  { name: 'GAKR_CODE_SIMPLE', description: 'Set automatically by --bare for minimal mode.' },
  { name: 'HTTP_PROXY / HTTPS_PROXY', description: 'Route API traffic through a proxy.' },
  { name: 'NODE_EXTRA_CA_CERTS', description: 'Extra CA certificates for corporate TLS interception.' },
  { name: 'GAKR_CODE_DISABLE_NONESSENTIAL_TRAFFIC', description: 'Disable non-essential network traffic (telemetry, tips, update checks).' },
  { name: 'GAKR_ARTIFACT_NETLIFY_TOKEN / GAKR_ARTIFACT_VERCEL_TOKEN', description: 'Fallback tokens for artifact publish backends when none are saved from /artifacts.' },
  { name: 'GAKR_ARTIFACT_PROVIDER', description: 'Default artifact publish backend when the tool call does not choose one (netlify or vercel).' },
  { name: 'GAKR_ARTIFACTS_URL / GAKR_ARTIFACTS_TOKEN', description: 'Endpoint and token for the artifact tool upload action to a self-hosted service.' },
]
