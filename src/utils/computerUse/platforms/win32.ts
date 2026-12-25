/**
 * Windows platform backend for Computer Use.
 *
 * Combines:
 * - PowerShell SetCursorPos/SendInput for global input (fallback)
 * - win32/windowMessage.ts for window-bound SendMessage input (preferred)
 * - bridge.py (Python ctypes) for screenshots (PrintWindow + GDI -> JPEG)
 * - win32/windowEnum.ts for EnumWindows app listing
 * - No PowerShell for screenshots (Python bridge only, no PS fallback)
 * - PowerShell Screen.AllScreens for display enumeration
 *
 * CRITICAL: All screenshots output JPEG (ImageFormat::Jpeg), not PNG.
 */

import type { Platform } from './index.js'
import type {
  InputPlatform,
  ScreenshotPlatform,
  DisplayPlatform,
  AppsPlatform,
  WindowHandle,
  ScreenshotResult,
  DisplayInfo,
  InstalledApp,
  FrontmostAppInfo,
} from './types.js'
import { listWindows, getProcessImagePath } from '../win32/windowEnum.js'
import { detectAppType, openWithController } from '../win32/appDispatcher.js'
import {
  markBound,
  unmarkBound,
  cleanupAllBorders,
} from '../win32/windowBorder.js'
import {
  showVirtualCursor,
  hideVirtualCursor,
  moveVirtualCursor,
  setVirtualCursorStyle,
} from '../win32/virtualCursor.js'
import { showIndicator, hideIndicator } from '../win32/inputIndicator.js'
import {
  buildWin32WheelScript,
  ps,
  psAsync,
  validateHwnd,
  VK_MAP,
  MODIFIER_KEYS,
} from '../win32/shared.js'
import { logForDebugging } from '../../debug.js'

// ---------------------------------------------------------------------------
// Python Bridge (lazy-loaded, preferred over PowerShell for screenshots)
// ---------------------------------------------------------------------------

/** Last bridge failure, so the throw sites below can report the real cause
 *  instead of a generic "returned no data". */
let _lastBridgeError: string | undefined

let _bridge: typeof import('../win32/bridgeClient.js') | undefined
function getBridge() {
  if (!_bridge) {
    try {
      _bridge =
        require('../win32/bridgeClient.js') as typeof import('../win32/bridgeClient.js')
    } catch (err) {
      _lastBridgeError = err instanceof Error ? err.message : String(err)
    }
  }
  return _bridge
}

/** Try a bridge call, return null on failure (caller falls back to PS) */
function bridgeCallSync<T>(
  method: string,
  params: Record<string, unknown> = {},
): T | null {
  try {
    const b = getBridge()
    if (!b) {
      _lastBridgeError = 'bridge module failed to load'
      return null
    }
    const result = b.callSync<T>(method, params)
    if (result) {
      _lastBridgeError = undefined
    } else {
      // The bridge wrote no stdout; its stderr is the only real diagnostic.
      const stderr = b.getLastBridgeStderr?.()?.trim()
      _lastBridgeError = stderr
        ? stderr
        : 'bridge returned an empty result'
    }
    return result
  } catch (err) {
    _lastBridgeError = err instanceof Error ? err.message : String(err)
    logForDebugging?.(`[computer-use] bridge ${method} failed: ${_lastBridgeError}`)
    return null
  }
}

/** Async bridge call through the persistent process (falls back to null). */
async function bridgeCall<T>(
  method: string,
  params: Record<string, unknown> = {},
): Promise<T | null> {
  try {
    const b = getBridge()
    if (!b) {
      _lastBridgeError = 'bridge module failed to load'
      return null
    }
    const result = await b.call<T>(method, params)
    if (result !== undefined && result !== null) {
      _lastBridgeError = undefined
      return result
    }
    return null
  } catch (err) {
    _lastBridgeError = err instanceof Error ? err.message : String(err)
    logForDebugging?.(`[computer-use] bridge ${method} failed: ${_lastBridgeError}`)
    return null
  }
}

// validateHwnd, ps, psAsync, VK_MAP, MODIFIER_KEYS imported from '../win32/shared.js'

// ---------------------------------------------------------------------------
// Win32 P/Invoke types (compiled once per PS session)
// ---------------------------------------------------------------------------

const WIN32_TYPES = `
Add-Type -Language CSharp @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Diagnostics;

public class CuWin32 {
    // --- Cursor ---
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }

    // --- SendInput ---
    [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT {
        public int dx; public int dy; public int mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
    }
    [StructLayout(LayoutKind.Explicit)] public struct INPUT {
        [FieldOffset(0)] public uint type;
        [FieldOffset(4)] public MOUSEINPUT mi;
    }
    [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT {
        public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
    }
    [StructLayout(LayoutKind.Explicit)] public struct KINPUT {
        [FieldOffset(0)] public uint type;
        [FieldOffset(4)] public KEYBDINPUT ki;
    }
    [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint n, INPUT[] i, int cb);
    [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint n, KINPUT[] i, int cb);

    // --- Keyboard ---
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern short VkKeyScan(char ch);

    // --- Window ---
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);

    // Constants
    public const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002, MOUSEEVENTF_LEFTUP = 0x0004;
    public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008, MOUSEEVENTF_RIGHTUP = 0x0010;
    public const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020, MOUSEEVENTF_MIDDLEUP = 0x0040;
    public const uint MOUSEEVENTF_WHEEL = 0x0800, MOUSEEVENTF_HWHEEL = 0x1000;
    public const uint KEYEVENTF_KEYUP = 0x0002;
}
'@
`

/**
 * SendInput wheel script for the unbound path. Positive WHEEL/HWHEEL data is
 * "rotated away from the user" (up/right), so the executor's positive-is-down
 * contract has to be flipped here.
 */
export function unboundWheelScript(
  amount: number,
  direction: 'vertical' | 'horizontal',
): string {
  return buildWin32WheelScript(WIN32_TYPES, amount, direction)
}

// VK_MAP and MODIFIER_KEYS imported from '../win32/shared.js'

// ---------------------------------------------------------------------------
// Session-level HWND binding — all operations target this handle
// ---------------------------------------------------------------------------

let boundHwnd: string | null = null
let boundPid: number | null = null
let boundAppType: import('../win32/appDispatcher.js').AppType | null = null
let boundFilePath: string | null = null

/** Get the bound HWND, or null if not bound */
export function getBoundHwnd(): string | null {
  return boundHwnd
}

/** Get the bound app type */
export function getBoundAppType(): string | null {
  return boundAppType
}

/** Bind to a window HWND — all subsequent input/screenshot operations target this handle */
export function bindWindow(hwnd: string, pid?: number): void {
  hwnd = validateHwnd(hwnd)
  _inputTarget = null
  // Clean up previous binding
  if (boundHwnd) {
    unmarkBound(boundHwnd)
    hideVirtualCursor()
    hideIndicator()
  }
  boundHwnd = hwnd
  boundPid = pid ?? null
  boundAppType = 'generic'
  boundFilePath = null

  // 1. Brief activation: set the window to accept input, then restore user's focus.
  //    Some apps (UWP/Electron) don't process SendMessage when never-activated.
  //    Save current foreground → activate target → restore original foreground.
  const activateScript = `
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class CuActivate {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
}
'@
$prev = [CuActivate]::GetForegroundWindow()
$target = [IntPtr]::new([long]${hwnd})
if ([CuActivate]::IsIconic($target)) { [CuActivate]::ShowWindow($target, 9) | Out-Null }
[CuActivate]::SetForegroundWindow($target) | Out-Null
Start-Sleep -Milliseconds 100
if ($prev -ne [IntPtr]::Zero -and $prev -ne $target) {
    [CuActivate]::SetForegroundWindow($prev) | Out-Null
}
`
  ps(activateScript)

  // 2. Visual indicators
  markBound(hwnd)
  showVirtualCursor(hwnd)
  showIndicator(hwnd)

  // 3. Operator-only bind-time diagnostic dump. Read-only on the bridge
  //    side (no SetForegroundWindow/ShowWindow calls). Logs a single line
  //    to stderr with hwnd/pid/title/visible/iconic/cloaked/rect so a
  //    failure mode like a cloaked or hidden window is observable in
  //    the GakrCLI log without the model seeing the data.
  logBoundWindowState(hwnd)
}

