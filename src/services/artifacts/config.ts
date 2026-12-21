/**
 * Artifact backend settings shared by the artifact tool and `/artifacts`.
 *
 * Values saved from the `/artifacts` panel live in the user settings file
 * (same place as `/web-tools` keys). This module reads that file directly to
 * avoid the settings -> tools -> ArtifactTool import cycle, with the
 * `GAKR_ARTIFACT_<PROVIDER>_TOKEN` environment variable as a fallback.
 */

import { join } from 'path'
import { getGakrCLIConfigHomeDir, isEnvTruthy } from '../../utils/envUtils.js'
import { readFileSync } from '../../utils/fileRead.js'
import { safeParseJSON } from '../../utils/json.js'
import { getProviderTokenEnvKey } from './registry.js'
import type { ArtifactProviderName } from './types.js'

export interface ArtifactSettings {
  artifactNetlifyToken?: string
  artifactNetlifySite?: string
  artifactVercelToken?: string
  artifactVercelProject?: string
}

export type ArtifactProviderSettingField = 'token' | 'project'

const PROVIDER_SETTING_KEYS: Record<
  ArtifactProviderName,
  Record<ArtifactProviderSettingField, keyof ArtifactSettings>
> = {
  netlify: { token: 'artifactNetlifyToken', project: 'artifactNetlifySite' },
  vercel: { token: 'artifactVercelToken', project: 'artifactVercelProject' },
}

export function getArtifactProviderSettingKeys(
  name: ArtifactProviderName,
): Record<ArtifactProviderSettingField, keyof ArtifactSettings> {
  return PROVIDER_SETTING_KEYS[name]
}

const SETTINGS_CACHE_TTL_MS = 1_000

let cachedSettings: ArtifactSettings | null = null
let cachedAt = 0

function readSettingsFile(path: string): ArtifactSettings {
  try {
    const data = safeParseJSON(readFileSync(path), false)
    if (data && typeof data === 'object') return data as ArtifactSettings
  } catch {
    // Missing or unreadable settings file — nothing configured there.
  }
  return {}
}

function readUserSettings(): ArtifactSettings {
  const now = Date.now()
  if (cachedSettings && now - cachedAt < SETTINGS_CACHE_TTL_MS) {
    return cachedSettings
  }

  const configDir = getGakrCLIConfigHomeDir()
  const merged: ArtifactSettings = {
    ...readSettingsFile(join(configDir, 'settings.json')),
  }
  if (isEnvTruthy(process.env.GAKR_CODE_USE_COWORK_PLUGINS)) {
    Object.assign(merged, readSettingsFile(join(configDir, 'cowork_settings.json')))
  }

  cachedSettings = merged
  cachedAt = now
  return merged
}

/** Visible for tests: drop the short-lived settings cache. */
export function resetArtifactSettingsCache(): void {
  cachedSettings = null
  cachedAt = 0
}

/** Saved settings value for one provider field (no env fallback). */
export function getArtifactProviderSetting(
  name: ArtifactProviderName,
  field: ArtifactProviderSettingField,
): string | undefined {
  const key = PROVIDER_SETTING_KEYS[name][field]
  const value = readUserSettings()[key]?.trim()
  return value || undefined
}

/** Provider token from saved settings, then GAKR_ARTIFACT_<PROVIDER>_TOKEN. */
export function getArtifactProviderToken(
  name: ArtifactProviderName,
): string | undefined {
  const saved = getArtifactProviderSetting(name, 'token')
  if (saved) return saved
  const envValue = process.env[getProviderTokenEnvKey(name)]?.trim()
  return envValue || undefined
}

export function isArtifactProviderConfigured(name: ArtifactProviderName): boolean {
  return Boolean(getArtifactProviderToken(name))
}

export function getArtifactProviderProject(
  name: ArtifactProviderName,
): string | undefined {
  return getArtifactProviderSetting(name, 'project')
}
