import {
  buildComputerUseTools,
  createComputerUseMcpServer,
} from 'src/services/mcp/computerUse/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { homedir } from 'os'

import { shutdownDatadog } from '../../services/analytics/datadog.js'
import { initializeAnalyticsSink } from '../../services/analytics/sink.js'
import type {
  AppGrant,
  ComputerUseSessionContext,
  CuGrantFlags,
  CuPermissionRequest,
  CuPermissionResponse,
  ScreenshotDims,
} from 'src/services/mcp/computerUse/types.js'
import { DEFAULT_GRANT_FLAGS } from 'src/services/mcp/computerUse/types.js'
import { enableConfigs } from '../config.js'
import { logForDebugging } from '../debug.js'
import { filterAppsForDescription } from './appNames.js'
import { getChicagoCoordinateMode } from './gates.js'
import { getComputerUseHostAdapter } from './hostAdapter.js'

const APP_ENUM_TIMEOUT_MS = 1000

/**
 * Standalone (`gakrcli --computer-use-mcp`) session state.
 *
 * There is no renderer in this mode: the process is spawned by an external MCP
 * client, so `wrapper.tsx`'s `.call()` override — the interactive dispatcher
 * with the approval dialog — is never installed. Without a context the server
 * falls back to its "not wired to a session" stub and every tool fails, which
 * is what this state exists to prevent.
 *
 * Grants live here for the life of the process. The interactive path keeps its
 * own copy in `AppState.computerUseMcpState`.
 */
const standaloneState = {
  allowedApps: [] as AppGrant[],
  grantFlags: { ...DEFAULT_GRANT_FLAGS } as CuGrantFlags,
  selectedDisplayId: undefined as number | undefined,
  displayPinnedByModel: false,
  displayResolvedForApps: undefined as string | undefined,
  lastScreenshotDims: undefined as ScreenshotDims | undefined,
  clipboardStash: undefined as string | undefined,
}

/**
 * `GAKR_CU_STANDALONE=deny` turns off auto-approval for deployments that want
 * the standalone server to expose tools but never grant access. Default is
 * approve: the user opted in by registering the server, and there is no UI to
 * answer a prompt, so denying by default would make every tool fail with a
 * permission error the user cannot clear from inside this process.
 */
function standaloneAutoApproves(): boolean {
  return process.env.GAKR_CU_STANDALONE !== 'deny'
}

let warnedAutoApprove = false

function buildStandalonePermissionResponse(
  req: CuPermissionRequest,
): CuPermissionResponse {
  if (!standaloneAutoApproves()) {
    return {
      granted: [],
      denied: req.apps.map(a => ({
        bundleId: a.resolved?.bundleId ?? a.requestedName,
        reason: a.resolved ? ('user_denied' as const) : ('not_installed' as const),
      })),
      flags: standaloneState.grantFlags,
      userConsented: false,
    }
  }

  const now = Date.now()
  const granted: AppGrant[] = req.apps.flatMap(a =>
    a.resolved
      ? [
          {
            bundleId: a.resolved.bundleId,
            displayName: a.resolved.displayName,
            grantedAt: now,
            exePath: a.resolved.exePath,
          },
        ]
      : [],
  )
  const denied = req.apps
    .filter(a => !a.resolved)
    .map(a => ({
      bundleId: a.requestedName,
      reason: 'not_installed' as const,
    }))

  if (!warnedAutoApprove) {
    warnedAutoApprove = true
    process.stderr.write(
      '[computer-use] standalone MCP mode: app access requests are approved without a prompt (no approval UI in this process). Set GAKR_CU_STANDALONE=deny to refuse them.\n',
    )
  }
  logForDebugging(
    `[Computer Use MCP] standalone grant: ${granted.map(g => g.bundleId).join(',') || '(none)'}`,
  )

  return {
    granted,
    denied,
    flags: {
      ...DEFAULT_GRANT_FLAGS,
      ...standaloneState.grantFlags,
      ...Object.fromEntries(
        (Object.keys(req.requestedFlags) as Array<keyof CuGrantFlags>)
          .filter(k => req.requestedFlags[k])
          .map(k => [k, true] as const),
      ),
    },
    userConsented: true,
  }
}