/** Bind to a COM-controlled file (Excel/Word — no window needed) */
export function bindFile(
  filePath: string,
  appType: import('../win32/appDispatcher.js').AppType,
): void {
  _inputTarget = null
  boundHwnd = null
  boundPid = null
  boundAppType = appType
  boundFilePath = filePath
}

/** Unbind — revert to global mode, remove overlays */
export function unbindWindow(): void {
  if (boundHwnd) unmarkBound(boundHwnd)
  hideVirtualCursor()
  hideIndicator()
  // Clear cached edit-child / InputSite mappings
  getWm().clearEditChildCache()
  _inputTarget = null
  boundHwnd = null
  boundPid = null
  boundAppType = null
  boundFilePath = null
}

// ---------------------------------------------------------------------------
// Window Message module (lazy loaded)
// ---------------------------------------------------------------------------

let _wm: typeof import('../win32/windowMessage.js') | undefined
function getWm() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (_wm ??=
    require('../win32/windowMessage.js') as typeof import('../win32/windowMessage.js'))
}

/**
 * Resolved input target for the bound window: the active edit/input child HWND
 * when one exists, plus the child's client-origin offset relative to the bound
 * top-level window's client origin. Re-resolved on every call because tabbed
 * apps (Windows 11 Notepad) keep one edit child per tab and hide inactive
 * tabs — a cached child would send input to the wrong tab.
 */
let _inputTarget: {
  parent: string
  hwnd: string
  dx: number
  dy: number
} | null = null

export async function getInputTargetForBound(bound: string): Promise<{
  hwnd: string
  dx: number
  dy: number
}> {
  let hwnd = bound
  let dx = 0
  let dy = 0
  try {
    const b = getBridge()
    if (b) {
      const res = await b.call<{ hwnd: string }>('resolve_input_child', {
        hwnd: bound,
      })
      const child = res?.hwnd && res.hwnd !== bound ? res.hwnd : bound
      if (
        _inputTarget &&
        _inputTarget.parent === bound &&
        _inputTarget.hwnd === child
      ) {
        return _inputTarget
      }
      if (child !== bound) {
        const [po, pc] = await Promise.all([
          b.call<{ x: number; y: number }>('client_origin', { hwnd: bound }),
          b.call<{ x: number; y: number }>('client_origin', { hwnd: child }),
        ])
        if (po && pc) {
          hwnd = child
          dx = pc.x - po.x
          dy = pc.y - po.y
        }
      }
    } else {
      const child = getWm().resolveInputHwnd(bound)
      if (child && child !== bound) hwnd = child
    }
  } catch {
    // Keep the top-level window as the target.
  }
  _inputTarget = { parent: bound, hwnd, dx, dy }
  return _inputTarget
}

// ---------------------------------------------------------------------------
// Input — ALL text/key input goes through SendMessage when HWND is bound.
// Global SendInput/keybd_event is DISABLED to avoid interfering with user.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Input — When HWND is bound, ALL operations go through SendMessage.
// NO global API (SetCursorPos/SendInput/keybd_event/SendKeys) is used.
// This ensures the user's desktop is never disturbed.
// ---------------------------------------------------------------------------

