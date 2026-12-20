import * as React from 'react'
import { useCallback, useMemo, useState } from 'react'
import { Select } from '../../components/CustomSelect/index.js'
import { Dialog } from '../../components/design-system/Dialog.js'
import { TextEntryDialog } from '../provider/provider.js'
import { useExitOnCtrlCDWithKeybindings } from '../../hooks/useExitOnCtrlCDWithKeybindings.js'
import { Box, Text, useInput } from '../../ink.js'
import {
  loadAccess,
  loadPlatformConfig,
  listConfiguredPlatforms,
} from '../../services/gateway/config.js'
import {
  getPlatformInfo,
  getPlatformTokenValidator,
  isPlatformReady,
  listPlatforms,
} from '../../services/gateway/adapters/index.js'
import {
  normalizeConfigureMode,
  parseOwnerIds,
  saveGatewayPlatformConfig,
  summarizeConfig,
} from '../../services/gateway/configure.js'
import type { LocalJSXCommandOnDone } from '../../types/command.js'
import { statSync } from 'fs'

type ViewState =
  | { kind: 'main' }
  | { kind: 'config'; platform: string }
  | { kind: 'development'; platform: string }

type Draft = Record<string, string>

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

// ── Main View ──────────────────────────────────────────────────────────────

function MainView({
  platforms,
  configured,
  cursor,
  setCursor,
  onConfigure,
  onClose,
  notice,
}: {
  platforms: ReturnType<typeof listPlatforms>
  configured: Set<string>
  cursor: number
  setCursor: (updater: (c: number) => number) => void
  onConfigure: (platform: string) => void
  onClose: () => void
  notice: string | null
}): React.ReactNode {
  const totalItems = platforms.length + 1
  useInput((input, key) => {
    if (key.upArrow) {
      setCursor(c => Math.max(0, c - 1))
    } else if (key.downArrow) {
      setCursor(c => Math.min(c + 1, Math.max(0, totalItems - 1)))
    } else if (key.escape) {
      onClose()
    } else if (key.return) {
      if (cursor === platforms.length) {
        onClose()
        return
      }
      const p = platforms[cursor]
      if (p) onConfigure(p.name)
    }
  })

  return (
    <Box flexDirection="column" padding={1}>
      <Text bold>Configure gateway</Text>
      <Text dimColor>
        After start, message the bot to see your user ID and pairing code.
      </Text>
      {notice ? (
        <Box marginTop={1}>
          <Text color="success">{notice}</Text>
        </Box>
      ) : null}
      <Box flexDirection="column" marginTop={1}>
        {platforms.length === 0 ? (
          <Text dimColor>No messaging platforms are available.</Text>
        ) : (
          <>
            {platforms.map((p, idx) => {
            const isCursor = idx === cursor
            const isConfigured = configured.has(p.name)
            const isDev = p.status === 'development'
            const statusText = isDev
              ? 'Under development'
              : isConfigured
                ? 'Configured'
                : 'Not configured'
            const bullet = isConfigured ? '●' : '○'

            return (
              <Box key={p.name} flexDirection="row">
                <Text>{isCursor ? '›' : ' '} </Text>
                <Text color={isConfigured ? 'success' : undefined}>{bullet}</Text>
                <Text> </Text>
                <Text
                  bold={isCursor}
                  backgroundColor={isCursor ? 'suggestion' : undefined}
                  color={isCursor ? 'inverseText' : undefined}
                >
                  {p.label}
                </Text>
                <Text> </Text>
                <Text
                  color={isConfigured ? 'success' : undefined}
                  dimColor={!isConfigured}
                >
                  {statusText}
                </Text>
                <Text dimColor> — {p.hint}</Text>
              </Box>
            )
          })}
          <Box flexDirection="row">
            <Text>{cursor === platforms.length ? '›' : ' '} </Text>
            <Text
              bold={cursor === platforms.length}
              backgroundColor={cursor === platforms.length ? 'suggestion' : undefined}
              color={cursor === platforms.length ? 'inverseText' : undefined}
            >
              Done
            </Text>
            <Text dimColor> — Close this panel</Text>
          </Box>
          </>
        )}
      </Box>
      <Box marginTop={1} flexDirection="column">
        <Text dimColor>↑↓ navigate · Enter configure · Esc close</Text>
        <Text dimColor>
          Configured platforms: {listConfiguredPlatforms().join(', ') || '(none)'}
        </Text>
      </Box>
    </Box>
  )
}

