/**
 * Ghost-cursor UI test: start ONE overlay, click-ring at a spot, capture
 * screen (CAPTUREBLT includes layered windows), then verify process count.
 * Run: bun scripts/test-virtual-cursor.ts
 */
import {
  showVirtualCursor,
  moveVirtualCursor,
  setVirtualCursorStyle,
  hideVirtualCursor,
} from '../src/utils/computerUse/win32/virtualCursor.js'
import { bunSpawnSync } from '../src/utils/computerUse/bunCompat.js'

const HWND = process.argv[2] ?? '8522836' // Notepad

function capture(name: string): void {
  // CopyFromScreen (plain BitBlt) flattens per-pixel-alpha layered windows
  // against black; CAPTUREBLT (0x40000000) includes layered windows so the
  // capture shows what is actually composited on screen.
  const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Cap {
    [DllImport("user32.dll")] public static extern IntPtr GetDesktopWindow();
    [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr h, IntPtr dc);
    [DllImport("gdi32.dll")] public static extern bool BitBlt(IntPtr dc, int x, int y, int w, int h, IntPtr sdc, int sx, int sy, int rop);
}
"@
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$gdc = $g.GetHdc()
$ddc = [Cap]::GetDC([Cap]::GetDesktopWindow())
[Cap]::BitBlt($gdc, 0, 0, $b.Width, $b.Height, $ddc, 0, 0, 0xCC0020 -bor 0x40000000) | Out-Null
[Cap]::ReleaseDC([Cap]::GetDesktopWindow(), $ddc) | Out-Null
$g.ReleaseHdc($gdc)
$g.Dispose()
New-Item -ItemType Directory -Force -Path 'C:/Users/gajja/Documents/data-science/Gakrcli/.agent_tmp' | Out-Null
$bmp.Save('C:/Users/gajja/Documents/data-science/Gakrcli/.agent_tmp/${name}.png')
Write-Output done`
  const r = bunSpawnSync({
    cmd: ['powershell', '-NoProfile', '-NonInteractive', '-Command', script],
    stdout: 'pipe',
    stderr: 'pipe',
  })
  console.log(name, new TextDecoder().decode(r.stdout).trim())
}

function cursorProcCount(): string {
  const r = bunSpawnSync({
    cmd: [
      'powershell',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | ` +
        `Where-Object { $_.CommandLine -match 'cu_vcursor_.*\\.ps1' }).Count`,
    ],
    stdout: 'pipe',
    stderr: 'pipe',
  })
  return new TextDecoder().decode(r.stdout).trim()
}

console.log('overlay starting:', showVirtualCursor(HWND))
await new Promise(r => setTimeout(r, 1200))
console.log('cursor processes after start:', cursorProcCount())

// Click-ring at a spot inside Notepad's empty area
moveVirtualCursor(400, 400, true, 'pointer')
await new Promise(r => setTimeout(r, 120)) // mid-ring (~4 of 10 frames)
capture('ring-mid')
await new Promise(r => setTimeout(r, 100))
capture('ring-late')

await new Promise(r => setTimeout(r, 800))
capture('after-ring')

// Hover over a button-like spot (no click)
moveVirtualCursor(220, 180, false, 'pointer')
await new Promise(r => setTimeout(r, 250))
capture('button-hover')

// Click that button-like spot (click ring)
moveVirtualCursor(220, 180, true, 'pointer')
await new Promise(r => setTimeout(r, 120))
capture('button-click')

// Drag: start -> end (smooth travel, no teleport)
moveVirtualCursor(300, 260, false, 'pointer')
await new Promise(r => setTimeout(r, 200))
moveVirtualCursor(520, 260, false, 'pointer')
await new Promise(r => setTimeout(r, 120))
capture('drag-mid')
await new Promise(r => setTimeout(r, 200))
capture('drag-end')

// Resize corner spot
moveVirtualCursor(80, 80, false, 'pointer')
await new Promise(r => setTimeout(r, 200))
capture('resize-corner')

// Loading/busy spot (center)
moveVirtualCursor(400, 300, false, 'pointer')
await new Promise(r => setTimeout(r, 200))
capture('loading-spot')

// Text style (I-beam) at a new position
setVirtualCursorStyle('text')
moveVirtualCursor(500, 350, false, 'text')
await new Promise(r => setTimeout(r, 300))
capture('text-ibeam')

// Move to a second spot, verify single cursor follows
moveVirtualCursor(600, 300, false, 'pointer')
await new Promise(r => setTimeout(r, 200))
capture('moved-600-300')

console.log('cursor processes at end:', cursorProcCount())
hideVirtualCursor()
process.exit(0)
