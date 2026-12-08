/**
 * Environment variables that control inference routing: which provider to use,
 * which endpoint to hit, and which model IDs to send.
 *
 * When GAKR_CODE_PROVIDER_MANAGED_BY_HOST is truthy in the spawn env, these
 * are stripped from settings-sourced env so the host's routing config isn't
 * overridden by a user's ~/.gakrcli/settings.json — e.g. a Bedrock setup for
 * terminal CLI that would break a host that only supports first-party auth.
 *
 * @[MODEL LAUNCH]: New models usually don't need changes here —
 * VERTEX_REGION_GAKR_* is prefix-matched. New providers or new routing
 * config vars (endpoint, project, region, auth) do.
 */
const PROVIDER_MANAGED_ENV_VARS = new Set([
  // The flag itself — settings can't unset it once the host set it
  'GAKR_CODE_PROVIDER_MANAGED_BY_HOST',
  // Provider selection
  'GAKR_CODE_USE_BEDROCK',
  'GAKR_CODE_USE_VERTEX',
  'GAKR_CODE_USE_GEMINI_VERTEX',
  'GAKR_CODE_USE_FOUNDRY',
  'GAKR_CODE_USE_GITHUB',
  'GAKR_CODE_USE_GEMINI',
  'GAKR_CODE_USE_MISTRAL',
  'GAKR_CODE_USE_OPENAI',
  'GAKR_CODE_USE_NVIDIA',
  // Endpoint config (base URLs, project/resource identifiers)
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'ANTHROPIC_VERTEX_BASE_URL',
  'ANTHROPIC_FOUNDRY_BASE_URL',
  'ANTHROPIC_FOUNDRY_RESOURCE',
  'ANTHROPIC_VERTEX_PROJECT_ID',
  'OPENAI_BASE_URL',
  'OPENAI_API_BASE',
  'OPENAI_AZURE_STYLE',
  'GEMINI_BASE_URL',
  'GEMINI_VERTEX_PROJECT',
  'GOOGLE_CLOUD_PROJECT',
  'GCLOUD_PROJECT',
  'GOOGLE_PROJECT_ID',
  'MISTRAL_BASE_URL',
  'NVIDIA_BASE_URL',
  'NVIDIA_NIM',
  // Region routing (per-model VERTEX_REGION_GAKR_* handled by prefix below)
  'CLOUD_ML_REGION',
  'GEMINI_VERTEX_LOCATION',
  // Auth
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'GAKR_CODE_OAUTH_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK',
  'ANTHROPIC_FOUNDRY_API_KEY',
  'OPENAI_API_KEY',
  'OPENAI_API_KEYS',
  'OPENAI_AUTH_HEADER',
  'OPENAI_AUTH_HEADER_VALUE',
  'OPENAI_AUTH_SCHEME',
  'GEMINI_API_KEY',
  'GEMINI_ACCESS_TOKEN',
  'GEMINI_AUTH_MODE',
  'GOOGLE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'MISTRAL_API_KEY',
  'NVIDIA_API_KEY',
  'GAKR_CODE_SKIP_BEDROCK_AUTH',
  'GAKR_CODE_SKIP_VERTEX_AUTH',
  'GAKR_CODE_SKIP_FOUNDRY_AUTH',
  // Model defaults — often set to provider-specific ID formats
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION',
  'ANTHROPIC_DEFAULT_OPUS_MODEL_NAME',
  'ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION',
  'ANTHROPIC_DEFAULT_SONNET_MODEL_NAME',
  'ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION',
  'GAKR_CODE_SUBAGENT_MODEL',
  'OPENAI_MODEL',
  'GEMINI_MODEL',
  'GEMINI_VERTEX_MODEL',
  'MISTRAL_MODEL',
  'NVIDIA_MODEL',
])

const PROVIDER_MANAGED_ENV_PREFIXES = [
  // Per-model Vertex region overrides — scales with model releases, so
  // prefix-matched to avoid drift on each launch.
  'VERTEX_REGION_GAKR_',
]

