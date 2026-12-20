import { randomInt } from 'crypto'
import { loadAccess, saveAccess } from './config.js'
import type { AccessState, PairingRequest, SenderRole } from './types.js'

// Avoid characters that look alike (I/O/0/1).
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 6
const MAX_PENDING_REQUESTS = 50

function generateCode(existing: Set<string>): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = ''
    for (let i = 0; i < CODE_LENGTH; i++) {
      code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
    }
    if (!existing.has(code)) return code
  }
  throw new Error('Could not allocate a unique pairing code')
}

function normalizeId(userId: string): string {
  return String(userId).trim()
}

export function getSenderRole(
  platform: string,
  userId: string,
): SenderRole {
  const access = loadAccess(platform)
  const id = normalizeId(userId)
  if (access.owners.includes(id)) return 'owner'
  if (access.allowed.includes(id)) return 'allowed'
  return 'unknown'
}

export function setOwners(platform: string, ownerIds: string[]): AccessState {
  const access = loadAccess(platform)
  const owners = [
    ...new Set(ownerIds.map(normalizeId).filter(id => id.length > 0)),
  ]
  const next: AccessState = { ...access, owners }
  saveAccess(platform, next)
  return next
}

export function addOwner(platform: string, userId: string): {
  state: AccessState
  added: boolean
} {
  const access = loadAccess(platform)
  const id = normalizeId(userId)
  if (!id) return { state: access, added: false }
  if (access.owners.includes(id)) return { state: access, added: false }
  const next: AccessState = {
    ...access,
    owners: [...access.owners, id],
    allowed: access.allowed.filter(allowedId => allowedId !== id),
  }
  saveAccess(platform, next)
  return { state: next, added: true }
}

export function removeOwner(platform: string, userId: string): {
  state: AccessState
  removed: boolean
  error?: string
} {
  const access = loadAccess(platform)
  const id = normalizeId(userId)
  if (!access.owners.includes(id)) {
    return { state: access, removed: false, error: `Not an owner: ${id}` }
  }
  if (access.owners.length === 1) {
    return {
      state: access,
      removed: false,
      error: 'Cannot remove the last owner.',
    }
  }
  const next: AccessState = {
    ...access,
    owners: access.owners.filter(ownerId => ownerId !== id),
  }
  saveAccess(platform, next)
  return { state: next, removed: true }
}

export function submitPairingRequest(
  platform: string,
  user: {
    userId: string
    username?: string
    displayName?: string
  },
): { created: boolean; code: string; owners: string[] } | null {
  const access = loadAccess(platform)
  const id = normalizeId(user.userId)
  if (!id) return null
  if (access.owners.includes(id) || access.allowed.includes(id)) {
    return null
  }

  const existing = access.pending.find(request => request.userId === id)
  if (existing) {
    return { created: false, code: existing.code, owners: access.owners }
  }
  if (access.pending.length >= MAX_PENDING_REQUESTS) {
    return { created: false, code: '', owners: access.owners }
  }

  const code = generateCode(
    new Set(access.pending.map(request => request.code)),
  )
  const request: PairingRequest = {
    code,
    userId: id,
    username: user.username,
    displayName: user.displayName,
    createdAt: new Date().toISOString(),
  }
  const next: AccessState = {
    ...access,
    pending: [...access.pending, request],
  }
  saveAccess(platform, next)
  return { created: true, code, owners: next.owners }
}

function findPending(platform: string, query: string): PairingRequest | undefined {
  const access = loadAccess(platform)
  const trimmed = query.trim()
  if (!trimmed) return undefined
  const upper = trimmed.toUpperCase()
  return (
    access.pending.find(request => request.code.toUpperCase() === upper) ??
    access.pending.find(request => request.userId === trimmed)
  )
}

export function approvePairing(platform: string, query: string): {
  request?: PairingRequest
  error?: string
} {
  const request = findPending(platform, query)
  if (!request) {
    return { error: `No pending pairing request found for "${query.trim()}".` }
  }
  const access = loadAccess(platform)
  const next: AccessState = {
    ...access,
    allowed: access.allowed.includes(request.userId)
      ? access.allowed
      : [...access.allowed, request.userId],
    pending: access.pending.filter(item => item.code !== request.code),
  }
  saveAccess(platform, next)
  return { request }
}

export function denyPairing(platform: string, query: string): {
  request?: PairingRequest
  error?: string
} {
  const request = findPending(platform, query)
  if (!request) {
    return { error: `No pending pairing request found for "${query.trim()}".` }
  }
  const access = loadAccess(platform)
  const next: AccessState = {
    ...access,
    pending: access.pending.filter(item => item.code !== request.code),
  }
  saveAccess(platform, next)
  return { request }
}

export function listPending(platform: string): PairingRequest[] {
  return loadAccess(platform).pending
}

export function formatPendingUser(request: PairingRequest): string {
  const name = request.displayName || request.username || request.userId
  const username = request.username ? ` @${request.username}` : ''
  return `${name}${username} (ID ${request.userId})`
}
