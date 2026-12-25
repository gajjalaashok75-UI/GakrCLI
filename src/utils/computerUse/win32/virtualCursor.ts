/**
 * Virtual Cursor — visible overlay cursor for the bound window.
 *
 * Rendered in the Cyber Blade design language: cyan->blue gradient
 * arrow over a dark blue core, soft cyan glow halo and offset shadow.
 * The window is WPF AllowsTransparency, so per-pixel alpha composites
 * correctly (the previous WinForms + UpdateLayeredWindow pipeline kept
 * falling back to an opaque black surface on 64-bit PowerShell).
 * - Smooth travel between positions (no teleport / disappear-reappear)
 * - Text style (I-beam caret) while typing into the bound window
 * - Click ring flashes on click actions
 * - Click-through (WS_EX_TRANSPARENT) — doesn't intercept real mouse
 * - Tracks the bound window position via the window rect
 * - Disappears when the window is unbound
 */

import { bunSpawn } from '../bunCompat.js'

import * as fs from 'fs'
import * as path from 'path'
import { validateHwnd, getTmpDir, runPs } from './shared.js'

export type VirtualCursorStyle = 'pointer' | 'text'

let cursorProc: ReturnType<typeof bunSpawn> | null = null
let cursorStopFile: string | null = null
let cursorScriptFile: string | null = null

// Last virtual-cursor position in bound-window screenshot coordinates.
let virtualX = 0
let virtualY = 0
let virtualStyle: VirtualCursorStyle = 'pointer'
let posSeq = 0