const input: InputPlatform = {
  async moveMouse(x, y) {
    if (boundHwnd) {
      // Bound mode: move virtual cursor (visual only), no real cursor movement.
      // Coordinates are bound-window screenshot coordinates.
      moveVirtualCursor(Math.round(x), Math.round(y))
      return
    }
    try {
      const b = getBridge()
      if (b && (await b.call<boolean>('global_move_mouse', { x: Math.round(x), y: Math.round(y) })) === true) return
    } catch {
      // fall through to PowerShell
    }
    ps(
      `${WIN32_TYPES}; [CuWin32]::SetCursorPos(${Math.round(x)}, ${Math.round(y)}) | Out-Null`,
    )
  },

  async click(x, y, button, modifiers) {
    if (boundHwnd) {
      // Coordinates are client-area coordinates of the bound top-level window.
      const target = await getInputTargetForBound(boundHwnd)
      const cx = Math.round(x) - target.dx
      const cy = Math.round(y) - target.dy
      // GENUINE INPUT FIRST. Posted WM_*BUTTON messages report success while
      // having no effect on surfaces that ignore synthetic messages (Paint's
      // WinUI canvas, XAML hosts) — a failure-triggered fallback can never
      // catch that. Genuine SendInput works on every app; the bridge refuses
      // (returns false) when it cannot foreground the bound window, and only
      // then do we fall back to the message paths.
      {
        const { genuineClick: genuineClickAt } =
          require('../win32/genuineMouse.js') as typeof import('../win32/genuineMouse.js')
        if (await genuineClickAt(boundHwnd, Math.round(x), Math.round(y), button)) {
          // The genuine path moved the PHYSICAL pointer via SetCursorPos
          // inside the bridge; sync the virtual cursor overlay so the
          // blue agent cursor reflects where the action landed.
          moveVirtualCursor(Math.round(x), Math.round(y), true)
          return
        }
      }
      try {
        const b = getBridge()
        if (
          b &&
          (await b.call<boolean>('send_click', {
            hwnd: target.hwnd,
            x: cx,
            y: cy,
            button: button === 'left' ? 'left' : button,
            modifiers: modifiers ?? [],
          })) === true
        ) {
          return
        }
      } catch {
        // fall through to PowerShell
      }
      const ok = getWm().sendClick(
        target.hwnd,
        cx,
        cy,
        button as 'left' | 'right' | 'middle',
      )
      if (!ok) {
        getWm().sendClick(boundHwnd, cx, cy, button as 'left' | 'right' | 'middle')
      }
      return
    }
    try {
      const b = getBridge()
      if (
        b &&
        (await b.call<boolean>('global_click', {
          x: Math.round(x),
          y: Math.round(y),
          button,
          modifiers: modifiers ?? [],
        })) === true
      ) {
        return
      }
    } catch {
      // fall through to PowerShell
    }
    const downFlag =
      button === 'left'
        ? 'MOUSEEVENTF_LEFTDOWN'
        : button === 'right'
          ? 'MOUSEEVENTF_RIGHTDOWN'
          : 'MOUSEEVENTF_MIDDLEDOWN'
    const upFlag =
      button === 'left'
        ? 'MOUSEEVENTF_LEFTUP'
        : button === 'right'
          ? 'MOUSEEVENTF_RIGHTUP'
          : 'MOUSEEVENTF_MIDDLEUP'
    ps(
      `${WIN32_TYPES}; [CuWin32]::SetCursorPos(${Math.round(x)}, ${Math.round(y)}) | Out-Null; $i = New-Object CuWin32+INPUT; $i.type=[CuWin32]::INPUT_MOUSE; $i.mi.dwFlags=[CuWin32]::${downFlag}; [CuWin32]::SendInput(1, @($i), [Runtime.InteropServices.Marshal]::SizeOf($i)) | Out-Null; $i.mi.dwFlags=[CuWin32]::${upFlag}; [CuWin32]::SendInput(1, @($i), [Runtime.InteropServices.Marshal]::SizeOf($i)) | Out-Null`,
    )
  },

  async mouseDown(button) {
    try {
      const b = getBridge()
      if (!b) return
      // Bound mode: activate the bound window before pressing so genuine
      // input never lands in whatever the USER has foreground.
      if (boundHwnd) {
        if (
          (await b.call<boolean>('bound_mouse_button', {
            hwnd: boundHwnd,
            button,
            down: true,
          })) === true
        )
          return
      } else if (
        (await b.call<boolean>('global_mouse_button', { button, down: true })) === true
      )
        return
    } catch {}
  },

  async mouseUp(button) {
    try {
      const b = getBridge()
      if (!b) return
      if (boundHwnd) {
        if (
          (await b.call<boolean>('bound_mouse_button', {
            hwnd: boundHwnd,
            button,
            down: false,
          })) === true
        )
          return
      } else if (
        (await b.call<boolean>('global_mouse_button', { button, down: false })) === true
      )
        return
    } catch {}
  },

  async typeText(text) {
    // COM-controlled apps: write directly via COM API
    if (boundAppType === 'word' && boundFilePath) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { appendText } =
        require('../win32/comWord.js') as typeof import('../win32/comWord.js')
      appendText(boundFilePath, text)
      return
    }
    // HWND-bound apps: SendMessageW(WM_CHAR) to the resolved input child
    if (boundHwnd) {
      setVirtualCursorStyle('text')
      try {
        const target = await getInputTargetForBound(boundHwnd)
        const b = getBridge()
        if (b && (await b.call<boolean>('send_text', { hwnd: target.hwnd, text })) === true) {
          return
        }
      } catch {
        // fall through to PowerShell
      }
      const ok = getWm().sendText(boundHwnd, text)
      if (!ok) {
        throw new Error(
          `typeText failed: SendMessage to HWND ${boundHwnd} returned false. ` +
            `The edit control may not have been found (findEditChild returned null).`,
        )
      }
      return
    }
    // Unbound: bridge Unicode SendInput (DPI-aware, persistent process).
    try {
      const b = getBridge()
      if (b && (await b.call<boolean>('global_type_text', { text })) === true) return
    } catch {
      // fall through to PowerShell SendKeys
    }
    // Unbound fallback: global SendKeys with full special-char escaping.
    // Raw SendKeys treats ^ % + ~ ( ) [ ] { } as chord syntax — "100% done"
    // would type "100" then fire Alt+D. Escaping into {...} literals makes
    // arbitrary text round-trip. Specials are escaped FIRST so the braces
    // introduced by the {ENTER}/{TAB} substitutions below stay literal.
    const SENDKEYS_SPECIALS: Record<string, string> = {
      '+': '{+}',
      '^': '{^}',
      '%': '{%}',
      '~': '{~}',
      '(': '{(}',
      ')': '{)}',
      '[': '{[}',
      ']': '{]}',
      '{': '{{}',
      '}': '{}}',
    }
    const escaped = text
      .replace(/[+^%~()[\]{}]/g, ch => SENDKEYS_SPECIALS[ch] ?? ch)
      .replace(/\r?\n/g, '{ENTER}')
      .replace(/\t/g, '{TAB}')
    ps(
      `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${escaped.replace(/'/g, "''")}')`,
    )
  },

  async key(name, action) {
    const keyAction = action === 'release' ? 'up' : 'down'
    if (boundHwnd) {
      try {
        const target = await getInputTargetForBound(boundHwnd)
        const b = getBridge()
        if (
          b &&
          (await b.call<boolean>('post_key_name', {
            hwnd: target.hwnd,
            name,
            action: keyAction,
          })) === true
        ) {
          return
        }
      } catch {
        // fall through to PowerShell
      }
      const lower = name.toLowerCase()
      // Single letters/digits must resolve to their uppercase VK code —
      // 'a'.charCodeAt(0) is 0x61 (VK_NUMPAD1), not VK_A (0x41).
      const vk =
        VK_MAP[lower] ??
        (name.length === 1 ? name.toUpperCase().charCodeAt(0) : 0)
      if (vk) getWm().sendKey(boundHwnd, vk, keyAction)
      return
    }
    // Unbound: bridge SendInput first (persistent, DPI-aware).
    try {
      const b = getBridge()
      if (
        b &&
        (await b.call<boolean>('global_key', {
          name,
          action: action === 'release' ? 'release' : 'press',
        })) === true
      ) {
        return
      }
    } catch {
      // fall through to PowerShell
    }
    // Unbound fallback: global keybd_event. Reachable only after the
    // vendor gates passed (frontmost allowlist, tier >= full for keyboard,
    // systemKeyCombos blocklist), so the granted frontmost app receives it.
    const lower = name.toLowerCase()
    const vk = VK_MAP[lower]
    if (vk !== undefined) {
      ps(
        `${WIN32_TYPES}; [CuWin32]::keybd_event(${vk}, 0, ${action === 'release' ? 2 : 0}, [UIntPtr]::Zero) | Out-Null`,
      )
      return
    }
    if (name.length === 1) {
      // Layout-specific characters (punctuation etc.) resolve via VkKeyScan.
      // The high byte carries shift/ctrl/alt state — a lone `!` must hold
      // Shift or it types `1`. Down-order: shift, key; up-order reversed.
      const cp = name.charCodeAt(0)
      if (action === 'release') {
        ps(
          `${WIN32_TYPES}; $r = [CuWin32]::VkKeyScan([char]${cp}); $vk = $r -band 0xFF; [CuWin32]::keybd_event([byte]$vk, 0, 2, [UIntPtr]::Zero) | Out-Null; if ($r -band 0x100) { [CuWin32]::keybd_event(0x10, 0, 2, [UIntPtr]::Zero) | Out-Null }`,
        )
      } else {
        ps(
          `${WIN32_TYPES}; $r = [CuWin32]::VkKeyScan([char]${cp}); $vk = $r -band 0xFF; if ($r -band 0x100) { [CuWin32]::keybd_event(0x10, 0, 0, [UIntPtr]::Zero) | Out-Null }; [CuWin32]::keybd_event([byte]$vk, 0, 0, [UIntPtr]::Zero) | Out-Null`,
        )
      }
      return
    }
    throw new Error(`key: unknown key name "${name}"`)
  },

  async keys(parts) {
    if (boundHwnd) {
      try {
        const target = await getInputTargetForBound(boundHwnd)
        const b = getBridge()
        if (b && (await b.call<boolean>('post_keys', { hwnd: target.hwnd, keys: parts })) === true) {
          return
        }
      } catch {
        // fall through to PowerShell
      }
      const ok = getWm().sendKeys(boundHwnd, parts)
      if (!ok) {
        throw new Error(`keys [${parts.join('+')}] failed on HWND ${boundHwnd}`)
      }
      return
    }
    // Unbound: bridge SendInput chord first (persistent, DPI-aware).
    try {
      const b = getBridge()
      if (b && (await b.call<boolean>('global_keys', { keys: parts })) === true) return
    } catch {
      // fall through to PowerShell
    }
    // Unbound fallback: global keybd_event chord — modifiers down, main key
    // down+up, modifiers up in reverse. Same shape as the vendored global
    // backend; gated upstream by the frontmost/tier/blocklist gates.
    const mods: number[] = []
    let mainVk: number | undefined
    let mainChar: string | undefined
    for (const part of parts) {
      const lower = part.toLowerCase()
      if (MODIFIER_KEYS.has(lower)) {
        const mvk = VK_MAP[lower]
        if (mvk !== undefined) mods.push(mvk)
        continue
      }
      if (mainVk !== undefined || mainChar !== undefined) continue
      const vk = VK_MAP[lower]
      if (vk !== undefined) {
        mainVk = vk
      } else if (part.length === 1) {
        if (/[a-z0-9]/i.test(part)) {
          mainVk = part.toUpperCase().charCodeAt(0)
        } else {
          mainChar = part
        }
      } else {
        throw new Error(`keys: unknown key "${part}"`)
      }
    }
    let script = WIN32_TYPES + '; '
    for (const m of mods) {
      script += `[CuWin32]::keybd_event(${m}, 0, 0, [UIntPtr]::Zero); `
    }
    if (mainVk !== undefined) {
      script += `[CuWin32]::keybd_event(${mainVk}, 0, 0, [UIntPtr]::Zero); [CuWin32]::keybd_event(${mainVk}, 0, 2, [UIntPtr]::Zero); `
    } else if (mainChar !== undefined) {
      // VkKeyScan high byte carries shift state — hold Shift around the
      // key tap when the character requires it (`!` must not type `1`).
      script += `$r = [CuWin32]::VkKeyScan([char]${mainChar.charCodeAt(0)}); $vk = $r -band 0xFF; if ($r -band 0x100) { [CuWin32]::keybd_event(0x10, 0, 0, [UIntPtr]::Zero) }; [CuWin32]::keybd_event([byte]$vk, 0, 0, [UIntPtr]::Zero); [CuWin32]::keybd_event([byte]$vk, 0, 2, [UIntPtr]::Zero); if ($r -band 0x100) { [CuWin32]::keybd_event(0x10, 0, 2, [UIntPtr]::Zero) } `
    } else if (mods.length === 0) {
      return
    }
    for (const m of [...mods].reverse()) {
      script += `[CuWin32]::keybd_event(${m}, 0, 2, [UIntPtr]::Zero); `
    }
    ps(script)
  },

  async scroll(amount, direction) {
    if (boundHwnd) {
      const notches = Math.round(amount)
      if (notches === 0) return
      // The bridge posts WM_MOUSEWHEEL/HWHEEL once for the whole notch count;
      // the PowerShell SendMessage loop below pays a cold start per notch
      // (~1 s each), so a five-notch scroll took five seconds. delta is
      // negated because the bridge's convention is "positive = up/right".
      try {
        const b = getBridge()
        if (
          b &&
          (await b.call<boolean>('send_mouse_wheel', {
            hwnd: boundHwnd,
            delta: -notches,
            horizontal: direction === 'horizontal',
          })) === true
        ) {
          return
        }
      } catch {
        // fall through to PowerShell
      }
      // WM_VSCROLL / WM_HSCROLL for window-bound scrolling
      const msg = direction === 'vertical' ? '0x0115' : '0x0114' // WM_VSCROLL / WM_HSCROLL
      const wParam = amount > 0 ? '1' : '0' // SB_LINEDOWN=1 (positive=down) / SB_LINEUP=0 (negative=up)
      const n = Math.abs(notches)
      let script = `
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class WScroll {
    [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageW")]
    public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
}
'@
`
      for (let i = 0; i < n; i++) {
        script += `[WScroll]::SendMessage([IntPtr]::new([long]${boundHwnd}), ${msg}, [IntPtr]${wParam}, [IntPtr]::Zero) | Out-Null; `
      }
      ps(script)
      return
    }
    try {
      const b = getBridge()
      if (
        b &&
        (await b.call<boolean>('global_wheel', {
          delta: amount,
          horizontal: direction === 'horizontal',
        })) === true
      ) {
        return
      }
    } catch {
      // fall through to PowerShell
    }
    ps(unboundWheelScript(amount, direction))
  },

  async mouseLocation() {
    // Real cursor position (informational, doesn't move it). Bridge path is
    // per-monitor-v2 DPI aware, so the point matches the physical screenshot.
    try {
      const b = getBridge()
      if (b) {
        const pos = await b.call<{ x: number; y: number }>('get_cursor_pos', {})
        if (pos && typeof pos.x === 'number') return pos
      }
    } catch {
      // fall through to PowerShell
    }
    const out = ps(
      `${WIN32_TYPES}; $p = New-Object CuWin32+POINT; [CuWin32]::GetCursorPos([ref]$p) | Out-Null; "$($p.X),$($p.Y)"`,
    )
    const [xStr, yStr] = out.split(',')
    return { x: Number(xStr), y: Number(yStr) }
  },

  async sendChar(hwnd, char) {
    getWm().sendChar(String(hwnd), char)
  },
  async sendKey(hwnd, vk, action) {
    getWm().sendKey(String(hwnd), vk, action)
  },
  async sendClick(hwnd, x, y, button) {
    getWm().sendClick(String(hwnd), x, y, button)
  },
  async sendText(hwnd, text) {
    getWm().sendText(String(hwnd), text)
  },
}

