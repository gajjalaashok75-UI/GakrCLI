import { useAppState } from '../state/AppState.js'
import { isVoiceGrowthBookEnabled } from '../voice/voiceModeEnabled.js'

/**
 * User intent (settings.voiceEnabled) AND the GrowthBook gate.
 *
 * Local STT needs no account, so the auth half of the old check is gone.
 * GrowthBook stays outside any memo: a mid-session kill-switch flip must
 * take effect on the next render.
 */
export function useVoiceEnabled(): boolean {
  const userIntent = useAppState(s => s.settings.voiceEnabled === true)
  return userIntent && isVoiceGrowthBookEnabled()
}