// ── Config View ────────────────────────────────────────────────────────────

function ConfigView({
  platform,
  onBack,
  onSaved,
}: {
  platform: string
  onBack: () => void
  onSaved: (msg: string) => void
}): React.ReactNode {
  const existing = loadPlatformConfig(platform)
  const existingOwners = loadAccess(platform).owners

  const fields = useMemo(
    () => [
      {
        key: 'token',
        label: `${getPlatformInfo(platform)?.label ?? platform} bot token`,
        title: `${getPlatformInfo(platform)?.label ?? platform} setup`,
        subtitleBase: 'Bot token',
        placeholder: existing?.token
          ? 'leave empty to keep existing token'
          : getPlatformInfo(platform)?.tokenExample ?? '',
        mask: '*',
        allowEmpty: Boolean(existing?.token),
        initialValue: '',
      },
      ...(platform === 'slack'
        ? [
            {
              key: 'appToken',
              label: 'Slack app-level token (xapp-...)',
              title: `${getPlatformInfo(platform)?.label ?? platform} setup`,
              subtitleBase: 'App token',
              placeholder: existing?.appToken
                ? 'leave empty to keep existing token'
                : 'xapp-...',
              mask: '*',
              allowEmpty: Boolean(existing?.appToken),
              initialValue: existing?.appToken ?? '',
            },
          ]
        : []),
      {
        key: 'owners',
        label: 'Owner user IDs, comma-separated (optional)',
        title: `${getPlatformInfo(platform)?.label ?? platform} setup`,
        subtitleBase: 'Owner IDs',
        placeholder: '123456789',
        mask: undefined,
        allowEmpty: true,
        initialValue: existingOwners.join(','),
      },
      {
        key: 'cwd',
        label: 'Working directory for the agent',
        title: `${getPlatformInfo(platform)?.label ?? platform} setup`,
        subtitleBase: 'Working directory',
        placeholder: existing?.cwd ?? process.cwd(),
        mask: undefined,
        allowEmpty: true,
        initialValue: existing?.cwd ?? process.cwd(),
      },
      {
        key: 'mode',
        label: 'Permission mode: interactive, acceptEdits, or plan',
        title: `${getPlatformInfo(platform)?.label ?? platform} setup`,
        subtitleBase: 'Permission mode',
        placeholder: existing?.permissionMode ?? 'interactive',
        mask: undefined,
        allowEmpty: true,
        initialValue: existing?.permissionMode ?? 'interactive',
      },
      {
        key: 'autoApprove',
        label: 'Auto-approve all tool calls? (y/N)',
        title: `${getPlatformInfo(platform)?.label ?? platform} setup`,
        subtitleBase: 'Auto-approve',
        placeholder: existing?.autoApprove ? 'y' : 'n',
        mask: undefined,
        allowEmpty: true,
        initialValue: existing?.autoApprove ? 'y' : 'n',
      },
    ],
    [platform, existing, existingOwners],
  )

  const total = fields.length
  const [step, setStep] = useState(0)
  const [draft, setDraft] = useState<Draft>(() => ({
    token: existing?.token ?? '',
    appToken: existing?.appToken ?? '',
    owners: existingOwners.join(','),
    cwd: existing?.cwd ?? process.cwd(),
    mode: existing?.permissionMode ?? 'interactive',
    autoApprove: existing?.autoApprove ? 'y' : 'n',
  }))

  const advance = (next: number) => setStep(next)

  if (step < total) {
    const field = fields[step]!
    const initialValue = draft[field.key] ?? field.initialValue

    const validate = (value: string): string | null => {
      if (field.key === 'mode') {
        const normalized = normalizeConfigureMode(value.trim() || (draft.mode || 'interactive'))
        if (!normalized) return 'Use interactive, acceptEdits, or plan.'
        return null
      }
      if (field.key === 'cwd') {
        const candidate = value.trim() || draft.cwd || process.cwd()
        if (!isDirectory(candidate)) return `Working directory does not exist: ${candidate}`
        return null
      }
      if (field.key === 'token' && !field.allowEmpty) {
        const v = value.trim()
        if (!v && !draft.token) return 'Bot token is required.'
        return null
      }
      return null
    }

    return (
      <TextEntryDialog
        resetStateKey={`${platform}:${field.key}:${step}`}
        title={field.title}
        subtitle={`Step ${step + 1} of ${total}`}
        description={
          field.key === 'token' && existing?.token
            ? `Platform "${platform}" is already configured; leave token blank to keep the existing one. Enter the ${field.label.toLowerCase()} for ${getPlatformInfo(platform)?.label ?? platform}.`
            : `Enter the ${field.label} for ${getPlatformInfo(platform)?.label ?? platform}. Leave blank to clear it.`
        }
        initialValue={initialValue}
        placeholder={field.placeholder}
        mask={field.mask}
        allowEmpty={field.allowEmpty}
        validate={validate}
        onSubmit={value => {
          setDraft(current => ({ ...current, [field.key]: value }))
          advance(step + 1)
        }}
        onCancel={() => {
          if (step === 0) {
            onBack()
          } else {
            setStep(s => s - 1)
          }
        }}
      />
    )
  }

  // Save step
  return (
    <SaveConfigStep
      platform={platform}
      draft={draft}
      onBack={() => setStep(total - 1)}
      onCancel={onBack}
      onSave={async () => {
        try {
          const tokenValue =
            draft.token.trim() || existing?.token || ''
          const modeValue = normalizeConfigureMode(draft.mode) ?? 'interactive'
          const cwdValue = draft.cwd.trim() || existing?.cwd || process.cwd()
          const config = saveGatewayPlatformConfig({
            platform,
            token: tokenValue,
            appToken: draft.appToken.trim() || existing?.appToken,
            ownerIds: parseOwnerIds(draft.owners),
            cwd: cwdValue,
            permissionMode: modeValue,
            autoApprove: ['y', 'yes', 'true', '1'].includes(
              (draft.autoApprove || '').trim().toLowerCase() ||
                (existing?.autoApprove ? 'y' : 'n'),
            ),
          })
          let extra = ''
          const validator = getPlatformTokenValidator(config.platform)
          if (validator) {
            const label = getPlatformInfo(config.platform)?.label ?? config.platform
            const check = await validator(config.token)
            extra = check.ok
              ? `\n${label} token OK${check.username ? ` (@${check.username})` : ''}.`
              : `\nWarning: ${label} rejected the token: ${check.error ?? 'unknown error'}`
          }
          onSaved(`${summarizeConfig(config)}${extra}`)
        } catch (err) {
          // Surface error by staying; rethrow not possible; show via onBack? 
          // Instead, store error in a simple alert by calling onSaved with error text.
          onSaved(
            `Failed to save: ${err instanceof Error ? err.message : String(err)}`,
          )
        }
      }}
    />
  )
}