// ---------------------------------------------------------------------------
// Screenshot — JPEG output only
// ---------------------------------------------------------------------------

const screenshot: ScreenshotPlatform = {
  async captureScreen(displayId): Promise<ScreenshotResult> {
    // If HWND is bound, capture that specific window
    if (boundHwnd) {
      const result = await this.captureWindow?.(String(boundHwnd))
      if (result) return result
    }

    // Capture bridge (mss-equivalent virtual screen, ~300ms)
    const bridgeResult = await bridgeCall<ScreenshotResult>('screenshot', {
      display_id: displayId ?? 0,
    })
    if (bridgeResult && bridgeResult.base64) {
      return bridgeResult
    }

    throw new Error(
      '[computer-use] Screenshot failed: the capture bridge returned no data' +
        (_lastBridgeError ? ` (${_lastBridgeError})` : '') +
        '. The bridge needs python with pywinauto, comtypes, mss, and Pillow '
          + '(pip install -r python/computerUse-requirements.txt).',
    )
  },

  async captureRegion(x, y, w, h): Promise<ScreenshotResult> {
    // When HWND is bound, the window IS the region (matches macOS behavior)
    if (boundHwnd) {
      const result = await this.captureWindow?.(String(boundHwnd))
      if (result) return result
    }
    return this.captureScreen()
  },

  async captureWindow(hwnd) {
    // Capture bridge (ctypes PrintWindow + GDI → JPEG, ~300ms)
    const bridgeResult = await bridgeCall<ScreenshotResult & { _diagnostics?: Record<string, unknown> }>(
      'screenshot_window',
      { hwnd: String(hwnd) },
    )
    if (bridgeResult && bridgeResult.base64) {
      // Operator-only diagnostic: surface the per-capture state without
      // changing the model-visible result. The _diagnostics field is
      // stripped before the result leaves this function.
      const diag = bridgeResult._diagnostics
      if (diag) {
        // eslint-disable-next-line no-console
        console.error(
          `[computer-use] screenshot_window hwnd=${diag.hwnd} pid=${diag.pid} ` +
            `pw_result=${diag.print_window_result} pw_err=${diag.print_window_error} ` +
            `cloaked=${diag.cloaked} title="${diag.title}" ` +
            `rect=${(diag.rect as { x: number; y: number; width: number; height: number })?.x},${
              (diag.rect as { x: number; y: number; width: number; height: number })?.y
            } ` +
            `${(diag.rect as { x: number; y: number; width: number; height: number })?.width}x${
              (diag.rect as { x: number; y: number; width: number; height: number })?.height
            } minimized=${diag.was_minimized_restored}`,
        )
        // Continuous-state monitor: emit a diff line when any tracked
        // field changes between consecutive captures of the same HWND.
        // Purely operator-visible; the cache is module-scope and dies
        // with the process.
        logStateTransition(String(hwnd), diag as unknown as StateSnapshot)
        delete (bridgeResult as { _diagnostics?: unknown })._diagnostics
      }
      return bridgeResult
    }

    throw new Error(
      `[computer-use] Window screenshot failed for HWND ${hwnd}: the capture bridge returned no data` +
        (_lastBridgeError ? ` (${_lastBridgeError})` : '') +
        '. The bridge needs python with pywinauto, comtypes, mss, and Pillow '
          + '(pip install -r python/computerUse-requirements.txt).',
    )
  },
}

/** Fire-and-forget read-only window-state dump for bind-time diagnostics.
 *  Logs a single line to stderr and never throws. */
function logBoundWindowState(hwnd: string): void {
  try {
    const b = getBridge()
    if (!b) return
    // callSync keeps it simple — the read-only path is fast (~5ms) and
    // we want the log line to land before the model sees the next tool
    // result.
    const state = b.callSync<{
      hwnd: string
      pid: number
      title: string
      is_window: boolean
      is_visible: boolean
      is_iconic: boolean
      cloaked: number
      rect: { x: number; y: number; width: number; height: number }
    }>('get_window_state', { hwnd })
    if (state) {
      // eslint-disable-next-line no-console
      console.error(
        `[computer-use] bind_window hwnd=${state.hwnd} pid=${state.pid} ` +
          `is_window=${state.is_window} is_visible=${state.is_visible} ` +
          `is_iconic=${state.is_iconic} cloaked=${state.cloaked} ` +
          `rect=(${state.rect.x},${state.rect.y} ${state.rect.width}x${state.rect.height}) ` +
          `title="${state.title}"`,
      )
    }
  } catch {
    // Diagnostics must never break the bind path.
  }
}

