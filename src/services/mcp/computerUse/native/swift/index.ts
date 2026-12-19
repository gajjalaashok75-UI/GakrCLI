/**
 * Native display / apps / screenshot facade for the Computer Use MCP.
 *
 * Picks the backend for the current platform: `backends/darwin.ts` (osascript +
 * `screencapture`), `backends/win32.ts` (PowerShell + Win32 window APIs) or
 * `backends/linux.ts` (xrandr + scrot).
 *
 * The macOS host executor uses this facade; Windows and Linux normally go
 * through `src/utils/computerUse/platforms/` instead.
 */

import { logForDebugging } from 'src/utils/debug.js'

export type {
  DisplayGeometry,
  PrepareDisplayResult,
  AppInfo,
  InstalledApp,
  RunningApp,
  ScreenshotResult,
  ResolvePrepareCaptureResult,
  WindowDisplayInfo,
} from './backends/darwin.js'

import type { ResolvePrepareCaptureResult } from './backends/darwin.js'

let loadError: unknown

function loadBackend() {
  try {
    if (process.platform === 'darwin') {
      return require('./backends/darwin.js')
    } else if (process.platform === 'win32') {
      return require('./backends/win32.js')
    } else if (process.platform === 'linux') {
      return require('./backends/linux.js')
    }
  } catch (err) {
    // Swallowing this used to surface as "not supported on this platform" on a
    // platform that *is* supported, hiding the real cause (broken backend
    // import, missing helper binary, Bun-only API).
    loadError = err
    logForDebugging(
      `[computer-use] native backend failed to load: ${
        err instanceof Error ? err.message : String(err)
      }`,
      { level: 'error' },
    )
    return null
  }
  return null
}

const backend = loadBackend()

function unsupported(): Error {
  return new Error(
    loadError
      ? `computer-use native backend failed to load: ${
          loadError instanceof Error ? loadError.message : String(loadError)
        }`
      : `computer-use native backend is not available on ${process.platform}`,
  )
}

export class ComputerUseAPI {
  apps = backend?.apps ?? {
    async prepareDisplay() {
      return { activated: '', hidden: [] }
    },
    async previewHideSet() {
      return []
    },
    async findWindowDisplays(ids: string[]) {
      return ids.map((b: string) => ({
        bundleId: b,
        displayIds: [] as number[],
      }))
    },
    async appUnderPoint() {
      return null
    },
    async listInstalled() {
      if (loadError) throw unsupported()
      return []
    },
    iconDataUrl() {
      return null
    },
    listRunning() {
      return []
    },
    async open() {
      throw unsupported()
    },
    async unhide() {},
  }

  display = backend?.display ?? {
    getSize() {
      throw unsupported()
    },
    listAll() {
      throw unsupported()
    },
  }

  screenshot = backend?.screenshot ?? {
    async captureExcluding() {
      throw unsupported()
    },
    async captureRegion() {
      throw unsupported()
    },
  }

  async resolvePrepareCapture(
    allowedBundleIds: string[],
    _surrogateHost: string,
    quality: number,
    targetW: number,
    targetH: number,
    displayId?: number,
    autoResolve = true,
    doHide = true,
  ): Promise<ResolvePrepareCaptureResult> {
    // This backend has no ScreenCaptureKit content filter, so it cannot hide
    // other apps before capturing. Say so instead of pretending it happened.
    if (doHide) {
      logForDebugging(
        '[computer-use] doHide requested but the cross-platform backend cannot hide apps; capturing the full screen',
        { level: 'debug' },
      )
    }
    const geometry = this.display.getSize(displayId)
    const shot = await this.screenshot.captureExcluding(
      allowedBundleIds,
      quality,
      targetW,
      targetH,
      autoResolve ? (displayId ?? geometry.displayId) : displayId,
    )
    return {
      ...shot,
      displayWidth: geometry.width,
      displayHeight: geometry.height,
      originX: 0,
      originY: 0,
      hidden: [],
      displayId: geometry.displayId ?? displayId ?? 0,
      ...(shot.base64.length === 0 && {
        captureError: 'screen capture returned an empty image',
      }),
    }
  }
}
