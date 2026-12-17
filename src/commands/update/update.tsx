import React, { useEffect, useRef, useState } from 'react'
import { StatusIcon } from '../../components/design-system/StatusIcon.js'
import type { Notification } from '../../context/notifications.js'
import { Box, Text, useInput } from '../../ink.js'
import type {
  LocalJSXCommandContext,
  LocalJSXCommandOnDone,
} from '../../types/command.js'
import { logForDebugging } from '../../utils/debug.js'
import { errorMessage } from '../../utils/errors.js'
import type { PackageManager } from '../../utils/nativeInstaller/packageManagers.js'
import { getPackageManagerUpdateGuidance } from '../../utils/packageManagerUpdateGuidance.js'
import {
  type AvailableUpdate,
  checkForUpdate,
  createUpdateFlowDeps,
  installAvailableUpdate,
  parseUpdateArgs,
  startBackgroundUpdate,
  type UpdateCheckResult,
  type UpdateFlowDeps,
  UPDATE_LATER_MESSAGE,
} from '../../utils/updateFlow.js'

export { removeStaleNativeLauncherForNpmUpdate } from '../../utils/updateFlow.js'

const PACKAGE_URL = MACRO.PACKAGE_URL

export function PackageManagerUpdateGuidance({
  manager,
}: {
  manager: PackageManager
}): React.ReactNode {
  const guidance = getPackageManagerUpdateGuidance(manager)
  return (
    <Box flexDirection="column" gap={1}>
      <Box>
        <StatusIcon status="warning" withSpace />
        <Text color="warning">{guidance.message}</Text>
      </Box>
      {guidance.command && (
        <Box marginLeft={2}>
          <Text dimColor>To update, run: {guidance.command}</Text>
        </Box>
      )}
    </Box>
  )
}

export const UPDATE_MENU_OPTIONS = [
  { value: 'now', label: 'Update now' },
  { value: 'background', label: 'Update in background' },
  { value: 'later', label: 'Update later' },
] as const

export type UpdateMenuAction = (typeof UPDATE_MENU_OPTIONS)[number]['value']

export type UpdateState =
  | { type: 'checking'; currentVersion: string }
  | UpdateCheckResult
  | {
      type: 'installing'
      currentVersion: string
      latestVersion: string
      via: string
      update: AvailableUpdate
    }
  | {
      type: 'success'
      currentVersion: string
      latestVersion: string
      via: string
    }

export type UpdateInputAction =
  | { type: 'none' }
  | { type: 'move'; selected: number }
  | { type: 'choose'; option: UpdateMenuAction }
  | { type: 'later' }
  | { type: 'close' }

export type UpdateInputKey = {
  upArrow?: boolean
  downArrow?: boolean
  return?: boolean
  escape?: boolean
}

export function resolveUpdateInput(
  stateType: UpdateState['type'],
  selected: number,
  input: string,
  key: UpdateInputKey,
): UpdateInputAction {
  if (stateType === 'checking' || stateType === 'installing') {
    return { type: 'none' }
  }

  if (stateType === 'update-available') {
    if (key.escape) {
      return { type: 'later' }
    }
    if (key.upArrow) {
      return { type: 'move', selected: Math.max(0, selected - 1) }
    }
    if (key.downArrow) {
      return {
        type: 'move',
        selected: Math.min(UPDATE_MENU_OPTIONS.length - 1, selected + 1),
      }
    }
    if (key.return) {
      return {
        type: 'choose',
        option: UPDATE_MENU_OPTIONS[selected]?.value ?? 'later',
      }
    }
    return { type: 'none' }
  }

  if (key.escape || key.return || input === 'q') {
    return { type: 'close' }
  }
  return { type: 'none' }
}

function terminalCloseMessage(state: UpdateState): string {
  switch (state.type) {
    case 'success':
      return `GakrCLI updated to ${state.latestVersion}`
    case 'up-to-date':
      return 'GakrCLI is already up to date'
    case 'blocked':
      return state.reason === 'development'
        ? 'Development build: update from source'
        : 'GakrCLI update is unavailable for this build'
    case 'package-manager':
      return 'GakrCLI is managed by a package manager'
    case 'no-package-manager':
      return 'No supported package manager found'
    case 'error':
      return state.message
    default:
      return 'Update closed'
  }
}