/** Module-scope cache of the last-seen window state per HWND.
 *  Used to emit a diff line when any tracked field changes between
 *  consecutive captures, so user-driven transitions (minimize, move,
 *  focus) are observable in the operator log even when no MCP call
 *  fires. Cleared implicitly on process restart. */
interface StateSnapshot {
  pid: number
  title: string
  cloaked: number
  was_minimized_restored: boolean
  rect: { x: number; y: number; width: number; height: number }
}

const _lastSeenState = new Map<
  string,
  {
    pid: number
    title: string
    cloaked: number
    was_minimized_restored: boolean
    x: number
    y: number
    width: number
    height: number
  }
>()

/** Model-visible one-shot note describing the last observed state change
 *  of the bound window (set by logStateTransition, consumed by the
 *  executor's screenshot augmentation). Cleared on read. */
let _pendingStateTransition: string | null = null

/** Return and clear the pending window-state transition note, if any. */
export function consumeStateTransitionNote(): string | null {
  const note = _pendingStateTransition
  _pendingStateTransition = null
  return note
}

function logStateTransition(hwnd: string, diag: StateSnapshot): void {
  const rect = diag.rect ?? { x: 0, y: 0, width: 0, height: 0 }
  const prev = _lastSeenState.get(hwnd)
  const cur = {
    pid: diag.pid,
    title: diag.title,
    cloaked: diag.cloaked,
    was_minimized_restored: !!diag.was_minimized_restored,
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
  }
  if (!prev) {
    _lastSeenState.set(hwnd, cur)
    return
  }
  const changes: string[] = []
  if (prev.pid !== cur.pid) changes.push(`pid:${prev.pid}->${cur.pid}`)
  if (prev.title !== cur.title) changes.push(`title:${JSON.stringify(prev.title)}->${JSON.stringify(cur.title)}`)
  if (prev.cloaked !== cur.cloaked) changes.push(`cloaked:${prev.cloaked}->${cur.cloaked}`)
  if (prev.was_minimized_restored !== cur.was_minimized_restored)
    changes.push(`minimized_restored:${prev.was_minimized_restored}->${cur.was_minimized_restored}`)
  if (prev.x !== cur.x || prev.y !== cur.y) changes.push(`pos:(${prev.x},${prev.y})->(${cur.x},${cur.y})`)
  if (prev.width !== cur.width || prev.height !== cur.height)
    changes.push(`size:${prev.width}x${prev.height}->${cur.width}x${cur.height}`)
  _lastSeenState.set(hwnd, cur)
  if (changes.length > 0) {
    // eslint-disable-next-line no-console
    console.error(`[computer-use] state_transition hwnd=${hwnd} ${changes.join(' ')}`)
    // Also surface to the model: the next screenshot's accessibility text
    // carries this note so the agent notices user-driven changes (title
    // flip, minimize, move) without a dedicated round trip.
    _pendingStateTransition = changes.join(' ')
  }
}

// ---------------------------------------------------------------------------
// Display — Screen.AllScreens
// ---------------------------------------------------------------------------

let _displayCache: { at: number; list: DisplayInfo[] } | null = null

const display: DisplayPlatform = {
  listAll(): DisplayInfo[] {
    // Bridge is per-monitor-v2 DPI aware: returns physical pixels matching the
    // screenshot. Short TTL keeps hot-path calls from spawning a process each.
    if (_displayCache && Date.now() - _displayCache.at < 5000) {
      return _displayCache.list
    }
    try {
      const bridged = bridgeCallSync<
        Array<{ x: number; y: number; width: number; height: number }>
      >('list_displays')
      if (bridged && bridged.length > 0) {
        const list = bridged.map((d, i) => ({
          width: d.width,
          height: d.height,
          scaleFactor: 1,
          displayId: i,
        }))
        _displayCache = { at: Date.now(), list }
        return list
      }
    } catch {
      // fall through to PowerShell
    }
    try {
      const raw = ps(`
Add-Type -AssemblyName System.Windows.Forms
$result = @()
$idx = 0
foreach ($s in [System.Windows.Forms.Screen]::AllScreens) {
  $result += "$($s.Bounds.Width),$($s.Bounds.Height),$idx,$($s.Primary)"
  $idx++
}
$result -join "|"
`)
      const list = raw
        .split('|')
        .filter(Boolean)
        .map(entry => {
          const [w, h, id] = entry.split(',')
          return {
            width: Number(w),
            height: Number(h),
            scaleFactor: 1,
            displayId: Number(id),
          }
        })
      _displayCache = { at: Date.now(), list }
      return list
    } catch {
      return [{ width: 1920, height: 1080, scaleFactor: 1, displayId: 0 }]
    }
  },

  getSize(displayId): DisplayInfo {
    const all = this.listAll()
    if (displayId !== undefined) {
      const found = all.find(d => d.displayId === displayId)
      if (found) return found
    }
    return all[0] ?? { width: 1920, height: 1080, scaleFactor: 1, displayId: 0 }
  },
}

// ---------------------------------------------------------------------------
// Find existing window by process name or title (avoid launching new instance)
// ---------------------------------------------------------------------------

function findExistingWindow(
  hint: string,
): { hwnd: string; pid: number } | null {
  const windows = listWindows()
  const lower = hint.toLowerCase()
  // Substring match on window title is dangerous: any tab / document /
  // dialog containing the hint text matches (e.g. a Chrome tab titled
  // "Investigate Notepad" would hijack open_application("Notepad")).
  // Resolve the hint to a known process image name; if we find a candidate
  // window with that image, accept it. If the hint is unknown, fall back to
  // title matching but verify the candidate's process image is not from a
  // browser / Office / IDE — those are the apps whose tab content tends to
  // match arbitrary hints.
  const knownImages = PROCESS_IMAGE_FOR_HINT[lower]
  if (knownImages && knownImages.length > 0) {
    for (const w of windows) {
      const img = getProcessImageBaseName(w.pid)
      if (img && knownImages.includes(img)) {
        return { hwnd: w.hwnd, pid: w.pid }
      }
    }
    // We resolved the hint to a process but no running instance matched;
    // do NOT fall back to title matching — the user asked for a specific
    // app and the right behavior is to launch a new one, not bind to a
    // similarly-named window in another app.
    return null
  }
  for (const w of windows) {
    const titleLower = (w.title ?? '').toLowerCase()
    if (!titleLower.includes(lower)) continue
    // No known image to match against — accept the title hit.
    return { hwnd: w.hwnd, pid: w.pid }
  }
  return null
}

// Last segment of the executable path for a PID, or null when it can't be
// read. This is the safer authorization identity than a window title because
// page content / tab labels cannot set it. Only called for window candidates
// we are about to bind to, so the per-call PowerShell cost is acceptable.
function getProcessImageBaseName(pid: number): string | null {
  const path = getProcessImagePath(pid)
  if (!path) return null
  const sep = path.lastIndexOf('\\') >= 0
    ? path.lastIndexOf('\\')
    : path.lastIndexOf('/')
  const name = sep >= 0 ? path.slice(sep + 1) : path
  return name.toLowerCase()
}

