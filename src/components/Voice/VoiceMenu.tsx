import * as React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Box, Dialog, Text, useInput } from '../../ink.js'
import { Byline } from '../design-system/Byline.js'
import { KeyboardShortcutHint } from '../design-system/KeyboardShortcutHint.js'
import { ListItem } from '../design-system/ListItem.js'
import { useRegisterOverlay } from '../../context/overlayContext.js'
import { settingsChangeDetector } from '../../utils/settings/changeDetector.js'
import { logForDebugging } from '../../utils/debug.js'
import {
  getInitialSettings,
  updateSettingsForSource,
} from '../../utils/settings/settings.js'
import { STT_MODELS, installBlockReason } from '../../voice/stt/catalog.js'
import { deleteModel, installModel, isInstalled } from '../../voice/stt/install.js'
import {
  getActiveModelIdFromSettings,
  getVoiceSettings,
} from '../../voice/stt/settings.js'
import { isVoiceRuntimeInstalled } from '../../voice/stt/runtime.js'
import type { SttModelDescriptor } from '../../voice/stt/types.js'
import {
  canEnable,
  clampIndex,
  modelActions,
  modelStatus,
  runtimeHint,
  statusLabel,
  type ModelAction,
} from './menuModel.js'

type Screen = 'root' | 'catalog' | 'model'

type Props = {
  onDone: (message: string) => void
}

const NO_MODEL_WARNING =
  'No STT model is enabled. Open /voice → STT and enable a model to use voice input.'

/** Returns a user-facing reason when the active STT model is not usable. */
async function activeModelProblem(
  activeModelId: string | null,
): Promise<string | null> {
  if (!activeModelId) {
    logForDebugging('[voice] enable blocked: no active STT model')
    return NO_MODEL_WARNING
  }
  const model = STT_MODELS.find(m => m.id === activeModelId)
  if (!model) {
    logForDebugging(`[voice] enable blocked: unknown active model ${activeModelId}`)
    return `The active STT model "${activeModelId}" is no longer available. Open STT and choose a model.`
  }
  const blocked = installBlockReason(model)
  if (blocked) {
    logForDebugging(`[voice] enable blocked: ${blocked}`)
    return `${model.displayName} cannot be used: ${blocked}`
  }
  if (!(await isInstalled(model))) {
    logForDebugging(`[voice] enable blocked: ${model.id} not installed`)
    return `${model.displayName} is not downloaded. Open /voice → STT and download it first.`
  }
  return null
}

function Hints({
  items,
}: {
  items: { shortcut: string; action: string }[]
}): React.ReactNode {
  return (
    <Box marginTop={1}>
      <Text dimColor>
        <Byline>
          {items.map(item => (
            <KeyboardShortcutHint
              key={item.shortcut}
              shortcut={item.shortcut}
              action={item.action}
            />
          ))}
        </Byline>
      </Text>
    </Box>
  )
}