export function isProviderManagedEnvVar(key: string): boolean {
  const upper = key.toUpperCase()
  return (
    PROVIDER_MANAGED_ENV_VARS.has(upper) ||
    PROVIDER_MANAGED_ENV_PREFIXES.some(p => upper.startsWith(p))
  )
}

/**
 * Dangerous shell settings that can execute arbitrary shell code
 */
export const DANGEROUS_SHELL_SETTINGS = [
  'apiKeyHelper',
  'awsAuthRefresh',
  'awsCredentialExport',
  'gcpAuthRefresh',
  'otelHeadersHelper',
  'statusLine',
] as const

/**
 * Safe environment variables that can be applied before trust dialog.
 * These are GakrCLI Code specific settings that don't pose security risks.
 *
 * IMPORTANT: This is the source of truth for which env vars are safe.
 * Any env var NOT in this list is considered dangerous and will trigger
 * a security dialog when set via remote managed settings.
 *
 * Dangerous env vars (NOT in this list):
 *
 * === REDIRECT TO ATTACKER-CONTROLLED SERVER ===
 * - ANTHROPIC_BASE_URL, ANTHROPIC_BEDROCK_BASE_URL, ANTHROPIC_FOUNDRY_BASE_URL, ANTHROPIC_VERTEX_BASE_URL
 * - HTTP_PROXY, HTTPS_PROXY, NO_PROXY, http_proxy, https_proxy, no_proxy
 * - OTEL_EXPORTER_OTLP_ENDPOINT, OTEL_EXPORTER_OTLP_LOGS_ENDPOINT, OTEL_EXPORTER_OTLP_METRICS_ENDPOINT
 *
 * === TRUST ATTACKER-CONTROLLED SERVER ===
 * - NODE_TLS_REJECT_UNAUTHORIZED
 * - NODE_EXTRA_CA_CERTS
 *
 * === SWITCH TO ATTACKER-CONTROLLED PROJECT ===
 * - ANTHROPIC_FOUNDRY_RESOURCE
 * - ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN
 * - AWS_BEARER_TOKEN_BEDROCK
 */