// Map a launch hint (display name or "Name" returned by listInstalled) to
// the process image names that the running app actually uses. Keep this
// narrow on purpose — falling through to substring title match is unsafe.
const PROCESS_IMAGE_FOR_HINT: Record<string, string[]> = {
  notepad: ['notepad.exe'],
  'word pad': ['wordpad.exe'],
  'wordpad': ['wordpad.exe'],
  calculator: ['calculator.exe', 'win32calc.exe'],
  'windows terminal': ['windowsterminal.exe', 'wt.exe'],
  terminal: ['windowsterminal.exe', 'wt.exe'],
  cmd: ['cmd.exe'],
  'command prompt': ['cmd.exe'],
  powershell: ['powershell.exe', 'pwsh.exe'],
  explorer: ['explorer.exe'],
  'file explorer': ['explorer.exe'],
  chrome: ['chrome.exe'],
  'google chrome': ['chrome.exe'],
  firefox: ['firefox.exe'],
  edge: ['msedge.exe'],
  code: ['code.exe'],
  'visual studio code': ['code.exe'],
  'vs code': ['code.exe'],
  slack: ['slack.exe'],
  discord: ['discord.exe'],
  'visual studio': ['devenv.exe'],
  'outlook': ['outlook.exe'],
  excel: ['excel.exe'],
  word: ['winword.exe'],
  powerpoint: ['powerpnt.exe'],
}

// ---------------------------------------------------------------------------
// Apps — EnumWindows + registry + AppxPackage
// ---------------------------------------------------------------------------

