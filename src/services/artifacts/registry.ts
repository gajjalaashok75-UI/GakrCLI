import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { NetlifyProvider } from './netlify.js'
import { VercelProvider } from './vercel.js'
import {
  ARTIFACT_PROVIDER_NAMES,
  type ArtifactProvider,
  type ArtifactProviderName,
} from './types.js'

export const BUILT_IN_PROVIDERS: Record<ArtifactProviderName, ArtifactProvider> = {
  netlify: NetlifyProvider,
  vercel: VercelProvider,
}

export const ALL_PROVIDERS: readonly ArtifactProvider[] =
  ARTIFACT_PROVIDER_NAMES.map(name => BUILT_IN_PROVIDERS[name])

export type PublishedRecord = {
  id: string
  backend: ArtifactProviderName
  url: string
  createdAt: string
  expiresAt?: string | null
}

const RECORDS_FILE = '.artifacts/published.json'
const MAX_RECORDS = 200

/** Local record store for published artifacts, under cwd/.artifacts. */
export async function loadPublishedRecords(): Promise<PublishedRecord[]> {
  try {
    const raw = await readFile(join(process.cwd(), RECORDS_FILE), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as PublishedRecord[]) : []
  } catch {
    return []
  }
}

export async function savePublishedRecord(record: PublishedRecord): Promise<void> {
  const dir = join(process.cwd(), '.artifacts')
  await mkdir(dir, { recursive: true })
  const records = await loadPublishedRecords()
  const next = [record, ...records.filter(r => r.id !== record.id)].slice(
    0,
    MAX_RECORDS,
  )
  await writeFile(
    join(dir, 'published.json'),
    JSON.stringify(next, null, 2),
    'utf8',
  )
}

export function getProvider(name: string): ArtifactProvider | undefined {
  const key = name.trim().toLowerCase()
  if (!(ARTIFACT_PROVIDER_NAMES as readonly string[]).includes(key)) {
    return undefined
  }
  return BUILT_IN_PROVIDERS[key as ArtifactProviderName]
}

export function listProviders(): ArtifactProvider[] {
  return [...ALL_PROVIDERS]
}

export function getProviderNameList(): ArtifactProviderName[] {
  return [...ARTIFACT_PROVIDER_NAMES]
}

export function getProviderTokenEnvKey(name: ArtifactProviderName): string {
  return `GAKR_ARTIFACT_${name.toUpperCase()}_TOKEN`
}
