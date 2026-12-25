import { logForDebugging } from '../../debug.js'

type Rect = { x: number; y: number }

/**
 * Genuine (SendInput) mouse helpers for HWND-bound windows.
 *
 * Tool coords are window-relative INCLUDING the non-client offset; the
 * executor's coordinate convention is screen = windowOrigin + toolCoord
 * (the nc/input-target offsets cancel because tool coords include them).
 *
 * GENUINE INPUT FIRST: posted WM mouse messages report success while having
 * no effect on surfaces that ignore synthetic messages (Paint's WinUI canvas,
 * XAML hosts), so a failure-triggered fallback can never catch that. Genuine
 * SendInput works on every app; the bridge refuses (returns false) when it
 * cannot foreground the bound window, and only then should callers fall back
 * to the message paths.
 */

async function getWindowRect(hwnd: string): Promise<Rect | null> {
  const { call } =
    require('./bridgeClient.js') as typeof import('./bridgeClient.js')
  return call<Rect | null>('get_window_rect', { hwnd })
}

/** Genuine click at tool coords (window-relative, rect space). */
export async function genuineClick(
  hwnd: string,
  toolX: number,
  toolY: number,
  button: 'left' | 'right' | 'middle' = 'left',
  count = 1,
): Promise<boolean> {
  try {
    const rect = await getWindowRect(hwnd)
    if (!rect) return false
    const sx = rect.x + Math.round(toolX)
    const sy = rect.y + Math.round(toolY)
    const { call } =
      require('./bridgeClient.js') as typeof import('./bridgeClient.js')
    const ok =
      (await call<boolean>('send_click_genuine', {
        x: sx,
        y: sy,
        button,
        count,
      })) === true
    logForDebugging(
      `[computer-use] genuine click=${ok} at (${sx},${sy}) btn=${button} count=${count}`,
    )
    return ok
  } catch (e) {
    logForDebugging(
      `[computer-use] genuine click path failed, falling back: ${String(e)}`,
    )
    return false
  }
}

/** Genuine press-drag-release along a straight line between two tool points. */
export async function genuineDrag(
  hwnd: string,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<boolean> {
  try {
    const rect = await getWindowRect(hwnd)
    if (!rect) return false
    const fx = rect.x + Math.round(from.x)
    const fy = rect.y + Math.round(from.y)
    const tx = rect.x + Math.round(to.x)
    const ty = rect.y + Math.round(to.y)
    const { call } =
      require('./bridgeClient.js') as typeof import('./bridgeClient.js')
    const ok =
      (await call<boolean>('send_mouse_gesture', {
        x: fx,
        y: fy,
        points: [
          [fx, fy],
          [tx, ty],
        ],
      })) === true
    logForDebugging(
      `[computer-use] genuine drag=${ok} (${fx},${fy}) → (${tx},${ty})`,
    )
    return ok
  } catch (e) {
    logForDebugging(
      `[computer-use] genuine drag path failed, falling back: ${String(e)}`,
    )
    return false
  }
}
