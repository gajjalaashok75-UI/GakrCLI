/**
 * Virtual Cursor — visible overlay cursor for the bound window.
 *
 * Follows the reference implementations (freefall drop pointer + DeskDive
 * pointer/caret/click-ring, glass-glow palette):
 * - Pointer shape snaps to each target (no easing delay)
 * - Text style (I-beam caret) while typing into the bound window
 * - Click ring flashes on click actions
 * - Is click-through (WS_EX_TRANSPARENT) — doesn't intercept real mouse
 * - Tracks the bound window position via the window rect
 * - Disappears when the window is unbound
 */

import { bunSpawn } from '../bunCompat.js'

import * as fs from 'fs'
import * as path from 'path'
import { validateHwnd, getTmpDir } from './shared.js'

export type VirtualCursorStyle = 'pointer' | 'text'

let cursorProc: ReturnType<typeof bunSpawn> | null = null
let cursorStopFile: string | null = null
let cursorScriptFile: string | null = null

// Last virtual-cursor position in bound-window screenshot coordinates.
let virtualX = 0
let virtualY = 0
let virtualStyle: VirtualCursorStyle = 'pointer'
let posSeq = 0

function buildCursorScript(hwnd: string, stopFile: string): string {
  const stopFileEscaped = stopFile.replace(/\\/g, '\\\\')
  return `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;

public class VCursor {
    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern int GetWindowLong(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hAfter, int X, int Y, int cx, int cy, uint f);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr h, out RECT r);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int L, T, R, B; }

    public const int GWL_EXSTYLE = -20;
    public const int WS_EX_LAYERED = 0x80000;
    public const int WS_EX_TRANSPARENT = 0x20;
    public const int WS_EX_TOOLWINDOW = 0x80;
    public const int WS_EX_NOACTIVATE = 0x08000000;
    public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    public const uint SWP_NOACTIVATE = 0x0010;
    public const uint SWP_SHOWWINDOW = 0x0040;
    public const uint SWP_NOSIZE = 0x0001;

    public static void MakeOverlay(IntPtr h) {
        int ex = GetWindowLong(h, GWL_EXSTYLE);
        ex |= WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
        SetWindowLong(h, GWL_EXSTYLE, ex);
    }
}
'@

$targetHwnd = [IntPtr]::new([long]${hwnd})
$stopFile = '${stopFileEscaped}'
$posFile = $stopFile + '.pos'

# Canvas 48x48, hotspot (cursor point) at (15,15)
$canvas = 48
$hot = 15

$canopy  = [System.Drawing.Color]::FromArgb(255, 98, 51)    # #FF6233 freefall pointer
$glass   = [System.Drawing.Color]::FromArgb(125, 211, 252)  # #7DD3FC DeskDive glass glow
$coal    = [System.Drawing.Color]::FromArgb(32, 34, 38)     # #202226 DeskDive outline
$white   = [System.Drawing.Color]::White
$magenta = [System.Drawing.Color]::Magenta

$cursor = New-Object System.Windows.Forms.Form
$cursor.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$cursor.ShowInTaskbar = $false
$cursor.TopMost = $true
$cursor.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
$cursor.Size = New-Object System.Drawing.Size($canvas, $canvas)
$cursor.Location = New-Object System.Drawing.Point(-32000, -32000)
$cursor.BackColor = $magenta
$cursor.TransparencyKey = $magenta

$bmp = New-Object System.Drawing.Bitmap($canvas, $canvas)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias

# Freefall drop pointer: tip at hotspot, circle r=9 centred (28,28)
$pointer = New-Object System.Drawing.Drawing2D.GraphicsPath
$pointer.AddLine(15.0, 15.0, 30.43, 19.34)
$pointer.AddArc(19.0, 19.0, 18.0, 18.0, -74.3, 238.6)
$pointer.AddLine(19.34, 30.43, 15.0, 15.0)
$pointer.CloseFigure()

$canopyBrush = New-Object System.Drawing.SolidBrush($canopy)
$whitePen = New-Object System.Drawing.Pen($white, 1.6)
$coalPen  = New-Object System.Drawing.Pen($coal, 2.2)
$glassPen = New-Object System.Drawing.Pen($glass, 2.0)

$script:style = 'pointer'
$script:clickFrames = 0

function Draw-Frame {
    $g.Clear($magenta)
    if ($script:style -eq 'text') {
        # I-beam caret at hotspot
        $g.DrawLine($coalPen, $hot, 5, $hot, 25)
        $g.DrawLine($coalPen, 10, 5, 20, 5)
        $g.DrawLine($coalPen, 10, 25, 20, 25)
        $g.DrawLine($glassPen, $hot, 5, $hot, 25)
        $g.DrawLine($glassPen, 10, 5, 20, 5)
        $g.DrawLine($glassPen, 10, 25, 20, 25)
    } else {
        $g.FillPath($canopyBrush, $pointer)
        $g.DrawPath($coalPen, $pointer)
        $g.DrawPath($whitePen, $pointer)
    }
    if ($script:clickFrames -gt 0) {
        $t = 1.0 - ($script:clickFrames / 10.0)
        $r = 4.0 + 14.0 * $t
        $g.DrawEllipse($coalPen, $hot - $r, $hot - $r, 2 * $r, 2 * $r)
        $g.DrawEllipse($glassPen, $hot - $r, $hot - $r, 2 * $r, 2 * $r)
    }
    $cursor.BackgroundImage = $bmp
    $cursor.Invalidate()
    $cursor.Update()
    $cursor.Refresh()
}

Draw-Frame
$cursor.BackgroundImage = $bmp
$cursor.Show()
[VCursor]::MakeOverlay($cursor.Handle)

$script:lastData = ''
$script:curX = -32000.0
$script:curY = -32000.0
$script:targetX = -32000.0
$script:targetY = -32000.0
$script:hasTarget = $false

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 16  # ~60fps

$timer.Add_Tick({
    if (-not [VCursor]::IsWindow($targetHwnd)) {
        $timer.Stop(); $cursor.Close()
        [System.Windows.Forms.Application]::ExitThread()
        return
    }
    if (Test-Path $stopFile) {
        $timer.Stop(); $cursor.Close()
        try { Remove-Item $stopFile -ErrorAction SilentlyContinue } catch {}
        try { Remove-Item $posFile -ErrorAction SilentlyContinue } catch {}
        [System.Windows.Forms.Application]::ExitThread()
        return
    }

    $dirty = $false
    if (Test-Path $posFile) {
        try {
            $data = [System.IO.File]::ReadAllText($posFile)
            if ($data -and $data -ne $script:lastData) {
                $script:lastData = $data
                $parts = $data.Trim().Split(',')
                if ($parts.Length -ge 5) {
                    $nx = [double]$parts[1]
                    $ny = [double]$parts[2]
                    $ev = $parts[3]
                    $st = $parts[4]
                    if ($st -ne $script:style -and ($st -eq 'text' -or $st -eq 'pointer')) {
                        $script:style = $st
                        $dirty = $true
                    }
                    if (-not $script:hasTarget) {
                        # First position after bind: snap, do not fly in from origin.
                        $script:curX = $nx; $script:curY = $ny
                        $script:targetX = $nx; $script:targetY = $ny
                        $script:hasTarget = $true
                        $dirty = $true
                    } else {
                        $script:targetX = $nx; $script:targetY = $ny
                    }
                    if ($ev -eq 'click') { $script:clickFrames = 10; $dirty = $true }
                }
            }
        } catch {}
    }

    # Smooth real-time motion toward the target.
    if ($script:hasTarget) {
        $dx = $script:targetX - $script:curX
        $dy = $script:targetY - $script:curY
        if ([Math]::Abs($dx) -gt 0.5 -or [Math]::Abs($dy) -gt 0.5) {
            $script:curX = $script:targetX
            $script:curY = $script:targetY
            $dirty = $true
        } elseif ($dx -ne 0 -or $dy -ne 0) {
            $script:curX = $script:targetX
            $script:curY = $script:targetY
            $dirty = $true
        }
    }
    if ($script:clickFrames -gt 0) {
        $script:clickFrames--
        $dirty = $true
    }
    if ($dirty) { Draw-Frame }

    if ($script:hasTarget) {
        $wr = New-Object VCursor+RECT
        [VCursor]::GetWindowRect($targetHwnd, [ref]$wr) | Out-Null
        $screenX = $wr.L + [int][Math]::Round($script:curX) - $hot
        $screenY = $wr.T + [int][Math]::Round($script:curY) - $hot
        [VCursor]::SetWindowPos($cursor.Handle, [VCursor]::HWND_TOPMOST,
            $screenX, $screenY, 0, 0,
            [VCursor]::SWP_NOSIZE -bor [VCursor]::SWP_NOACTIVATE -bor [VCursor]::SWP_SHOWWINDOW) | Out-Null
    }
    $cursor.Visible = $true
})

$timer.Start()
[System.Windows.Forms.Application]::Run()
`
}