function SaveConfigStep({
  platform,
  draft,
  onBack,
  onCancel,
  onSave,
}: {
  platform: string
  draft: Draft
  onBack: () => void
  onCancel: () => void
  onSave: () => void | Promise<void>
}): React.ReactNode {
  const label = getPlatformInfo(platform)?.label ?? platform
  const existing = loadPlatformConfig(platform)
  const displayToken = draft.token.trim() || existing?.token || ''
  const maskedToken =
    displayToken.indexOf(':') > 0
      ? `${displayToken.slice(0, displayToken.indexOf(':'))}:***`
      : displayToken
        ? '***'
        : '(empty)'

  return (
    <Dialog title={`${label} setup`} subtitle="Save configuration" onCancel={onCancel}>
      <Box flexDirection="column" gap={1}>
        <Text>Review the values below, then save or go back to edit.</Text>
        <Box flexDirection="column">
          <Text dimColor>Bot token: {maskedToken}</Text>
          <Text dimColor>
            Owners: {draft.owners.trim() || '(none)'}
          </Text>
          <Text dimColor>
            Working directory: {draft.cwd.trim() || existing?.cwd || process.cwd()}
          </Text>
          <Text dimColor>
            Permission mode:{' '}
            {normalizeConfigureMode(draft.mode) ?? 'interactive'}
          </Text>
          <Text dimColor>
            Auto-approve:{' '}
            {['y', 'yes', 'true', '1'].includes(
              (draft.autoApprove || '').trim().toLowerCase(),
            )
              ? 'on'
              : 'off'}
          </Text>
        </Box>
        <Select
          options={[
            { label: 'Save configuration', value: 'save' },
            { label: 'Back', value: 'back' },
            { label: 'Cancel', value: 'cancel' },
          ]}
          defaultValue="save"
          defaultFocusValue="save"
          visibleOptionCount={3}
          onChange={(value: string) => {
            if (value === 'save') {
              void onSave()
            } else if (value === 'back') {
              onBack()
            } else {
              onCancel()
            }
          }}
          onCancel={onCancel}
        />
      </Box>
    </Dialog>
  )
}

