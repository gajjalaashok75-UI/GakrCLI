import * as React from 'react'
import TextInput from '../../components/TextInput.js'
import { useTerminalSize } from '../../hooks/useTerminalSize.js'
import { Box, Text } from '../../ink.js'
import {
  loadAccess,
  loadPlatformConfig,
} from '../../services/gateway/config.js'
import {
  isSupportedPlatform,
  listSupportedPlatforms,
} from '../../services/gateway/adapters/index.js'
import { validateTelegramToken } from '../../services/gateway/adapters/telegram.js'
import {
  normalizeConfigureMode,
  parseOwnerIds,
  saveGatewayPlatformConfig,
  summarizeConfig,
} from '../../services/gateway/configure.js'
import type { LocalJSXCommandOnDone } from '../../types/command.js'

type Step =
  | 'platform'
  | 'token'
  | 'owners'
  | 'cwd'
  | 'mode'
  | 'autoApprove'

const NEXT_STEP: Record<Step, Step | null> = {
  platform: 'token',
  token: 'owners',
  owners: 'cwd',
  cwd: 'mode',
  mode: 'autoApprove',
  autoApprove: null,
}

export function ConfigureGateway({
  onDone,
}: {
  onDone: LocalJSXCommandOnDone
}): React.ReactNode {
  const { columns } = useTerminalSize()
  const [step, setStep] = React.useState<Step>('platform')
  const [platform, setPlatform] = React.useState('telegram')
  const [token, setToken] = React.useState('')
  const [owners, setOwners] = React.useState('')
  const [cwd, setCwd] = React.useState(process.cwd())
  const [mode, setMode] = React.useState('interactive')
  const [autoApprove, setAutoApprove] = React.useState(false)
  const [input, setInput] = React.useState('')
  const [cursorOffset, setCursorOffset] = React.useState(0)
  const [error, setError] = React.useState<string | null>(null)
  const [saving, setSaving] = React.useState(false)

  const prompts: Record<Step, { label: string; placeholder: string }> = {
    platform: {
      label: `Platform (${listSupportedPlatforms().join(', ')})`,
      placeholder: 'telegram',
    },
    token: {
      label: 'Bot token from @BotFather',
      placeholder: token
        ? 'leave empty to keep existing token'
        : '123456:ABC...',
    },
    owners: {
      label: 'Owner user IDs, comma-separated (optional)',
      placeholder: '123456789',
    },
    cwd: {
      label: 'Working directory for the agent',
      placeholder: cwd,
    },
    mode: {
      label: 'Permission mode: interactive, acceptEdits, or plan',
      placeholder: mode,
    },
    autoApprove: {
      label: 'Auto-approve all tool calls? (y/N)',
      placeholder: autoApprove ? 'y' : 'n',
    },
  }

  const advance = (next: Step) => {
    setStep(next)
    setInput('')
    setCursorOffset(0)
    setError(null)
  }

  const finish = async (auto: boolean) => {
    setSaving(true)
    try {
      const config = saveGatewayPlatformConfig({
        platform,
        token,
        ownerIds: parseOwnerIds(owners),
        cwd,
        permissionMode: normalizeConfigureMode(mode) ?? 'interactive',
        autoApprove: auto,
      })
      let extra = ''
      if (config.platform === 'telegram') {
        const check = await validateTelegramToken(config.token)
        extra = check.ok
          ? `\nTelegram token OK${check.username ? ` (@${check.username})` : ''}.`
          : `\nWarning: Telegram rejected the token: ${check.error ?? 'unknown error'}`
      }
      onDone(`${summarizeConfig(config)}${extra}`, { display: 'system' })
    } catch (err) {
      setSaving(false)
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const submit = (raw: string) => {
    const value = raw.trim()
    setError(null)
    switch (step) {
      case 'platform': {
        const next = (value || 'telegram').toLowerCase()
        if (!isSupportedPlatform(next)) {
          setError(
            `Unsupported platform. Supported: ${listSupportedPlatforms().join(', ')}`,
          )
          return
        }
        setPlatform(next)
        const existing = loadPlatformConfig(next)
        if (existing) {
          setToken(existing.token)
          setOwners(loadAccess(next).owners.join(','))
          setCwd(existing.cwd)
          setMode(existing.permissionMode)
          setAutoApprove(existing.autoApprove)
        }
        advance(NEXT_STEP.platform!)
        break
      }
      case 'token': {
        if (value) {
          setToken(value)
          advance(NEXT_STEP.token!)
          return
        }
        if (token) {
          advance(NEXT_STEP.token!)
          return
        }
        setError('Bot token is required.')
        break
      }
      case 'owners': {
        setOwners(parseOwnerIds(value).join(','))
        advance(NEXT_STEP.owners!)
        break
      }
      case 'cwd': {
        setCwd(value || cwd)
        advance(NEXT_STEP.cwd!)
        break
      }
      case 'mode': {
        const normalized = normalizeConfigureMode(value || mode)
        if (!normalized) {
          setError('Use interactive, acceptEdits, or plan.')
          return
        }
        setMode(normalized)
        advance(NEXT_STEP.mode!)
        break
      }
      case 'autoApprove': {
        const answer = (
          value || (autoApprove ? 'y' : 'n')
        ).toLowerCase()
        const yes = ['y', 'yes', 'true', '1'].includes(answer)
        setAutoApprove(yes)
        void finish(yes)
        break
      }
    }
  }

  return (
    <Box flexDirection="column" paddingX={1}>
      <Text bold>Configure gateway</Text>
      <Text dimColor>
        After start, message the bot to see your user ID and pairing code.
      </Text>
      <Box marginTop={1}>
        <Text>{prompts[step].label}: </Text>
        <TextInput
          value={input}
          onChange={setInput}
          onSubmit={submit}
          placeholder={prompts[step].placeholder}
          mask={step === 'token' ? '*' : undefined}
          columns={Math.max(20, columns - 6)}
          cursorOffset={cursorOffset}
          onChangeCursorOffset={setCursorOffset}
          focus={!saving}
          showCursor={!saving}
          multiline={false}
        />
      </Box>
      {error && <Text color="error">{error}</Text>}
      {saving && <Text dimColor>Saving and checking token...</Text>}
    </Box>
  )
}