export function UpdateView({
  state,
  selected,
}: {
  state: UpdateState
  selected: number
}): React.ReactNode {
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold>Update GakrCLI</Text>
      <Text dimColor>Current version: {state.currentVersion}</Text>
      <Text dimColor>
        Latest published version:{' '}
        {state.type === 'checking'
          ? 'checking...'
          : (state.latestVersion ?? 'unavailable')}
      </Text>

      {state.type === 'checking' && (
        <Box marginTop={1}>
          <Text color="claude">
            Detecting installation type and checking for updates...
          </Text>
        </Box>
      )}

      {state.type === 'blocked' && (
        <Box flexDirection="column" gap={1} marginTop={1}>
          <Box>
            <StatusIcon status="warning" withSpace />
            <Text color="warning">
              {state.reason === 'development'
                ? 'This is a development build. /update does not replace source checkouts.'
                : 'Update is unavailable for third-party provider builds.'}
            </Text>
          </Box>
          {state.reason === 'development' ? (
            <Box marginLeft={2} flexDirection="column">
              <Text dimColor>Update from source:</Text>
              <Text dimColor>
                {'  '}git pull && bun install && bun run build
              </Text>
            </Box>
          ) : (
            <Box marginLeft={2}>
              <Text dimColor>
                Reinstall with: npm install -g {PACKAGE_URL}@latest
              </Text>
            </Box>
          )}
          <Text dimColor>Press Enter or Esc to close.</Text>
        </Box>
      )}

      {state.type === 'package-manager' && (
        <Box flexDirection="column" gap={1} marginTop={1}>
          <PackageManagerUpdateGuidance manager={state.manager} />
          <Text dimColor>Press Enter or Esc to close.</Text>
        </Box>
      )}

      {state.type === 'no-package-manager' && (
        <Box flexDirection="column" gap={1} marginTop={1}>
          <Box>
            <StatusIcon status="error" withSpace />
            <Text color="error">No supported package manager found</Text>
          </Box>
          <Text dimColor>
            Install npm, pnpm, yarn, or bun, then run /update again.
          </Text>
          <Text dimColor>Press Enter or Esc to close.</Text>
        </Box>
      )}

      {state.type === 'up-to-date' && (
        <Box flexDirection="column" gap={1} marginTop={1}>
          <Box>
            <StatusIcon status="success" withSpace />
            <Text color="success">
              Already on the latest version ({state.latestVersion}).
            </Text>
          </Box>
          <Text dimColor>Press Enter or Esc to close.</Text>
        </Box>
      )}

      {state.type === 'update-available' && (
        <Box flexDirection="column" gap={1} marginTop={1}>
          <Box>
            <StatusIcon status="success" withSpace />
            <Text color="success">
              Update available: {state.currentVersion} → {state.latestVersion}
            </Text>
          </Box>
          <Box flexDirection="column">
            {UPDATE_MENU_OPTIONS.map((option, index) => {
              const isSelected = index === selected
              return (
                <Text
                  key={option.value}
                  color={isSelected ? 'suggestion' : undefined}
                  bold={isSelected}
                >
                  {isSelected ? '›' : ' '} {index + 1}. {option.label}
                </Text>
              )
            })}
          </Box>
          <Text dimColor>
            ↑/↓ select · Enter confirm · Esc update later
          </Text>
        </Box>
      )}

      {state.type === 'installing' && (
        <Box marginTop={1}>
          <Text color="claude">
            Installing GakrCLI {state.latestVersion} via {state.via} (this may
            take a moment)...
          </Text>
        </Box>
      )}

      {state.type === 'success' && (
        <Box flexDirection="column" gap={1} marginTop={1}>
          <Box>
            <StatusIcon status="success" withSpace />
            <Text color="success" bold>
              GakrCLI updated to {state.latestVersion} via {state.via}!
            </Text>
          </Box>
          <Box marginLeft={2}>
            <Text dimColor>
              Restart GakrCLI to use the new version.
            </Text>
          </Box>
          <Text dimColor>Press Enter or Esc to close.</Text>
        </Box>
      )}

      {state.type === 'error' && (
        <Box flexDirection="column" gap={1} marginTop={1}>
          <Box>
            <StatusIcon status="error" withSpace />
            <Text color="error">Update failed</Text>
          </Box>
          <Text color="error">{state.message}</Text>
          {!state.requiresLockRecovery && (
            <Box marginTop={1}>
              <Text dimColor>
                You can update manually, e.g. npm install -g {PACKAGE_URL}@latest
              </Text>
            </Box>
          )}
          <Text dimColor>Press Enter or Esc to close.</Text>
        </Box>
      )}
    </Box>
  )
}