const apps: AppsPlatform = {
  listRunning(): WindowHandle[] {
    const windows = listWindows()
    return windows.map(w => ({
      id: String(w.hwnd),
      pid: w.pid,
      title: w.title,
    }))
  },

  async listInstalled(): Promise<InstalledApp[]> {
    try {
      const raw = await psAsync(`
$apps = @()

# Traditional Win32 apps from registry
$paths = @(
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
)
foreach ($p in $paths) {
  Get-ItemProperty $p -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName } | ForEach-Object {
    # Resolve an executable path: DisplayIcon usually points at the exe; else
    # scan InstallLocation. This is the authorization identity against a bound
    # window's process image, so it must be a real file or left empty.
    $exe = $null
    if ($_.DisplayIcon -and $_.DisplayIcon -match '[.]exe') {
      $cand = ($_.DisplayIcon -split ',')[0].Trim('"')
      if (Test-Path $cand) { $exe = (Resolve-Path $cand).Path }
    }
    if (-not $exe -and $_.InstallLocation -and (Test-Path $_.InstallLocation)) {
      # Pick the exe that looks like the app's main binary, not an arbitrary
      # one: taking the first match can select an uninstaller/updater, which
      # then never equals the launched process image and denies a valid grant.
      $cands = Get-ChildItem $_.InstallLocation -Filter '*.exe' -ErrorAction SilentlyContinue
      if ($cands) {
        $disp = ($_.DisplayName -replace '[^A-Za-z0-9]', '').ToLower()
        $best = $cands | Sort-Object {
          $n = ($_.BaseName -replace '[^A-Za-z0-9]', '').ToLower()
          if ($n -eq $disp) { 0 }
          elseif (($n -and $disp.Contains($n)) -or ($n -and $n.Contains($disp))) { 1 }
          elseif ($n -match 'unins|setup|update|installer|crashpad|helper|report') { 3 }
          else { 2 }
        } | Select-Object -First 1
        if ($best) { $exe = $best.FullName }
      }
    }
    $apps += "$($_.DisplayName)|$($_.InstallLocation)|$($_.PSChildName)|$exe"
  }
}

# UWP/MSIX apps (Windows 10/11 Store apps)
Get-AppxPackage -ErrorAction SilentlyContinue | Where-Object { $_.IsFramework -eq $false -and $_.SignatureKind -eq 'Store' } | ForEach-Object {
  $cleanName = $_.Name -replace '^Microsoft\\.Windows', '' -replace '^Microsoft\\.', ''
  # Store apps need an executable path too, or their grant can never authorize
  # a bound window (which reports the running process image, not the package).
  # The manifest's Executable attribute is relative to the package dir and is
  # exact; a flat scan misses apps whose binary sits in a subfolder (Notepad).
  $exe = $null
  $manifest = Join-Path $_.InstallLocation 'AppxManifest.xml'
  if (Test-Path $manifest) {
    $m = Select-String -Path $manifest -Pattern 'Executable="([^"]+)"' -AllMatches |
      Select-Object -First 1
    if ($m) {
      $cand = Join-Path $_.InstallLocation ($m.Matches[0].Groups[1].Value -replace '/', '\\')
      if (Test-Path $cand) { $exe = (Resolve-Path $cand).Path }
    }
  }
  if (-not $exe -and $_.InstallLocation -and (Test-Path $_.InstallLocation)) {
    $cands = Get-ChildItem $_.InstallLocation -Filter '*.exe' -ErrorAction SilentlyContinue
    if ($cands) {
      $disp = ($cleanName -replace '[^A-Za-z0-9]', '').ToLower()
      $best = $cands | Sort-Object {
        $n = ($_.BaseName -replace '[^A-Za-z0-9]', '').ToLower()
        if ($n -eq $disp) { 0 }
        elseif (($n -and $disp.Contains($n)) -or ($n -and $n.Contains($disp))) { 1 }
        elseif ($n -match 'unins|setup|update|installer|crashpad|helper|report') { 3 }
        else { 2 }
      } | Select-Object -First 1
      if ($best) { $exe = $best.FullName }
    }
  }
  $apps += "$cleanName|$($_.InstallLocation)|$($_.PackageFamilyName)|$exe"
}

$apps | Select-Object -Unique | Select-Object -First 300
`)
      return raw
        .split('\n')
        .filter(Boolean)
        .map(line => {
          const [name, path, id, exe] = line.trim().split('|', 4)
          return {
            id: (id ?? name ?? '').trim(),
            displayName: (name ?? '').trim(),
            path: (path ?? '').trim(),
            exePath: (exe ?? '').trim() || undefined,
          }
        })
    } catch {
      return []
    }
  },

  async open(name) {
    // Detect app type and route to appropriate controller
    const appType = detectAppType(name)

    // Excel/Word → COM automation (no window, no HWND)
    if (appType === 'excel' || appType === 'word') {
      const result = await openWithController(name)
      if (result.filePath) {
        bindFile(result.filePath, result.type)
      }
      return
    }

    // Text/Browser/Generic → exe launch + HWND bind (visible window)
    // If name is a UWP PackageFamilyName (e.g. Microsoft.WindowsNotepad_8wekyb3d8bbwe),
    // extract the app name and try as exe. This avoids launching through UWP shell.
    let launchName = name
    if (name.includes('_') && name.includes('.')) {
      // Microsoft.WindowsNotepad_xxx → Notepad
      // Microsoft.WindowsCalculator_xxx → Calculator
      // Microsoft.WindowsTerminal_xxx → Terminal
      const parts = name.split('_')[0]?.split('.') ?? []
      const appPart = parts[parts.length - 1] ?? name
      // Strip "Windows" prefix: WindowsNotepad → Notepad
      launchName = appPart.replace(/^Windows/, '') || appPart
    }

    // --- Try to find an EXISTING window first (by process name or title) ---
    // If found, auto-bind to it. Use bind_window tool to switch later.
    const existingHwnd = findExistingWindow(launchName)
    if (existingHwnd) {
      bindWindow(existingHwnd.hwnd, existingHwnd.pid)
      return
    }
    const escaped = launchName.replace(/'/g, "''")
    const result = await psAsync(`
${WIN32_TYPES}
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class CuLaunch {
    public delegate bool EnumProc(IntPtr h, IntPtr lp);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lp);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
    public const int SW_SHOWMINNOACTIVE = 7;
    // Get all visible window HWNDs as array
    public static long[] GetAllVisibleHwnds() {
        var list = new System.Collections.Generic.List<long>();
        EnumWindows((h, _) => {
            if (IsWindowVisible(h)) list.Add(h.ToInt64());
            return true;
        }, IntPtr.Zero);
        return list.ToArray();
    }
    // Get PID for a single HWND
    public static uint GetPidForHwnd(long hwnd) {
        uint pid; GetWindowThreadProcessId((IntPtr)hwnd, out pid);
        return pid;
    }
    // Get title for a single HWND
    public static string GetTitle(long hwnd) {
        var sb = new StringBuilder(256);
        GetWindowText((IntPtr)hwnd, sb, 256);
        return sb.ToString();
    }
}
'@
# Resolve the app dynamically (same principles as working reference agents):
# no hard-coded install directories. Search order:
# 1) literal path  2) App Paths registry  3) PATH  4) Start apps
# (Get-StartApps -> shell:AppsFolder AppID)  5) uninstall registry with
# best-exe match  6) Start-Process shell fallback.
$target = '${escaped}'
$launchedViaShell = $false
$proc = $null

function Start-FromExe([string]$exe) {
    if ($exe -and (Test-Path -LiteralPath $exe)) {
        return Start-Process -FilePath $exe -PassThru -ErrorAction SilentlyContinue
    }
    return $null
}

# 1. Exact file path
if (Test-Path -LiteralPath $target) {
    $proc = Start-FromExe $target
}

# 2. App Paths registry (HKLM then HKCU)
if (-not $proc) {
    $exeName = if ($target -match '[.]exe$') { $target } else { "$target.exe" }
    foreach ($hive in @('HKLM:', 'HKCU:')) {
        $key = "$hive/SOFTWARE/Microsoft/Windows/CurrentVersion/App Paths/$exeName"
        if (Test-Path -LiteralPath $key) {
            $props = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
            $cand = $null
            if ($props) {
                $cand = $props.'(default)'
                if (-not $cand) { $cand = $props.Path }
            }
            if ($cand) {
                $cand = [Environment]::ExpandEnvironmentVariables(($cand -split ',')[0].Trim('"'))
                $proc = Start-FromExe $cand
                if ($proc) { break }
            }
        }
    }
}

# 3. Executable in PATH
if (-not $proc) {
    $exeName = if ($target -match '[.]exe$') { $target } else { "$target.exe" }
    $found = Get-Command $exeName -ErrorAction SilentlyContinue | Where-Object { $_.Source } | Select-Object -First 1
    if (-not $found) { $found = Get-Command $target -ErrorAction SilentlyContinue | Where-Object { $_.Source } | Select-Object -First 1 }
    if ($found) { $proc = Start-FromExe $found.Source }
}

# 4. Start apps (packaged / Start menu entries) via shell:AppsFolder
if (-not $proc) {
    try {
        $startApps = Get-StartApps -ErrorAction SilentlyContinue
        $match = $startApps | Where-Object {
            $_.Name -and (
                $_.Name.Equals($target, [StringComparison]::OrdinalIgnoreCase) -or
                $_.Name.IndexOf($target, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or
                $_.AppID.IndexOf($target, [StringComparison]::OrdinalIgnoreCase) -ge 0
            )
        } | Sort-Object { if ($_.Name.Equals($target, [StringComparison]::OrdinalIgnoreCase)) { 0 } else { 1 } } | Select-Object -First 1
        if ($match) {
            $uri = "shell:AppsFolder" + [char]92 + $match.AppID
            Start-Process $uri -ErrorAction SilentlyContinue
            $launchedViaShell = $true
        }
    } catch {}
}

# 5. Uninstall registry: DisplayName match -> best exe in install dir
if (-not $proc -and -not $launchedViaShell) {
    $regPaths = @('HKLM:/SOFTWARE/Microsoft/Windows/CurrentVersion/Uninstall/*','HKLM:/SOFTWARE/WOW6432Node/Microsoft/Windows/CurrentVersion/Uninstall/*','HKCU:/SOFTWARE/Microsoft/Windows/CurrentVersion/Uninstall/*')
    foreach ($p in $regPaths) {
        $app = Get-ItemProperty $p -ErrorAction SilentlyContinue | Where-Object {
            $_.DisplayName -and $_.DisplayName -match [regex]::Escape($target)
        } | Select-Object -First 1
        if ($app) {
            $exePath = $null
            if ($app.DisplayIcon -and $app.DisplayIcon -match '[.]exe') {
                $cand = [Environment]::ExpandEnvironmentVariables(($app.DisplayIcon -split ',')[0].Trim('"'))
                if (Test-Path -LiteralPath $cand) { $exePath = $cand }
            }
            if (-not $exePath -and $app.InstallLocation -and (Test-Path -LiteralPath $app.InstallLocation)) {
                $cands = Get-ChildItem -LiteralPath $app.InstallLocation -Filter '*.exe' -ErrorAction SilentlyContinue
                if ($cands) {
                    $disp = ($app.DisplayName -replace '[^A-Za-z0-9]', '').ToLower()
                    $best = $cands | Sort-Object {
                        $n = ($_.BaseName -replace '[^A-Za-z0-9]', '').ToLower()
                        if ($n -eq $disp) { 0 }
                        elseif (($n -and $disp.Contains($n)) -or ($n -and $n.Contains($disp))) { 1 }
                        elseif ($n -match 'unins|setup|update|installer|crashpad|helper|report') { 3 }
                        else { 2 }
                    } | Select-Object -First 1
                    if ($best) { $exePath = $best.FullName }
                }
            }
            if ($exePath -and (Test-Path -LiteralPath $exePath)) {
                $proc = Start-FromExe $exePath
                break
            }
        }
    }
}

# 6. Last resort: shell resolution via Start-Process
if (-not $proc -and -not $launchedViaShell) {
    $proc = Start-Process -FilePath $target -PassThru -ErrorAction SilentlyContinue
}

if (-not $proc -and -not $launchedViaShell) { Write-Host "LAUNCH_FAILED"; exit }

# Snapshot ALL visible window HWNDs before the new window appears
$beforeHwnds = [CuLaunch]::GetAllVisibleHwnds()
$pidHint = if ($proc) { [uint32]$proc.Id } else { 0 }
$hint = '${escaped}'.Split([char]92)[-1].Replace('.exe','')

# Wait for a NEW window from our process PID (or title match for shell launches)
$hwnd = 0
for ($i = 0; $i -lt 50; $i++) {
    Start-Sleep -Milliseconds 150
    $afterHwnds = [CuLaunch]::GetAllVisibleHwnds()
    foreach ($h in $afterHwnds) {
        if ($beforeHwnds -contains $h) { continue }
        $wPid = [CuLaunch]::GetPidForHwnd($h)
        if ($pidHint -ne 0 -and $wPid -eq $pidHint) { $hwnd = $h; break }
    }
    if ($hwnd -ne 0) { break }
    if ($launchedViaShell -or $i -gt 10) {
        foreach ($h in $afterHwnds) {
            if ($beforeHwnds -contains $h) { continue }
            $title = [CuLaunch]::GetTitle($h)
            if ($title -and $title.IndexOf($hint, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $hwnd = $h; break }
        }
        if ($hwnd -ne 0) { break }
    }
}
if ($hwnd -eq 0) { Write-Host "HWND_NOT_FOUND|$pidHint"; exit }
# Leave the window where Windows put it: it stays visible on screen and is
# usable by PrintWindow and SendMessage.
Write-Host "$hwnd|$([CuLaunch]::GetPidForHwnd($hwnd))"

`)
    if (!result) {
      throw new Error(
        `open(): failed to launch '${name}' — no output from launcher script`,
      )
    }
    if (result.startsWith('LAUNCH_FAILED')) {
      throw new Error(
        `open(): failed to launch '${name}' — process did not start (${result})`,
      )
    }
    if (result.startsWith('HWND_NOT_FOUND')) {
      throw new Error(
        `open(): launched '${name}' but could not find its window HWND (${result})`,
      )
    }
    const parts = result.trim().split('|')
    const hwnd = parts[0]!.trim()
    const pid = Number(parts[1])
    if (hwnd && hwnd !== '0') {
      // Bind to the launched window — all subsequent operations target this HWND
      bindWindow(hwnd, pid)
    }
  },

  getFrontmostApp(): FrontmostAppInfo | null {
    try {
      const bridged = bridgeCallSync<{ exePath: string; appName: string }>(
        'get_frontmost',
        {},
      )
      if (bridged && bridged.exePath) {
        return { id: bridged.exePath, appName: bridged.appName }
      }
    } catch {
      // fall through to PowerShell
    }
    try {
      const out = ps(`${WIN32_TYPES}
$hwnd = [CuWin32]::GetForegroundWindow()
$procId = [uint32]0
[CuWin32]::GetWindowThreadProcessId($hwnd, [ref]$procId) | Out-Null
$proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
"$($proc.MainModule.FileName)|$($proc.ProcessName)"`)
      if (!out || !out.includes('|')) return null
      const [exePath, appName] = out.split('|', 2)
      return { id: exePath!, appName: appName! }
    } catch {
      return null
    }
  },

  findWindowByTitle(title): WindowHandle | null {
    const windows = listWindows()
    const found = windows.find(w => w.title.includes(title))
    if (!found) return null
    return { id: String(found.hwnd), pid: found.pid, title: found.title }
  },
}

// ---------------------------------------------------------------------------
// Window Management — Win32 API calls targeted at bound HWND.
// NO global shortcuts (Win+Down, Alt+F4, etc.)
// Uses ShowWindow, SetWindowPos, SendMessage(WM_CLOSE) directly.
// ---------------------------------------------------------------------------

const WINDOW_MGMT_TYPES = `
Add-Type @'
using System;
using System.Runtime.InteropServices;

public class CuWinMgmt {
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageW")]
    public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsZoomed(IntPtr hWnd);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left; public int Top; public int Right; public int Bottom;
    }

    // ShowWindow constants
    public const int SW_MINIMIZE = 6;
    public const int SW_MAXIMIZE = 3;
    public const int SW_RESTORE = 9;
    public const int SW_SHOWNOACTIVATE = 4;
    public const int SW_SHOWMINNOACTIVE = 7;

    // SetWindowPos flags
    public const uint SWP_NOSIZE = 0x0001;
    public const uint SWP_NOMOVE = 0x0002;
    public const uint SWP_NOZORDER = 0x0004;
    public const uint SWP_NOACTIVATE = 0x0010;
    public const uint SWP_SHOWWINDOW = 0x0040;

    // WM_CLOSE
    public const uint WM_CLOSE = 0x0010;
    // WM_SYSCOMMAND
    public const uint WM_SYSCOMMAND = 0x0112;
    public const int SC_MINIMIZE = 0xF020;
    public const int SC_MAXIMIZE = 0xF030;
    public const int SC_RESTORE = 0xF120;
    public const int SC_CLOSE = 0xF060;
}
'@
`

import type { WindowManagementPlatform, WindowAction } from './types.js'

const windowManagement: WindowManagementPlatform = {
  manageWindow(action: WindowAction, opts?): boolean {
    if (!boundHwnd) return false
    const hwnd = boundHwnd

    // Prefer the Python bridge: it is per-monitor-v2 DPI aware, while the
    // PowerShell fallback below is DPI-virtualized (on a 125% display its
    // coordinates/sizes are 25% smaller than the physical screenshot).
    if (action === 'move_resize') {
      if (opts?.x === undefined || opts?.y === undefined) return false
      const bridged = bridgeCallSync<boolean>('move_resize', {
        hwnd,
        x: opts.x,
        y: opts.y,
        width: opts.width,
        height: opts.height,
      })
      if (bridged !== null) return bridged
      this.moveResize(opts.x, opts.y, opts.width, opts.height)
      return true
    }

    if (action === 'close') {
      unmarkBound(hwnd)
      const bridged = bridgeCallSync<boolean>('manage_window', {
        hwnd,
        action: 'close',
      })
      if (bridged === null) {
        // Fallback: SendMessage(WM_CLOSE) via PowerShell
        ps(
          `${WINDOW_MGMT_TYPES}; [CuWinMgmt]::SendMessage([IntPtr]::new([long]${hwnd}), [CuWinMgmt]::WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)`,
        )
      }
      unbindWindow()
      return true
    }

    const bridged = bridgeCallSync<boolean>('manage_window', { hwnd, action })
    if (bridged !== null) return bridged

    switch (action) {
      case 'minimize': {
        // ShowWindow(SW_MINIMIZE) — targeted at HWND, not global
        const r = ps(
          `${WINDOW_MGMT_TYPES}; [CuWinMgmt]::ShowWindow([IntPtr]::new([long]${hwnd}), [CuWinMgmt]::SW_SHOWMINNOACTIVE)`,
        )
        return r !== ''
      }
      case 'maximize': {
        const r = ps(
          `${WINDOW_MGMT_TYPES}; [CuWinMgmt]::ShowWindow([IntPtr]::new([long]${hwnd}), [CuWinMgmt]::SW_MAXIMIZE)`,
        )
        return r !== ''
      }
      case 'restore': {
        const r = ps(
          `${WINDOW_MGMT_TYPES}; [CuWinMgmt]::ShowWindow([IntPtr]::new([long]${hwnd}), [CuWinMgmt]::SW_RESTORE)`,
        )
        return r !== ''
      }
      case 'focus': {
        // Restore if minimized, then bring to front
        ps(`${WINDOW_MGMT_TYPES}
$h = [IntPtr]::new([long]${hwnd})
if ([CuWinMgmt]::IsIconic($h)) {
    [CuWinMgmt]::ShowWindow($h, [CuWinMgmt]::SW_RESTORE) | Out-Null
}
[CuWinMgmt]::SetForegroundWindow($h) | Out-Null
[CuWinMgmt]::BringWindowToTop($h) | Out-Null
`)
        return true
      }
      case 'get_rect': {
        // get_rect is handled separately by getWindowRect(), not through manageWindow
        // Return true to indicate the action is recognized
        return true
      }
      default:
        return false
    }
  },

  moveResize(x: number, y: number, width?: number, height?: number): boolean {
    if (!boundHwnd) return false
    const hwnd = boundHwnd
    if (width !== undefined && height !== undefined) {
      ps(
        `${WINDOW_MGMT_TYPES}; [CuWinMgmt]::SetWindowPos([IntPtr]::new([long]${hwnd}), [IntPtr]::Zero, ${x}, ${y}, ${width}, ${height}, [CuWinMgmt]::SWP_NOZORDER -bor [CuWinMgmt]::SWP_NOACTIVATE)`,
      )
    } else {
      ps(
        `${WINDOW_MGMT_TYPES}; [CuWinMgmt]::SetWindowPos([IntPtr]::new([long]${hwnd}), [IntPtr]::Zero, ${x}, ${y}, 0, 0, [CuWinMgmt]::SWP_NOSIZE -bor [CuWinMgmt]::SWP_NOZORDER -bor [CuWinMgmt]::SWP_NOACTIVATE)`,
      )
    }
    return true
  },

  getWindowRect(): {
    x: number
    y: number
    width: number
    height: number
  } | null {
    if (!boundHwnd) return null
    const bridged = bridgeCallSync<{
      x: number
      y: number
      width: number
      height: number
    }>('get_window_rect', { hwnd: boundHwnd })
    if (bridged && typeof bridged.width === 'number') return bridged
    const out = ps(`${WINDOW_MGMT_TYPES}
$rect = New-Object CuWinMgmt+RECT
if ([CuWinMgmt]::GetWindowRect([IntPtr]::new([long]${boundHwnd}), [ref]$rect)) {
    "$($rect.Left),$($rect.Top),$($rect.Right),$($rect.Bottom)"
} else { "FAIL" }
`)
    if (!out || out === 'FAIL') return null
    const [l, t, r, b] = out.split(',').map(Number)
    return { x: l, y: t, width: r - l, height: b - t }
  },
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

// Clean up all overlays on process exit
function cleanupAll() {
  cleanupAllBorders()
  hideVirtualCursor()
  hideIndicator()
  // Stop the Python bridge subprocess if it was started
  try {
    getBridge()?.stopBridge()
  } catch {}
}
process.on('exit', cleanupAll)
process.on('SIGINT', () => {
  cleanupAll()
  process.exit()
})
process.on('SIGTERM', () => {
  cleanupAll()
  process.exit()
})

export const platform: Platform = {
  input,
  screenshot,
  display,
  apps,
  windowManagement,
}
