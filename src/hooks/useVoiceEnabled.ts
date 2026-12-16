import { useAppState } from '../state/AppState.js'
import { getSttModel, isInstallable } from '../voice/stt/catalog.js'
import { isVoiceGrowthBookEnabled } from '../voice/voiceModeEnabled.js'

/**
 * User intent (settings.voiceEnabled) AND a usable local STT model AND the
 * GrowthBook gate.
 *
 * Local STT needs no account, so there is no auth check. A persisted
 * `voiceEnabled: true` with no active model (for example from an older cloud
 * voice install) must not show the footer control or enable hotkeys.
 * GrowthBook stays outside any memo: a mid-session kill-switch flip must
 * take effect on the next render.
 */
export function useVoiceEnabled(): boolean {
  const userIntent = useAppState(s => s.settings.voiceEnabled === true)
  const activeModelId = useAppState(s => {
    const settings = s.settings as {
      voice?: { stt?: { activeModelId?: string | null } }
    }
    return settings.voice?.stt?.activeModelId ?? null
  })
  const model = activeModelId ? getSttModel(activeModelId) : undefined
  const modelUsable = model !== undefined && isInstallable(model)
  return userIntent && modelUsable && isVoiceGrowthBookEnabled()
}