export interface UpdateProps {
  onDone: LocalJSXCommandOnDone
  force: boolean
  target?: string
  deps?: Partial<UpdateFlowDeps>
  addNotification?: (notification: Notification) => void
}

export function Update({
  onDone,
  force,
  target,
  deps,
  addNotification,
}: UpdateProps): React.ReactNode {
  const [flowDeps] = useState(() => createUpdateFlowDeps(deps))
  const [state, setState] = useState<UpdateState>(() => ({
    type: 'checking',
    currentVersion: flowDeps.getCurrentVersion(),
  }))
  const [selected, setSelected] = useState(0)
  const closingRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void checkForUpdate({ force, target }, flowDeps)
      .then(result => {
        if (!cancelled) {
          setState(result)
        }
      })
      .catch(error => {
        if (cancelled) return
        logForDebugging(`Update command failed: ${errorMessage(error)}`, {
          level: 'error',
        })
        setState({
          type: 'error',
          currentVersion: flowDeps.getCurrentVersion(),
          latestVersion: null,
          message: errorMessage(error),
        })
      })
    return () => {
      cancelled = true
    }
  }, [force, target, flowDeps])

  function close(message: string): void {
    if (closingRef.current) return
    closingRef.current = true
    onDone(message, { display: 'system' })
  }

  function runUpdateNow(update: AvailableUpdate): void {
    setState({
      type: 'installing',
      currentVersion: update.currentVersion,
      latestVersion: update.latestVersion,
      via: update.via,
      update,
    })
    void installAvailableUpdate(update, flowDeps, { force })
      .then(result => {
        if (!mountedRef.current) return
        if (result.type === 'success') {
          setState({
            type: 'success',
            currentVersion: update.currentVersion,
            latestVersion: result.version,
            via: result.via,
          })
        } else if (result.type === 'up-to-date') {
          setState({
            type: 'up-to-date',
            currentVersion: update.currentVersion,
            latestVersion: result.version,
          })
        } else {
          setState({
            type: 'error',
            currentVersion: update.currentVersion,
            latestVersion: update.latestVersion,
            message: result.message,
            requiresLockRecovery: result.requiresLockRecovery,
          })
        }
      })
      .catch(error => {
        if (!mountedRef.current) return
        logForDebugging(`Update command failed: ${errorMessage(error)}`, {
          level: 'error',
        })
        setState({
          type: 'error',
          currentVersion: update.currentVersion,
          latestVersion: update.latestVersion,
          message: errorMessage(error),
        })
      })
  }

  function runUpdateInBackground(update: AvailableUpdate): void {
    const notify =
      addNotification ??
      ((notification: Notification) => {
        logForDebugging(
          `Update: background notification unavailable: ${notification.key}`,
          { level: 'error' },
        )
      })
    void startBackgroundUpdate(update, flowDeps, notify)
    close(
      `Updating GakrCLI to ${update.latestVersion} in the background. You can keep using GakrCLI.`,
    )
  }

  function chooseOption(option: UpdateMenuAction): void {
    if (state.type !== 'update-available') return
    if (option === 'later') {
      close(UPDATE_LATER_MESSAGE)
      return
    }
    if (option === 'background') {
      runUpdateInBackground(state)
      return
    }
    runUpdateNow(state)
  }

  useInput((input, key) => {
    const action = resolveUpdateInput(state.type, selected, input, key)
    if (action.type === 'move') {
      setSelected(action.selected)
    } else if (action.type === 'choose') {
      chooseOption(action.option)
    } else if (action.type === 'later') {
      close(UPDATE_LATER_MESSAGE)
    } else if (action.type === 'close') {
      close(terminalCloseMessage(state))
    }
  })

  return <UpdateView state={state} selected={selected} />
}

export async function call(
  onDone: LocalJSXCommandOnDone,
  context: LocalJSXCommandContext | undefined,
  args: string,
): Promise<React.ReactNode> {
  const { force, target } = parseUpdateArgs(args)
  return (
    <Update
      onDone={onDone}
      force={force}
      target={target}
      addNotification={context?.addNotification}
    />
  )
}