export function VoiceMenu({ onDone }: Props): React.ReactNode {
  useRegisterOverlay('voice-menu')
  const [screen, setScreen] = useState<Screen>('root')
  const [index, setIndex] = useState(0)
  const [selected, setSelected] = useState<SttModelDescriptor | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [installedIds, setInstalledIds] = useState<string[]>([])
  const [activeModelId, setActiveModelId] = useState<string | null>(() =>
    getActiveModelIdFromSettings(),
  )
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(
    () => getInitialSettings().voiceEnabled === true,
  )
  const toggleInFlightRef = useRef(false)

  const refreshInstalled = useCallback(async () => {
    const found: string[] = []
    for (const model of STT_MODELS) {
      if (await isInstalled(model)) found.push(model.id)
    }
    setInstalledIds(found)
  }, [])

  useEffect(() => {
    void refreshInstalled()
  }, [refreshInstalled])

  const persist = useCallback(
    (patch: Record<string, unknown>): boolean => {
      const result = updateSettingsForSource('userSettings', patch)
      if (result.error) {
        logForDebugging(
          `[voice] settings update failed: ${String(result.error)}`,
        )
        setMessage('Failed to update settings. Check your settings file.')
        return false
      }
      settingsChangeDetector.notifyChange('userSettings')
      return true
    },
    [],
  )

  const setActiveModel = useCallback(
    (id: string | null): boolean => {
      const installed = { ...(getVoiceSettings().stt?.installed ?? {}) }
      if (id) {
        const model = STT_MODELS.find(m => m.id === id)
        if (model) {
          installed[id] = {
            revision: model.revision,
            installedAt: new Date().toISOString(),
          }
        }
      }
      const ok = persist({
        voice: {
          stt: { ...(getVoiceSettings().stt ?? {}), activeModelId: id, installed },
        },
      })
      if (ok) setActiveModelId(id)
      return ok
    },
    [persist],
  )

  const rootOptions = useMemo(
    () => [
      {
        key: 'stt',
        label: 'STT',
        detail: activeModelId
          ? STT_MODELS.find(m => m.id === activeModelId)?.displayName ??
            activeModelId
          : 'no model enabled',
      },
      {
        key: 'voice',
        label: 'Voice',
        detail: voiceEnabled ? 'On' : 'Off',
      },
      {
        key: 'done',
        label: 'Done',
        detail: 'close',
      },
    ],
    [activeModelId, voiceEnabled],
  )

  const runInstall = useCallback(
    async (model: SttModelDescriptor) => {
      setBusy(`Downloading ${model.displayName}…`)
      try {
        const result = await installModel(model.id, progress => {
          setBusy(progress.message)
        })
        if (result.ok) {
          await refreshInstalled()
          logForDebugging(`[voice] menu install ok: ${model.id}`)
          setMessage(
            `Installed ${model.displayName} (${(result.sizeBytes / 1e6).toFixed(1)} MB).`,
          )
        } else {
          logForDebugging(`[voice] menu install failed: ${result.error}`)
          setMessage(`Install failed: ${result.error}`)
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        logForDebugging(`[voice] menu install threw: ${detail}`)
        setMessage(`Install failed: ${detail}`)
      } finally {
        setBusy(null)
      }
    },
    [refreshInstalled],
  )

  const toggleVoice = useCallback(async () => {
    if (toggleInFlightRef.current) {
      logForDebugging('[voice] toggle ignored: already in flight')
      return
    }
    toggleInFlightRef.current = true
    try {
      const next = !voiceEnabled
      if (!next) {
        if (persist({ voiceEnabled: false })) {
          setVoiceEnabled(false)
          setMessage('Voice disabled.')
        }
        return
      }
      const problem = await activeModelProblem(activeModelId)
      if (problem) {
        setMessage(problem)
        return
      }
      if (persist({ voiceEnabled: true })) {
        setVoiceEnabled(true)
        const model = STT_MODELS.find(m => m.id === activeModelId)
        setMessage(
          model
            ? `Voice enabled with ${model.displayName}. Hold Space to dictate.`
            : 'Voice enabled. Hold Space to dictate.',
        )
      }
    } finally {
      toggleInFlightRef.current = false
    }
  }, [activeModelId, persist, voiceEnabled])

  const onDownload = useCallback(
    async (model: SttModelDescriptor) => {
      const blocked = installBlockReason(model)
      if (blocked) {
        setMessage(blocked)
        return
      }
      await runInstall(model)
    },
    [runInstall],
  )

  const onModelAction = useCallback(
    async (model: SttModelDescriptor) => {
      // Clear the active selection first even if the install manifest is gone.
      if (activeModelId === model.id) {
        if (setActiveModel(null)) {
          logForDebugging(`[voice] active model cleared: ${model.id}`)
          setMessage(`${model.displayName} disabled.`)
        }
        return
      }
      const blocked = installBlockReason(model)
      if (blocked) {
        logForDebugging(`[voice] enable blocked for ${model.id}: ${blocked}`)
        setMessage(`${model.displayName} cannot be enabled: ${blocked}`)
        return
      }
      const installed =
        installedIds.includes(model.id) || (await isInstalled(model))
      const status = modelStatus(model, installed, false)
      if (!canEnable(status)) {
        logForDebugging(`[voice] enable blocked for ${model.id}: not installed`)
        setMessage(
          `${model.displayName} is not downloaded. Download it before enabling.`,
        )
        return
      }
      if (setActiveModel(model.id)) {
        logForDebugging(`[voice] active model set: ${model.id}`)
        setMessage(`${model.displayName} is now the active STT model.`)
      }
    },
    [activeModelId, installedIds, setActiveModel],
  )

  const onDelete = useCallback(
    async (model: SttModelDescriptor) => {
      if (activeModelId === model.id) {
        logForDebugging(`[voice] delete blocked for ${model.id}: model is active`)
        setMessage(
          `${model.displayName} is enabled. Disable it before deleting.`,
        )
        return
      }
      setBusy(`Deleting ${model.displayName}…`)
      try {
        const result = await deleteModel(model)
        if (result.ok) {
          await refreshInstalled()
          logForDebugging(`[voice] menu delete ok: ${model.id}`)
          setMessage(`${model.displayName} deleted.`)
        } else {
          logForDebugging(`[voice] menu delete failed: ${result.error}`)
          setMessage(`Delete failed: ${result.error}`)
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        logForDebugging(`[voice] menu delete threw: ${detail}`)
        setMessage(`Delete failed: ${detail}`)
      } finally {
        setBusy(null)
      }
    },
    [activeModelId, refreshInstalled],
  )

  const handleCancel = useCallback(() => {
    if (screen === 'root') {
      onDone(message ?? 'Voice settings closed.')
      return
    }
    setScreen(screen === 'model' ? 'catalog' : 'root')
    setIndex(0)
    setMessage(null)
  }, [message, onDone, screen])

  const selectedStatus = selected
    ? modelStatus(
        selected,
        installedIds.includes(selected.id),
        activeModelId === selected.id,
      )
    : null
  const selectedActions: ModelAction[] = selectedStatus
    ? modelActions(selectedStatus)
    : []

  useInput((_input, key) => {
    if (busy) return
    if (key.escape) {
      handleCancel()
      return
    }

    if (screen === 'root') {
      if (key.upArrow) setIndex(i => clampIndex(i - 1, rootOptions.length))
      if (key.downArrow) setIndex(i => clampIndex(i + 1, rootOptions.length))
      if (key.return) {
        const option = rootOptions[index]
        if (!option) return
        if (option.key === 'stt') {
          setScreen('catalog')
          setIndex(0)
          setMessage(null)
        } else if (option.key === 'voice') {
          void toggleVoice()
        } else if (option.key === 'done') {
          onDone(message ?? 'Voice settings closed.')
        }
      }
      return
    }

    if (screen === 'catalog') {
      const catalogCount = STT_MODELS.length + 1
      if (key.upArrow) setIndex(i => clampIndex(i - 1, catalogCount))
      if (key.downArrow) setIndex(i => clampIndex(i + 1, catalogCount))
      if (key.return) {
        if (index === STT_MODELS.length) {
          setScreen('root')
          setIndex(0)
          setMessage(null)
          return
        }
        const model = STT_MODELS[index]
        if (model) {
          setSelected(model)
          setScreen('model')
          setMessage(null)
        }
      }
      return
    }

    if (screen === 'model' && selected) {
      if (key.upArrow) setIndex(i => clampIndex(i - 1, selectedActions.length))
      if (key.downArrow) setIndex(i => clampIndex(i + 1, selectedActions.length))
      if (key.return) {
        const action = selectedActions[index]
        if (!action || action === 'Back') {
          setMessage(null)
          setScreen('catalog')
          setIndex(0)
          return
        }
        if (action === 'Download') void onDownload(selected)
        else if (action === 'Delete') void onDelete(selected)
        else void onModelAction(selected)
      }
    }
  })

  if (screen === 'root') {
    return (
      <Dialog
        title="Voice"
        subtitle="Speech-to-text model and push-to-talk input"
        onCancel={handleCancel}
        color="permission"
        hideInputGuide
        isCancelActive={false}
      >
        <Box flexDirection="column">
          {rootOptions.map((option, i) => (
            <React.Fragment key={option.key}>
              <ListItem
                isFocused={i === index}
                isSelected={
                  option.key === 'voice'
                    ? voiceEnabled
                    : option.key === 'stt'
                      ? Boolean(activeModelId)
                      : false
                }
              >
                {`${option.label}  ${option.detail}`}
              </ListItem>
              {option.key === 'voice' && message ? (
                <Box paddingLeft={4}>
                  <Text color="yellow">{message}</Text>
                </Box>
              ) : null}
            </React.Fragment>
          ))}
          <Hints
            items={[
              { shortcut: '↑/↓', action: 'select' },
              { shortcut: 'Enter', action: 'confirm' },
              { shortcut: 'Esc', action: 'close' },
            ]}
          />
        </Box>
      </Dialog>
    )
  }

  if (screen === 'catalog') {
    return (
      <Dialog
        title="STT models"
        subtitle="Choose a local speech-to-text model"
        onCancel={handleCancel}
        color="permission"
        hideInputGuide
        isCancelActive={false}
      >
        <Box flexDirection="column">
          {STT_MODELS.map((model, i) => {
            const installed = installedIds.includes(model.id)
            const active = activeModelId === model.id
            const status = modelStatus(model, installed, active)
            return (
              <ListItem
                key={model.id}
                isFocused={i === index}
                isSelected={active}
                disabled={status === 'blocked'}
              >
                {`${model.displayName}  ${model.downloadMb} MB · ${statusLabel(status)}${
                  model.recommended ? ' · recommended' : ''
                }`}
              </ListItem>
            )
          })}
          <ListItem isFocused={index === STT_MODELS.length}>
            Back
          </ListItem>
          {message ? <Text color="yellow">{message}</Text> : null}
          <Hints
            items={[
              { shortcut: '↑/↓', action: 'select' },
              { shortcut: 'Enter', action: 'open' },
              { shortcut: 'Esc', action: 'back' },
            ]}
          />
        </Box>
      </Dialog>
    )
  }

  const model = selected
  if (!model || !selectedStatus) return null
  const blocked = installBlockReason(model)
  const status = selectedStatus
  const actions = selectedActions

  return (
    <Dialog
      title={model.displayName}
      subtitle={model.recommended ? 'Recommended model' : model.family}
      onCancel={handleCancel}
      color="permission"
      hideInputGuide
      isCancelActive={false}
    >
      <Box flexDirection="column">
        <Box flexDirection="row">
          <Text>  Download size   ~{model.downloadMb} MB</Text>
        </Box>
        <Text>  Parameters      {model.params}</Text>
        <Text>  Speed           {model.speed}</Text>
        <Text>  Accuracy        {model.accuracy}</Text>
        <Text>  Languages       {model.languages.join(', ')}</Text>
        {model.languageNote ? (
          <Text dimColor>                  {model.languageNote}</Text>
        ) : null}
        <Text>  Auto language   {model.autoLanguageDetect ? 'yes' : 'no'}</Text>
        <Text>  Runtime         {model.engineId} (ONNX)</Text>
        <Text dimColor>                  {runtimeHint(isVoiceRuntimeInstalled())}</Text>
        <Text>  License         {model.license}</Text>
        <Text dimColor>                  {model.licenseNote}</Text>
        <Text>  Status          {statusLabel(status)}</Text>
        <Box marginTop={1}>
          <Text dimColor>{model.description}</Text>
        </Box>
        {blocked ? <Text color="yellow">{blocked}</Text> : null}
        <Box marginTop={1} flexDirection="column">
          {actions.map((action, i) => (
            <ListItem key={action} isFocused={i === index}>
              {action}
            </ListItem>
          ))}
        </Box>
        {busy ? <Text color="cyan">{busy}</Text> : null}
        {message ? (
          <Box paddingLeft={4}>
            <Text color="yellow">{message}</Text>
          </Box>
        ) : null}
        {busy ? (
          <Box marginTop={1}>
            <Text dimColor>Please wait — this can take a few minutes.</Text>
          </Box>
        ) : (
          <Hints
            items={[
              { shortcut: '↑/↓', action: 'select' },
              { shortcut: 'Enter', action: 'confirm' },
              { shortcut: 'Esc', action: 'back' },
            ]}
          />
        )}
      </Box>
    </Dialog>
  )
}