/**
 * Start the virtual cursor overlay for a bound window.
 */
export function showVirtualCursor(hwnd: string): boolean {
  hwnd = validateHwnd(hwnd)
  hideVirtualCursor()
  virtualX = 0
  virtualY = 0
  virtualStyle = 'pointer'
  try {
    const tmpDir = getTmpDir()
    const ts = Date.now()
    const stopFile = path.join(tmpDir, `cu_vcursor_stop_${ts}`)
    const scriptFile = path.join(tmpDir, `cu_vcursor_${ts}.ps1`)
    const script = buildCursorScript(hwnd, stopFile)
    fs.writeFileSync(scriptFile, script, 'utf-8')

    cursorProc = bunSpawn(
      [
        'powershell',
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptFile,
      ],
      { stdout: 'ignore', stderr: 'ignore' },
    )
    cursorStopFile = stopFile
    cursorScriptFile = scriptFile
    return true
  } catch {
    return false
  }
}

function writePosition(isClick: boolean): void {
  if (!cursorStopFile) return
  const posFile = cursorStopFile + '.pos'
  try {
    posSeq++
    const ev = isClick ? 'click' : ''
    const data = `${posSeq},${virtualX},${virtualY},${ev},${virtualStyle}`
    fs.writeFileSync(posFile, data, 'utf-8')
  } catch {}
}

