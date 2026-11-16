import { getIsNonInteractiveSession } from '../../bootstrap/state.js'
import type { Command, LocalCommandResult } from '../../types/command.js'
import { getGlobalConfig, saveGlobalConfig } from '../../utils/config.js'
import { isEnvDefinedFalsy, isEnvTruthy } from '../../utils/envUtils.js'
import {
  isFullscreenEnvEnabled,
  isTmuxControlMode,
} from '../../utils/fullscreen.js'

type DisplayMode = 'fullscreen' | 'inline'

/**
 * The display mode the user has persisted in config, independent of whether
 * the current terminal can actually honor it. `undefined` means the user has
 * never made a choice, in which case the effective mode falls back to inline.
 */
export function getConfiguredDisplayMode(): DisplayMode | undefined {
  const value = getGlobalConfig().flickerFreeMode
  if (value === undefined) return undefined
  return value ? 'fullscreen' : 'inline'
}

/**
 * The display mode actually in effect right now. Env vars and the tmux -CC
 * guard can veto the persisted preference, so this is the source of truth for
 * anything the user sees. Mirrors `isFullscreenEnvEnabled()`.
 */
export function getEffectiveDisplayMode(): DisplayMode {
  return isFullscreenEnvEnabled() ? 'fullscreen' : 'inline'
}

function envNote(): string {
  const raw = process.env.GAKR_CODE_NO_FLICKER
  if (raw === undefined) return ''
  return ` Note: GAKR_CODE_NO_FLICKER=${raw} takes precedence.`
}

/**
 * Why the effective mode differs from what was just requested, or an empty
 * string when they agree. Env vars win over the config, and tmux -CC disables
 * fullscreen regardless of config.
 */
function suppressionReason(requested: DisplayMode): string {
  const raw = process.env.GAKR_CODE_NO_FLICKER
  if (raw !== undefined && isEnvDefinedFalsy(raw) && requested === 'fullscreen') {
    return ' This terminal has fullscreen disabled via GAKR_CODE_NO_FLICKER.'
  }
  if (raw !== undefined && isEnvTruthy(raw) && requested === 'inline') {
    return ' GAKR_CODE_NO_FLICKER is set, so fullscreen stays on.'
  }
  if (requested === 'fullscreen' && isTmuxControlMode()) {
    return ' This terminal does not support fullscreen (tmux -C detected).'
  }
  return ''
}

function setMode(mode: DisplayMode): LocalCommandResult {
  saveGlobalConfig(current => ({
    ...current,
    flickerFreeMode: mode === 'fullscreen',
  }))
  const effective = getEffectiveDisplayMode()
  const note = envNote()
  if (effective === mode) {
    return { type: 'text', value: `Switched to ${effective} display mode.${note}` }
  }
  return {
    type: 'text',
    value: `Saved ${mode} preference; effective display mode is ${effective}.${suppressionReason(mode)}${note}`,
  }
}

function statusResult(): LocalCommandResult {
  const configured = getConfiguredDisplayMode()
  const effective = getEffectiveDisplayMode()
  const envRaw = process.env.GAKR_CODE_NO_FLICKER
  const envLine =
    envRaw === undefined
      ? 'GAKR_CODE_NO_FLICKER not set'
      : `GAKR_CODE_NO_FLICKER=${envRaw}`
  const lines = [
    '## TUI Mode Status',
    '',
    `  Effective mode:  ${effective}`,
    `  Preference:      ${configured ?? 'not set (defaults to inline)'}`,
    `  Env var:         ${envLine}`,
  ]
  if (effective !== (configured ?? 'inline')) {
    const reason = suppressionReason('fullscreen').trim()
    lines.push('', `Note: ${reason || 'the effective mode is overridden.'}`)
  }
  lines.push(
    '',
    'Fullscreen takes effect immediately; the tmux -C and env overrides are',
    're-evaluated on every render.',
  )
  return { type: 'text', value: lines.join('\n') }
}

const USAGE_TEXT = [
  'Usage: /tui [subcommand]',
  '',
  '  (no args)         Toggle the persisted display mode',
  '  on | fullscreen   Switch to fullscreen (flicker-free alt-screen) mode',
  '  off | inline      Switch to inline (normal scrollback) mode',
  '  status            Show the persisted preference and effective mode',
  '',
  'Fullscreen mode uses the ANSI alternate screen buffer so the GakrCLI UI',
  'occupies a clean full-screen area with no scroll-back flicker. The choice',
  'is stored in ~/.gakrcli.json and applies immediately.',
  '',
  'Environment override (takes precedence over the saved preference):',
  '  GAKR_CODE_NO_FLICKER=1   force fullscreen on',
  '  GAKR_CODE_NO_FLICKER=0   force inline off',
  '',
  'tmux -C (iTerm2 integration mode) disables fullscreen automatically.',
].join('\n')

function parseMode(arg: string): DisplayMode | undefined {
  switch (arg) {
    case 'on':
    case 'fullscreen':
    case 'true':
      return 'fullscreen'
    case 'off':
    case 'inline':
    case 'false':
      return 'inline'
    default:
      return undefined
  }
}

export async function callTui(args: string): Promise<LocalCommandResult> {
  const sub = args.trim().toLowerCase()

  if (sub === 'status') {
    return statusResult()
  }

  const requested = parseMode(sub)
  if (requested !== undefined) {
    return setMode(requested)
  }

  if (sub === '' || sub === 'toggle') {
    return setMode(
      getEffectiveDisplayMode() === 'fullscreen' ? 'inline' : 'fullscreen',
    )
  }

  return {
    type: 'text',
    value: [`Unknown subcommand: "${sub}"`, '', USAGE_TEXT].join('\n'),
  }
}

const tuiCommand: Command = {
  type: 'local-jsx',
  name: 'tui',
  description:
    'Switch display mode (fullscreen or inline). Subcommands: status, on/off, fullscreen/inline',
  isHidden: false,
  isEnabled: () => !getIsNonInteractiveSession(),
  argumentHint: '[status|on|off|fullscreen|inline]',
  bridgeSafe: true,
  getBridgeInvocationError: args =>
    args.trim() ? undefined : 'Use /tui status/on/off over Remote Control.',
  load: () => import('./panel.js'),
}

export const tuiNonInteractive: Command = {
  type: 'local',
  name: 'tui',
  description:
    'Switch display mode (fullscreen or inline). Subcommands: status, on, off',
  isHidden: false,
  isEnabled: () => getIsNonInteractiveSession(),
  supportsNonInteractive: true,
  bridgeSafe: true,
  load: async () => ({
    call: callTui,
  }),
}

export default tuiCommand