function buildCursorScript(
  hwnd: string,
  stopFile: string,
  ownerPid: number,
): string {
  const stopFileEscaped = stopFile.replace(/\\/g, '\\\\')
  return `
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Drawing, System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;

public class VCursor {
    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll", SetLastError = true, EntryPoint = "GetWindowLongPtrW")]
    public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", SetLastError = true, EntryPoint = "SetWindowLongPtrW")]
    public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr h, out RECT r);

    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);

    [DllImport("kernel32.dll")]
    public static extern IntPtr OpenProcess(int access, bool inherit, int pid);

    [DllImport("kernel32.dll")]
    public static extern bool CloseHandle(IntPtr h);

    public static bool IsOwnerAlive(int pid) {
        IntPtr h = IntPtr.Zero;
        try {
            h = OpenProcess(0x0400, false, pid); // PROCESS_QUERY_INFORMATION
            return h != IntPtr.Zero;
        } finally { CloseHandle(h); }
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int L, T, R, B; }

    public const int GWL_EXSTYLE = -20;
    public const int WS_EX_LAYERED = 0x80000;
    public const int WS_EX_TRANSPARENT = 0x20;
    public const int WS_EX_TOOLWINDOW = 0x80;
    public const int WS_EX_NOACTIVATE = 0x08000000;

    public static void MakeClickThrough(IntPtr h) {
        long ex = GetWindowLongPtr(h, GWL_EXSTYLE).ToInt64();
        ex |= WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
        SetWindowLongPtr(h, GWL_EXSTYLE, (IntPtr)ex);
    }

    // Position in PHYSICAL pixels. WPF Left/Top are in DIPs, which are
    // scaled by the monitor DPI (1.25x, 1.5x, ...) — on scaled displays the
    // cursor overlay drifted from the click point by that factor. SetWindowPos
    // takes physical pixels, matching GetWindowRect and screenshot coords.
    public static void Place(IntPtr h, int x, int y) {
        const uint SWP_NOSIZE = 0x0001;
        const uint SWP_NOACTIVATE = 0x0010;
        const uint SWP_NOZORDER = 0x0004;
        SetWindowPos(h, IntPtr.Zero, x, y, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER);
    }
}
'@

$targetHwnd = [IntPtr]::new([long]${hwnd})
$stopFile = '${stopFileEscaped}'
$posFile = $stopFile + '.pos'
$ownerPid = ${ownerPid}

# Watchdog: if the host process dies, this overlay would otherwise linger
# on screen forever as a frozen ghost cursor (the "several cursors" bug).
# Checked every 125th tick (~2s).
$script:tickCount = 0

# Neon "quantum dot" palette on a 48x48 canvas: slightly smaller than the
# old 64px Cyber Blade cursor and recolored lime->teal per the UI refresh.
$canvas = 48

$shadowC = [System.Drawing.Color]::FromArgb(56, 0, 0, 0)        # 0.22 black shadow
$glowA   = [System.Drawing.Color]::FromArgb(46, 25, 240, 255)   # 0.18 cyan halo (#19F0FF)
$glowB   = [System.Drawing.Color]::FromArgb(77, 25, 240, 255)   # 0.30 cyan glow (#19F0FF)
$coreC   = [System.Drawing.Color]::FromArgb(255, 2, 11, 31)     # dark blue core (#020B1F)
$ringC   = [System.Drawing.Color]::FromArgb(255, 25, 240, 255) # ring cyan (#19F0FF)

$window = New-Object System.Windows.Window
$window.AllowsTransparency = $true
$window.WindowStyle = [System.Windows.WindowStyle]::None
$window.Background = [System.Windows.Media.Brushes]::Transparent
$window.ShowInTaskbar = $false
$window.Topmost = $true
$window.ShowActivated = $false
$window.Width = $canvas
$window.Height = $canvas
$window.Left = -32000
$window.Top = -32000

# Per-pixel-alpha frame drawn on a WriteableBitmap (Pbgra32) inside an Image.
$bmpSrc = New-Object System.Windows.Media.Imaging.WriteableBitmap(
    $canvas, $canvas, 96, 96, [System.Windows.Media.PixelFormats]::Pbgra32, $null)
$image = New-Object System.Windows.Controls.Image
$image.Source = $bmpSrc
$window.Content = $image

$gContext = New-Object System.Drawing.Bitmap($canvas, $canvas, [System.Drawing.Imaging.PixelFormat]::Format32bppPArgb)
$g = [System.Drawing.Graphics]::FromImage($gContext)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality

# Arrow: tip/hotspot at (8,8) on the 48-grid
$pointer = New-Object System.Drawing.Drawing2D.GraphicsPath
$pointer.AddPolygon(@(
    (New-Object System.Drawing.PointF(8, 8)),
    (New-Object System.Drawing.PointF(39, 17)),
    (New-Object System.Drawing.PointF(27, 21)),
    (New-Object System.Drawing.PointF(33, 28)),
    (New-Object System.Drawing.PointF(24, 26)),
    (New-Object System.Drawing.PointF(17, 39)),
    (New-Object System.Drawing.PointF(15, 21))
))

# I-beam: hotspot at (24,8) on the 48-grid
$ibeam = New-Object System.Drawing.Drawing2D.GraphicsPath
$ibeam.AddLine(17, 8, 24, 14)
$ibeam.AddLine(24, 14, 24, 34)
$ibeam.AddLine(24, 34, 17, 40)
$ibeam.StartFigure()
$ibeam.AddLine(31, 8, 24, 14)
$ibeam.StartFigure()
$ibeam.AddLine(24, 34, 31, 40)
$ibeam.StartFigure()
$ibeam.AddLine(20, 24, 28, 24)

# Click ring: r=5 around hotspot
$ring = New-Object System.Drawing.Drawing2D.GraphicsPath
$ring.AddEllipse(3, 3, 10, 10)

$shadowPen = New-Object System.Drawing.Pen($shadowC, 4.0)
$shadowPen2 = New-Object System.Drawing.Pen($shadowC, 6.0)
$glowAPen = New-Object System.Drawing.Pen($glowA, 8.5)
$glowAPen2 = New-Object System.Drawing.Pen($glowA, 10.5)
$glowBPen = New-Object System.Drawing.Pen($glowB, 6.0)
$glowBPen2 = New-Object System.Drawing.Pen($glowB, 8.0)
$corePen = New-Object System.Drawing.Pen($coreC, 4.0)
$corePen2 = New-Object System.Drawing.Pen($coreC, 6.0)
$ringPen = New-Object System.Drawing.Pen($ringC, 2.0)

# Gradient fill: lime -> teal
$gradBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.PointF(8, 8)),
    (New-Object System.Drawing.PointF(42, 42)),
    [System.Drawing.Color]::FromArgb(255, 25, 240, 255),
    [System.Drawing.Color]::FromArgb(255, 21, 87, 255))
$gradBrush.WrapMode = [System.Drawing.Drawing2D.WrapMode]::TileFlipXY

function Draw-Layered-Fill {
    param($path)
    $g.DrawPath($shadowPen, $path)
    $g.DrawPath($glowAPen, $path)
    $g.DrawPath($glowBPen, $path)
    $g.DrawPath($corePen, $path)
    $g.FillPath($gradBrush, $path)
}

function Draw-Layered-Stroke {
    param($path, $sPen, $aPen, $bPen, $cPen)
    $g.DrawPath($sPen, $path)
    $g.DrawPath($aPen, $path)
    $g.DrawPath($bPen, $path)
    $g.DrawPath($cPen, $path)
}

$script:style = 'pointer'
$script:clickFrames = 0
$rect = New-Object System.Drawing.Rectangle(0, 0, $canvas, $canvas)

# Blit the GDI+ frame into the WPF WriteableBitmap and move the window.
function Push-Frame {
    param([int]$x, [int]$y)
    $data = $gContext.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppPArgb)
    $rowBytes = $canvas * 4
    $full = New-Object byte[] ($rowBytes * $canvas)
    for ($yy = 0; $yy -lt $canvas; $yy++) {
        [System.Runtime.InteropServices.Marshal]::Copy([IntPtr]::Add($data.Scan0, $yy * $data.Stride), $full, $yy * $rowBytes, $rowBytes)
    }
    $gContext.UnlockBits($data)
    $pixRect = New-Object System.Windows.Int32Rect(0, 0, $canvas, $canvas)
    $bmpSrc.WritePixels($pixRect, $full, $rowBytes, 0)
    [VCursor]::Place($helper.Handle, $x, $y)
}

function Draw-Frame {
    $g.Clear([System.Drawing.Color]::Transparent)
    if ($script:style -eq 'text') {
        Draw-Layered-Stroke $ibeam $shadowPen2 $glowAPen2 $glowBPen2 $corePen2
    } else {
        Draw-Layered-Fill $pointer
    }
    if ($script:clickFrames -gt 0) {
        Draw-Layered-Stroke $ring $shadowPen2 $glowAPen2 $glowBPen2 $ringPen
    }
}

Draw-Frame
# Force handle creation, then make the window click-through.
$window.Show()
$helper = New-Object System.Windows.Interop.WindowInteropHelper($window)
[VCursor]::MakeClickThrough($helper.Handle)
Push-Frame -32000 -32000

$script:lastData = ''
$script:curX = -32000.0
$script:curY = -32000.0
$script:targetX = -32000.0
$script:targetY = -32000.0
$script:hasTarget = $false
$script:winX = [int]::MinValue
$script:winY = [int]::MinValue

$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(16)  # ~60fps

$timer.Add_Tick({
    $script:tickCount++
    if ($script:tickCount % 125 -eq 0 -and -not [VCursor]::IsOwnerAlive($ownerPid)) {
        $timer.Stop(); $window.Close()
        try { Remove-Item $stopFile -ErrorAction SilentlyContinue } catch {}
        try { Remove-Item $posFile -ErrorAction SilentlyContinue } catch {}
        [System.Windows.Threading.Dispatcher]::CurrentDispatcher.InvokeShutdown()
        return
    }
    if (-not [VCursor]::IsWindow($targetHwnd)) {
        $timer.Stop(); $window.Close()
        [System.Windows.Threading.Dispatcher]::CurrentDispatcher.InvokeShutdown()
        return
    }
    if (Test-Path $stopFile) {
        $timer.Stop(); $window.Close()
        try { Remove-Item $stopFile -ErrorAction SilentlyContinue } catch {}
        try { Remove-Item $posFile -ErrorAction SilentlyContinue } catch {}
        [System.Windows.Threading.Dispatcher]::CurrentDispatcher.InvokeShutdown()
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
                    if ($ev -eq 'click') {
                        # Snap on click so the ring lands on the click point.
                        $script:curX = $nx; $script:curY = $ny
                        $script:targetX = $nx; $script:targetY = $ny
                        $script:clickFrames = 10
                        $dirty = $true
                    }
                }
            }
        } catch {}
    }

    # Smooth travel toward the target (lerp) so the cursor glides instead
    # of teleporting / disappearing and reappearing.
    if ($script:hasTarget) {
        $dx = $script:targetX - $script:curX
        $dy = $script:targetY - $script:curY
        if ([Math]::Abs($dx) -gt 0.1 -or [Math]::Abs($dy) -gt 0.1) {
            $stepX = $dx * 0.25
            $stepY = $dy * 0.25
            # Keep a minimum step so tiny remainders still close.
            if ([Math]::Abs($stepX) -lt 0.5 -and [Math]::Abs($dx) -ge 0.5) { $stepX = [Math]::Sign($dx) * 0.5 }
            if ([Math]::Abs($stepY) -lt 0.5 -and [Math]::Abs($dy) -ge 0.5) { $stepY = [Math]::Sign($dy) * 0.5 }
            $script:curX = $script:curX + $stepX
            $script:curY = $script:curY + $stepY
            if ([Math]::Abs($script:targetX - $script:curX) -lt 0.5) { $script:curX = $script:targetX }
            if ([Math]::Abs($script:targetY - $script:curY) -lt 0.5) { $script:curY = $script:targetY }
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
        # Hotspot: arrow tip (8,8) / I-beam top (24,8) on the 48 canvas
        if ($script:style -eq 'text') {
            $hotX = 24
        } else {
            $hotX = 8
        }
        $screenX = $wr.L + [int][Math]::Round($script:curX) - $hotX
        $screenY = $wr.T + [int][Math]::Round($script:curY) - 8
        Push-Frame $screenX $screenY
    }
})

Draw-Frame
$timer.Start()
[System.Windows.Threading.Dispatcher]::Run()
`
}