// ── Development View ───────────────────────────────────────────────────────

function DevelopmentView({
  platform,
  onBack,
}: {
  platform: string
  onBack: () => void
}): React.ReactNode {
  const label = getPlatformInfo(platform)?.label ?? platform
  return (
    <Dialog title={`${label} setup`} onCancel={onBack}>
      <Box flexDirection="column" gap={1}>
        <Text>
          Platform "{label}" is under development and cannot be configured yet.
        </Text>
        <Select
          options={[{ label: 'Back', value: 'back' }]}
          defaultValue="back"
          defaultFocusValue="back"
          visibleOptionCount={1}
          onChange={() => onBack()}
          onCancel={onBack}
        />
      </Box>
    </Dialog>
  )
}

// ── Top-level panel ────────────────────────────────────────────────────────

export function ConfigureGateway({
  onDone,
}: {
  onDone: LocalJSXCommandOnDone
}): React.ReactNode {
  useExitOnCtrlCDWithKeybindings()

  const platforms = listPlatforms()
  const [cursor, setCursor] = useState(0)
  const [view, setView] = useState<ViewState>({ kind: 'main' })
  const [notice, setNotice] = useState<string | null>(null)
  const [lastSummary, setLastSummary] = useState<string | null>(null)

  const configured = useMemo(() => new Set(listConfiguredPlatforms()), [view])

  const handleConfigure = useCallback((name: string) => {
    const info = getPlatformInfo(name)
    if (!info || !isPlatformReady(name)) {
      setView({ kind: 'development', platform: name })
      return
    }
    setNotice(null)
    setView({ kind: 'config', platform: name })
  }, [])

  const handleBack = useCallback(() => {
    setView({ kind: 'main' })
  }, [])

  const handleSaved = useCallback((msg: string) => {
    setNotice(msg)
    setLastSummary(msg)
    setView({ kind: 'main' })
  }, [])

  const handleClose = useCallback(() => {
    onDone(lastSummary ?? 'Gateway configuration cancelled.', { display: 'system' })
  }, [lastSummary, onDone])

  if (view.kind === 'config') {
    return (
      <ConfigView
        platform={view.platform}
        onBack={handleBack}
        onSaved={handleSaved}
      />
    )
  }

  if (view.kind === 'development') {
    return <DevelopmentView platform={view.platform} onBack={handleBack} />
  }

  return (
    <MainView
      platforms={platforms}
      configured={configured}
      cursor={cursor}
      setCursor={setCursor}
      onConfigure={handleConfigure}
      onClose={handleClose}
      notice={notice}
    />
  )
}
