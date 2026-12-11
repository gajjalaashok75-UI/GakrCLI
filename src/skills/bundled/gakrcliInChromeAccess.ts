import { getChromeSurfaceActive } from '../../bootstrap/state.js'
import { isGakrCLIAISubscriber } from '../../utils/auth.js'

/**
 * The `gakrcli-in-chrome` skill exists to drive the chrome MCP tools, so it is
 * only offered while a Chrome surface owns the browser (`gakrcli --chrome`).
 * A plain terminal session has the built-in WebBrowser tool instead and must
 * not advertise a skill whose tools are not loaded.
 */
export function shouldEnableGakrCLIInChromeSkill(options?: {
  chromeActive?: boolean
  hasGakrCLIInChromeAccess?: boolean
}): boolean {
  const chromeActive = options?.chromeActive ?? getChromeSurfaceActive()
  const hasGakrCLIInChromeAccess =
    options?.hasGakrCLIInChromeAccess ?? isGakrCLIAISubscriber()
  return chromeActive && hasGakrCLIInChromeAccess
}