/**
 * Move the virtual cursor to client-area coordinates.
 */
export function moveVirtualCursor(
  x: number,
  y: number,
  isClick: boolean = false,
  style: VirtualCursorStyle = 'pointer',
): void {
  // Track the position even before the overlay finishes starting so
  // cursor_position and mouse-down reflect it immediately.
  virtualX = Math.round(x)
  virtualY = Math.round(y)
  virtualStyle = style
  writePosition(isClick)
}

/**
 * Change the cursor style without moving it (e.g. I-beam while typing).
 */
export function setVirtualCursorStyle(style: VirtualCursorStyle): void {
  if (style === virtualStyle) return
  virtualStyle = style
  writePosition(false)
}

/**
 * Last virtual-cursor position in bound-window screenshot coordinates.
 */
export function getVirtualCursorPosition(): { x: number; y: number } {
  return { x: virtualX, y: virtualY }
}

/**
 * Hide and destroy the virtual cursor.
 */
export function hideVirtualCursor(): void {
  if (cursorStopFile) {
    try {
      fs.writeFileSync(cursorStopFile, 'STOP', 'utf-8')
    } catch {}
    // Kill immediately so a re-bind doesn't leave a ghost overlay.
    try {
      cursorProc?.kill()
    } catch {}
    try {
      if (cursorScriptFile) fs.unlinkSync(cursorScriptFile)
    } catch {}
    try {
      if (cursorStopFile) fs.unlinkSync(cursorStopFile)
    } catch {}
  }
  cursorProc = null
  cursorStopFile = null
  cursorScriptFile = null
}

/**
 * Check if virtual cursor is active.
 */
export function isVirtualCursorActive(): boolean {
  return cursorProc !== null
}
