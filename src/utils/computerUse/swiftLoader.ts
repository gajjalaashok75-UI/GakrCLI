import type { ComputerUseAPI } from 'src/services/mcp/computerUse/native/swift/index.js'

let cached: ComputerUseAPI | undefined

/**
 * macOS-only loader for src/services/mcp/computerUse/native/swift/index.js.
 * Non-darwin platforms should use src/utils/computerUse/platforms/ instead.
 */
export function requireComputerUseSwift(): ComputerUseAPI {
  if (cached) return cached
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require('src/services/mcp/computerUse/native/swift/index.js')
  if (mod.ComputerUseAPI && typeof mod.ComputerUseAPI === 'function') {
    cached = new mod.ComputerUseAPI() as ComputerUseAPI
  } else {
    cached = mod as ComputerUseAPI
  }
  return cached
}

export type { ComputerUseAPI }