/**
 * Kill leftover cursor overlay processes from previous sessions. Their host
 * may have died without cleanup, leaving frozen ghost cursors on screen.
 * Run before every spawn so at most one cursor is ever visible. Also
 * removes the stale script/stop/pos files those sessions left in TEMP.
 */
function sweepStaleCursorProcesses(): void {
  try {
    runPs(
      `Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | ` +
        `Where-Object { $_.CommandLine -match 'cu_vcursor_' -and $_.ProcessId -ne $PID } | ` +
        `ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
    )
  } catch {}
  try {
    const tmpDir = getTmpDir()
    for (const f of fs.readdirSync(tmpDir)) {
      if (f.startsWith('cu_vcursor_')) {
        try {
          fs.unlinkSync(path.join(tmpDir, f))
        } catch {}
      }
    }
  } catch {}
}

/**
 * Start the virtual cursor overlay for a bound window.
 */
export function showVirtualCursor(hwnd: string): boolean {
  hwnd = validateHwnd(hwnd)
  hideVirtualCursor()
  sweepStaleCursorProcesses()

  const tmpDir = getTmpDir()
  const ts = Date.now()
  const stopFile = path.join(tmpDir, `cu_vcursor_stop_${ts}`)
  const scriptFile = path.join(tmpDir, `cu_vcursor_${ts}.ps1`)
  const script = buildCursorScript(hwnd, stopFile, process.pid)
  fs.writeFileSync(scriptFile, script, 'utf-8')

  cursorProc = bunSpawn(
    [
      'powershell',
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-sta',
      '-File',
      scriptFile,
    ],
    { stdout: 'ignore', stderr: 'ignore' },
  )
  cursorStopFile = stopFile
  cursorScriptFile = scriptFile

  return cursorProc.pid > 0
}

export function hideVirtualCursor(): void {
  if (cursorStopFile) {
    try {
      fs.writeFileSync(cursorStopFile, 'stop', 'utf-8')
    } catch {}
  }
  if (cursorProc) {
    try {
      cursorProc.kill()
    } catch {}
  }
  cursorProc = null
  cursorStopFile = null
  if (cursorScriptFile) {
    try {
      fs.unlinkSync(cursorScriptFile)
    } catch {}
    cursorScriptFile = null
  }
}

function writePosition(isClick: boolean): void {
  if (!cursorStopFile) return
  const posFile = cursorStopFile + '.pos'
  posSeq++
  try {
    fs.writeFileSync(
      posFile,
      `${posSeq},${virtualX},${virtualY},${isClick ? 'click' : 'move'},${virtualStyle}`,
      'utf-8',
    )
  } catch {}
}

export function moveVirtualCursor(
  x: number,
  y: number,
  isClick: boolean = false,
  style?: VirtualCursorStyle,
): void {
  virtualX = Math.round(x)
  virtualY = Math.round(y)
  if (style) virtualStyle = style
  writePosition(isClick === true)
}

export function setVirtualCursorStyle(style: VirtualCursorStyle): void {
  virtualStyle = style
  writePosition(false)
}

export function getVirtualCursorPosition(): { x: number; y: number } {
  return { x: virtualX, y: virtualY }
}