export const SAFE_ENV_VARS = new Set([
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_CUSTOM_MODEL_OPTION',
  'ANTHROPIC_CUSTOM_MODEL_OPTION_DESCRIPTION',
  'ANTHROPIC_CUSTOM_MODEL_OPTION_NAME',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION',
  'ANTHROPIC_DEFAULT_OPUS_MODEL_NAME',
  'ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION',
  'ANTHROPIC_DEFAULT_SONNET_MODEL_NAME',
  'ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'AWS_DEFAULT_REGION',
  'AWS_PROFILE',
  'AWS_REGION',
  'BASH_DEFAULT_TIMEOUT_MS',
  'BASH_MAX_OUTPUT_LENGTH',
  'BASH_MAX_TIMEOUT_MS',
  'GAKR_BASH_MAINTAIN_PROJECT_WORKING_DIR',
  'GAKR_CODE_API_KEY_HELPER_TTL_MS',
  'GAKR_CODE_DISABLE_EXPERIMENTAL_BETAS',
  'GAKR_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'GAKR_CODE_DISABLE_TERMINAL_TITLE',
  'GAKR_CODE_ENABLE_TELEMETRY',
  'GAKR_CODE_EXPERIMENTAL_AGENT_TEAMS',
  'GAKR_CODE_IDE_SKIP_AUTO_INSTALL',
  'GAKR_CODE_MAX_OUTPUT_TOKENS',
  'GAKR_CODE_SKIP_BEDROCK_AUTH',
  'GAKR_CODE_SKIP_FOUNDRY_AUTH',
  'GAKR_CODE_SKIP_VERTEX_AUTH',
  'GAKR_CODE_SUBAGENT_MODEL',
  'GAKR_CODE_USE_BEDROCK',
  'GAKR_CODE_USE_FOUNDRY',
  'GAKR_CODE_USE_GITHUB',
  'GAKR_CODE_USE_VERTEX',
  'DISABLE_AUTOUPDATER',
  'DISABLE_BUG_COMMAND',
  'DISABLE_COST_WARNINGS',
  'DISABLE_ERROR_REPORTING',
  'DISABLE_FEEDBACK_COMMAND',
  'DISABLE_TELEMETRY',
  'ENABLE_TOOL_SEARCH',
  // Provider auth mode is a safe setting; project ids deliberately are not
  // listed — a project id from untrusted settings would switch provider
  // traffic to an attacker-controlled project.
  'GEMINI_AUTH_MODE',
  'MAX_MCP_OUTPUT_TOKENS',
  'MAX_THINKING_TOKENS',
  'MCP_TIMEOUT',
  'MCP_TOOL_TIMEOUT',
  'OTEL_EXPORTER_OTLP_HEADERS',
  'OTEL_EXPORTER_OTLP_LOGS_HEADERS',
  'OTEL_EXPORTER_OTLP_LOGS_PROTOCOL',
  'OTEL_EXPORTER_OTLP_METRICS_CLIENT_CERTIFICATE',
  'OTEL_EXPORTER_OTLP_METRICS_CLIENT_KEY',
  'OTEL_EXPORTER_OTLP_METRICS_HEADERS',
  'OTEL_EXPORTER_OTLP_METRICS_PROTOCOL',
  'OTEL_EXPORTER_OTLP_PROTOCOL',
  'OTEL_EXPORTER_OTLP_TIMEOUT',
  'OTEL_EXPORTER_OTLP_TRACES_HEADERS',
  'OTEL_LOG_TOOL_DETAILS',
  'OTEL_LOG_USER_PROMPTS',
  'OTEL_LOGS_EXPORT_INTERVAL',
  'OTEL_LOGS_EXPORTER',
  'OTEL_METRIC_EXPORT_INTERVAL',
  'OTEL_METRICS_EXPORTER',
  'OTEL_METRICS_INCLUDE_ACCOUNT_UUID',
  'OTEL_METRICS_INCLUDE_SESSION_ID',
  'OTEL_METRICS_INCLUDE_VERSION',
  'OTEL_RESOURCE_ATTRIBUTES',
  'USE_BUILTIN_RIPGREP',
  'VERTEX_REGION_GAKR_3_5_HAIKU',
  'VERTEX_REGION_GAKR_3_5_SONNET',
  'VERTEX_REGION_GAKR_3_7_SONNET',
  'VERTEX_REGION_GAKR_4_0_OPUS',
  'VERTEX_REGION_GAKR_4_0_SONNET',
  'VERTEX_REGION_GAKR_4_1_OPUS',
  'VERTEX_REGION_GAKR_4_5_SONNET',
  'VERTEX_REGION_GAKR_4_6_SONNET',
  'VERTEX_REGION_GAKR_HAIKU_4_5',
])

export const CODE_MODE_ENV_VAR = 'GAKR_CODE_EXPERIMENTAL_CODE_MODE'

export function isCodeModeEnvKey(key: string): boolean {
  return key.toUpperCase() === CODE_MODE_ENV_VAR
}

/**
 * Snapshot of the process environment before any settings-sourced env is
 * applied. managedEnv.ts imports this module before every settings merge, so
 * module evaluation is the earliest reliable capture point owned by the
 * settings-env pipeline. Code Mode activation must use this snapshot rather
 * than rereading mutable process.env after settings or provider profiles run.
 */
const originalProcessEnvBeforeSettings: Readonly<
  Record<string, string | undefined>
> = Object.freeze({
  // eslint-disable-next-line custom-rules/no-process-env-top-level -- intentional pre-settings snapshot
  [CODE_MODE_ENV_VAR]: process.env[CODE_MODE_ENV_VAR],
})

export function getOriginalProcessEnvBeforeSettings(): Readonly<
  Record<string, string | undefined>
> {
  return originalProcessEnvBeforeSettings
}
