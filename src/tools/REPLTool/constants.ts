import {
  CODE_MODE_ENV_VAR,
  getOriginalProcessEnvBeforeSettings,
  isCodeModeEnvKey,
} from '../../utils/managedEnvConstants.js'
import { isEnvDefinedFalsy, isEnvTruthy } from '../../utils/envUtils.js'
import { AGENT_TOOL_NAME } from '../AgentTool/constants.js'
import { BASH_TOOL_NAME } from '../BashTool/toolName.js'
import { FILE_EDIT_TOOL_NAME } from '../FileEditTool/constants.js'
import { FILE_READ_TOOL_NAME } from '../FileReadTool/constants.js'
import { FILE_WRITE_TOOL_NAME } from '../FileWriteTool/constants.js'
import { GLOB_TOOL_NAME } from '../GlobTool/prompt.js'
import { GREP_TOOL_NAME } from '../GrepTool/prompt.js'
import { NOTEBOOK_EDIT_TOOL_NAME } from '../NotebookEditTool/constants.js'
import { POWERSHELL_TOOL_NAME } from '../PowerShellTool/toolName.js'

export const REPL_TOOL_NAME = 'REPL'
export { CODE_MODE_ENV_VAR }

export const CODE_MODE_RESUME_GUIDANCE =
  'This session was created in Code Mode and cannot be resumed with direct tools. ' +
  `Set ${CODE_MODE_ENV_VAR}=1, then run gakrcli --resume in an interactive terminal and select the session. ` +
  'If you previously opted out, remove or change the setting in your environment or user settings.'

export const CODE_MODE_STARTUP_NOTICE = `Experimental Code Mode is active. The model can orchestrate tools through JavaScript in this interactive session. This session can be resumed only when ${CODE_MODE_ENV_VAR} is enabled.`

/**
 * Session-stable Code Mode activation. The interactive CLI resolves this once
 * during startup from the pre-settings process environment plus user settings.
 * Programmatic entrypoints never enable it, so the default state is direct tools.
 */
let replModeEligibleForSession = false
let replModeConversationOverride: boolean | undefined

export function setReplModeEnabledForSession(enabled: boolean): void {
  replModeEligibleForSession = enabled
  replModeConversationOverride = undefined
}

export function isReplModeEligibleForSession(): boolean {
  return replModeEligibleForSession
}

export function getReplModeConversationOverride(): boolean | undefined {
  return replModeConversationOverride
}

export function setReplModeForConversation(enabled: boolean | undefined): void {
  replModeConversationOverride = enabled
}

export function resetReplModeToSessionEligibility(): boolean {
  replModeConversationOverride = undefined
  return replModeEligibleForSession
}

export function isReplModeEnabled(): boolean {
  return replModeConversationOverride ?? replModeEligibleForSession
}

/**
 * Resolve the experimental enablement without reading mutable process.env.
 *
 * Accepted sources are exactly the original process environment and user-level
 * settings env. Project and local settings are filtered before this point and
 * are never accepted. An explicitly falsy value in either accepted source wins
 * over a truthy value in the other. Legacy GAKR_CODE_REPL, GAKR_REPL_MODE,
 * and USER_TYPE=ant intentionally have no effect.
 */
export function resolveCodeModeEnablement(input: {
  originalProcessEnv?: Readonly<Record<string, string | undefined>>
  userSettingsEnv?: Readonly<Record<string, string | undefined>>
  isInteractive: boolean
  entrypoint: string | undefined
  platform?: NodeJS.Platform
}): boolean {
  if (!input.isInteractive || input.entrypoint !== 'cli') return false

  const { platform = process.platform, userSettingsEnv } = input
  // Windows applies differently cased aliases in settings order, so the
  // final matching key supplies the value for the existing opt-out rule.
  const userSettingsKey =
    platform === 'win32'
      ? (Object.keys(userSettingsEnv ?? {}).findLast(isCodeModeEnvKey) ??
        CODE_MODE_ENV_VAR)
      : CODE_MODE_ENV_VAR
  const acceptedValues = [
    input.originalProcessEnv?.[CODE_MODE_ENV_VAR],
    userSettingsEnv?.[userSettingsKey],
  ]
  if (acceptedValues.some(isEnvDefinedFalsy)) return false
  return acceptedValues.some(isEnvTruthy)
}

export function shouldShowCodeModeConsent(
  enablement: boolean,
  hasAcknowledged: boolean,
): boolean {
  return enablement && !hasAcknowledged
}

export function resolveCodeModeActivationAfterConsent(input: {
  enablement: boolean
  hasAcknowledged: boolean
  consentAccepted?: boolean
}): boolean {
  if (!input.enablement) return false
  return input.hasAcknowledged || input.consentAccepted === true
}

/**
 * The process env snapshot captured before settings env application. This is
 * the only process-env input to activation; later process.env mutations from
 * settings, provider profiles, or tests must not toggle the session mode.
 */
export function getCodeModeOriginalProcessEnv(): Readonly<
  Record<string, string | undefined>
> {
  return getOriginalProcessEnvBeforeSettings()
}

/**
 * Tools that are only accessible via REPL when REPL mode is enabled.
 * When REPL mode is on, these tools are hidden from GakrCLI's direct use,
 * forcing GakrCLI to use REPL for batch operations.
 */
export const REPL_ONLY_TOOLS = new Set([
  FILE_READ_TOOL_NAME,
  FILE_WRITE_TOOL_NAME,
  FILE_EDIT_TOOL_NAME,
  GLOB_TOOL_NAME,
  GREP_TOOL_NAME,
  BASH_TOOL_NAME,
  NOTEBOOK_EDIT_TOOL_NAME,
  POWERSHELL_TOOL_NAME,
  AGENT_TOOL_NAME,
])

/**
 * Guest-facing ergonomic aliases for primitive tools. Canonical names remain
 * the authoritative tool identity; these aliases only affect function names
 * installed inside the QuickJS guest.
 */
export const REPL_ERGONOMIC_ALIASES: ReadonlyMap<string, string> = new Map([
  [FILE_READ_TOOL_NAME, 'read'],
  [FILE_WRITE_TOOL_NAME, 'write'],
  [FILE_EDIT_TOOL_NAME, 'edit'],
  [GLOB_TOOL_NAME, 'glob'],
  [GREP_TOOL_NAME, 'grep'],
  [BASH_TOOL_NAME, 'bash'],
  [NOTEBOOK_EDIT_TOOL_NAME, 'notebookEdit'],
  [POWERSHELL_TOOL_NAME, 'powerShell'],
  [AGENT_TOOL_NAME, 'agent'],
])

export function getReplErgonomicAlias(toolName: string): string | undefined {
  return REPL_ERGONOMIC_ALIASES.get(toolName)
}

/**
 * Suffix appended to "No such tool available" when Code Mode hid the tool from
 * direct use, so the model is pointed at the REPL sandbox instead of guessing.
 * Callers must also confirm the REPL tool is present in the session.
 */
export function getReplOnlyToolUnavailableHint(
  toolName: string,
): string | null {
  if (!isReplModeEnabled() || !REPL_ONLY_TOOLS.has(toolName)) return null
  return ` "${toolName}" is not a direct tool in Code Mode — it exists only inside the REPL tool. Call REPL with code like: return await ${toolName}({ ... })`
}
