import { feature } from 'bun:bundle'
import { getFeatureValue_CACHED_MAY_BE_STALE } from '../services/analytics/growthbook.js'

/**
 * Kill-switch check for voice mode. Returns true unless the
 * `tengu_amber_quartz_disabled` GrowthBook flag is flipped on (emergency
 * off). Default `false` means a missing/stale disk cache reads as "not
 * killed" — so fresh installs get voice working immediately without
 * waiting for GrowthBook init. Use this for deciding whether voice mode
 * should be *visible* (e.g., command registration, config UI).
 */
export function isVoiceGrowthBookEnabled(): boolean {
  // Positive ternary pattern — see docs/feature-gating.md.
  // Negative pattern (if (!feature(...)) return) does not eliminate
  // inline string literals from external builds.
  return feature('VOICE_MODE')
    ? !getFeatureValue_CACHED_MAY_BE_STALE('tengu_amber_quartz_disabled', false)
    : false
}

/**
 * Full runtime check for voice mode. Callers: `/voice` (voice/index.ts),
 * ConfigTool, VoiceModeNotice — command-time paths.
 *
 * Local STT runs on-device and needs no account, so only the GrowthBook
 * kill-switch gates it.
 */
export function isVoiceModeEnabled(): boolean {
  return isVoiceGrowthBookEnabled()
}

/**
 * Check if voice mode can be activated with any STT backend. True whenever
 * the VOICE_MODE feature flag is on and the GrowthBook kill-switch is off;
 * no backend needs an account.
 */
export function isVoiceAvailable(): boolean {
  return isVoiceGrowthBookEnabled()
}