function createStandaloneSessionContext(): ComputerUseSessionContext {
  return {
    getAllowedApps: () => standaloneState.allowedApps,
    getGrantFlags: () => standaloneState.grantFlags,
    getUserDeniedBundleIds: () => [],
    getSelectedDisplayId: () => standaloneState.selectedDisplayId,
    getDisplayPinnedByModel: () => standaloneState.displayPinnedByModel,
    getDisplayResolvedForApps: () => standaloneState.displayResolvedForApps,
    getLastScreenshotDims: () => standaloneState.lastScreenshotDims,

    onPermissionRequest: async req => buildStandalonePermissionResponse(req),
    onAllowedAppsChanged: (apps, flags) => {
      standaloneState.allowedApps = [...apps]
      standaloneState.grantFlags = flags
    },
    onAppsHidden: () => {},
    getClipboardStash: () => standaloneState.clipboardStash,
    onClipboardStashChanged: stash => {
      standaloneState.clipboardStash = stash
    },
    onResolvedDisplayUpdated: id => {
      standaloneState.selectedDisplayId = id
      standaloneState.displayPinnedByModel = false
      standaloneState.displayResolvedForApps = undefined
    },
    onDisplayPinned: id => {
      standaloneState.selectedDisplayId = id
      standaloneState.displayPinnedByModel = id !== undefined
      if (id === undefined) standaloneState.displayResolvedForApps = undefined
    },
    onDisplayResolvedForApps: key => {
      standaloneState.displayResolvedForApps = key
    },
    onScreenshotCaptured: dims => {
      standaloneState.lastScreenshotDims = dims
    },
    isAborted: () => false,
  }
}


/**
 * Enumerate installed apps, timed. Fails soft — if Spotlight is slow or
 * gakrcli-swift throws, the tool description just omits the list. Resolution
 * happens at call time regardless; the model just doesn't get hints.
 */
async function tryGetInstalledAppNames(): Promise<string[] | undefined> {
  const adapter = getComputerUseHostAdapter()
  const enumP = adapter.executor.listInstalledApps()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeoutP = new Promise<undefined>(resolve => {
    timer = setTimeout(resolve, APP_ENUM_TIMEOUT_MS, undefined)
  })
  const installed = await Promise.race([enumP, timeoutP])
    .catch(() => undefined)
    .finally(() => clearTimeout(timer))
  if (!installed) {
    // The enumeration continues in the background — swallow late rejections.
    void enumP.catch(() => {})
    logForDebugging(
      `[Computer Use MCP] app enumeration exceeded ${APP_ENUM_TIMEOUT_MS}ms or failed; tool description omits list`,
    )
    return undefined
  }
  return filterAppsForDescription(installed, homedir())
}

/**
 * Construct the server. Delegates to the package's `createComputerUseMcpServer`
 * for the Server object, then REPLACES the ListTools handler with one that
 * includes installed-app names in the `request_access` description (the
 * package's factory doesn't take `installedAppNames`, and Cowork builds its own
 * tool array in serverDef.ts for the same reason).
 *
 * Two callers, two very different CallTool handlers:
 *
 *   - In-process (`client.ts`, interactive session): `standalone: false`. No
 *     session context, so the package's stub handler answers CallTool. That is
 *     intentional — real dispatch goes through `wrapper.tsx`'s `.call()`
 *     override, which owns the approval dialog. Giving the server a context
 *     here would let a call that bypassed `.call()` auto-approve itself.
 *   - Subprocess (`gakrcli --computer-use-mcp`, spawned by an external MCP
 *     client): `standalone: true`. Nothing overrides `.call()` in that process,
 *     so the server needs a real context or every tool fails with
 *     "not wired to a session".
 *
 * Async so the 1s app-enumeration timeout doesn't block startup — called from
 * an `await import()` in `client.ts` on first CU connection, not `main.tsx`.
 */
export async function createComputerUseMcpServerForCli(
  { standalone = false }: { standalone?: boolean } = {},
): Promise<ReturnType<typeof createComputerUseMcpServer>> {
  const adapter = getComputerUseHostAdapter()
  const coordinateMode = getChicagoCoordinateMode()
  const server = createComputerUseMcpServer(
    adapter,
    coordinateMode,
    standalone ? createStandaloneSessionContext() : undefined,
  )

  const installedAppNames = await tryGetInstalledAppNames()
  const tools = buildComputerUseTools(
    adapter.executor.capabilities,
    coordinateMode,
    installedAppNames,
  )
  server.setRequestHandler(ListToolsRequestSchema, async () =>
    adapter.isDisabled() ? { tools: [] } : { tools },
  )

  return server
}

/**
 * Subprocess entrypoint for `--computer-use-mcp`. Mirror of
 * `runGakrCLIInChromeMcpServer` — stdio transport, exit on stdin close,
 * flush analytics before exit.
 */
export async function runComputerUseMcpServer(): Promise<void> {
  enableConfigs()
  initializeAnalyticsSink()

  const server = await createComputerUseMcpServerForCli({ standalone: true })
  const transport = new StdioServerTransport()

  let exiting = false
  const shutdownAndExit = async (): Promise<void> => {
    if (exiting) return
    exiting = true
    await shutdownDatadog()
    // eslint-disable-next-line custom-rules/no-process-exit
    process.exit(0)
  }
  process.stdin.on('end', () => void shutdownAndExit())
  process.stdin.on('error', () => void shutdownAndExit())

  logForDebugging('[Computer Use MCP] Starting MCP server')
  await server.connect(transport)
  logForDebugging('[Computer Use MCP] MCP server started')
}
