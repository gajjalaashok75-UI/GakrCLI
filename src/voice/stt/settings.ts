import { getInitialSettings } from '../../utils/settings/settings.js'

export type InstalledModelRecord = {
  revision: string
  installedAt: string
}

export type VoiceSttSettings = {
  activeModelId?: string | null
  installed?: Record<string, InstalledModelRecord>
}

export type VoiceSettings = {
  stt?: VoiceSttSettings
}

/**
 * Single typed accessor for `settings.voice`. The settings schema builds the
 * nested object conditionally on the VOICE_MODE feature flag, so the inferred
 * type collapses to `{}` — narrowing happens here and nowhere else.
 */
export function getVoiceSettings(): VoiceSettings {
  const raw = (getInitialSettings() as { voice?: VoiceSettings }).voice
  return raw ?? {}
}

export function getActiveModelIdFromSettings(): string | null {
  return getVoiceSettings().stt?.activeModelId ?? null
}
