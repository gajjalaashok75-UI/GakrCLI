"""
Python Bridge for Windows Computer Use.

Long-lived subprocess communicating via stdin/stdout JSON lines.
Replaces per-call PowerShell spawning with a persistent process.

Capabilities:
  - screenshot: full-screen or per-window (mss + PrintWindow)
  - input: mouse click/move/drag, keyboard type/key (ctypes user32)
  - windows: enumerate, find, get rect, manage (show/min/max/close)
  - accessibility: UI Automation tree snapshot (comtypes + UIAutomation)

Protocol: one JSON object per line on stdin → one JSON object per line on stdout.
  Request:  {"id": 1, "method": "screenshot", "params": {...}}
  Response: {"id": 1, "result": {...}}  or  {"id": 1, "error": "message"}
"""

import sys
import json
import base64
import io
import ctypes
import ctypes.wintypes
import time
import os

# Force UTF-8 output
sys.stdout.reconfigure(encoding='utf-8')
sys.stdin.reconfigure(encoding='utf-8')

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32
kernel32 = ctypes.windll.kernel32

# Per-monitor DPI awareness. Without this, Windows virtualizes SetCursorPos /
# GetCursorPos / GetWindowRect by the monitor scale factor (1.25x, 1.5x, ...),
# so genuine-input coordinates injected at physical screen positions land
# scaled and miss their target on any non-100% DPI display.
try:
    if user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4)) == 0:  # PER_MONITOR_AWARE_V2
        user32.SetProcessDPIAware()
except Exception:
    try:
        user32.SetProcessDPIAware()
    except Exception:
        pass

# ---------------------------------------------------------------------------
# Win32 constants & types
# ---------------------------------------------------------------------------
WM_CHAR = 0x0102
WM_KEYDOWN = 0x0100
WM_KEYUP = 0x0101
WM_CLOSE = 0x0010
WM_LBUTTONDOWN = 0x0201
WM_LBUTTONUP = 0x0202
WM_LBUTTONDBLCLK = 0x0203
WM_RBUTTONDOWN = 0x0204
WM_RBUTTONUP = 0x0205
WM_RBUTTONDBLCLK = 0x0206
WM_MBUTTONDOWN = 0x0207
WM_MBUTTONUP = 0x0208
WM_MBUTTONDBLCLK = 0x0209
WM_MOUSEMOVE = 0x0200

# wParam key-state flags for WM_*BUTTON* messages
MK_LBUTTON = 0x0001
MK_RBUTTON = 0x0002
MK_SHIFT = 0x0004
MK_CONTROL = 0x0008
MK_MBUTTON = 0x0010

SW_MINIMIZE = 6
SW_MAXIMIZE = 3
SW_RESTORE = 9
SW_SHOWMINNOACTIVE = 7

SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOZORDER = 0x0004
SWP_NOACTIVATE = 0x0010

WNDENUMPROC = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

class RECT(ctypes.Structure):
    _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long),
                ("right", ctypes.c_long), ("bottom", ctypes.c_long)]

class POINT(ctypes.Structure):
    _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]

# SendMessageTimeoutW — every window-targeted send uses this.
#
# Plain SendMessageW blocks until the target thread processes the message.
# A modal dialog (the "Do you want to save changes?" prompt) disables its owner
# window and keeps that thread in its own loop, so a send to the owner never
# returns: the bridge call hangs and the tool call never answers. Bounding the
# call turns that into a False result the caller can report.
SMTO_BLOCK = 0x0001
SMTO_ABORTIFHUNG = 0x0002
SEND_TIMEOUT_MS = 1000

_SendMessageTimeoutW = user32.SendMessageTimeoutW
_SendMessageTimeoutW.argtypes = [ctypes.c_void_p, ctypes.c_uint,
                                 ctypes.c_void_p, ctypes.c_void_p,
                                 ctypes.c_uint, ctypes.c_uint,
                                 ctypes.POINTER(ctypes.c_size_t)]
_SendMessageTimeoutW.restype = ctypes.c_void_p


def send_message(hwnd, msg, wparam, lparam):
    """Bounded SendMessageW. False when the target did not answer in time."""
    result = ctypes.c_size_t(0)
    ok = _SendMessageTimeoutW(hwnd, msg, wparam, lparam,
                              SMTO_ABORTIFHUNG | SMTO_BLOCK,
                              SEND_TIMEOUT_MS, ctypes.byref(result))
    return bool(ok)

# PostMessageW
PostMessageW = user32.PostMessageW
PostMessageW.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_void_p, ctypes.c_void_p]
PostMessageW.restype = ctypes.c_bool

# Handle / thread signatures (64-bit safe handles)
DWORD = ctypes.wintypes.DWORD
user32.GetForegroundWindow.restype = ctypes.c_void_p
user32.IsWindow.argtypes = [ctypes.c_void_p]
user32.IsWindow.restype = ctypes.c_bool
user32.ShowWindow.argtypes = [ctypes.c_void_p, ctypes.c_int]
user32.ShowWindow.restype = ctypes.c_bool
user32.SetWindowPos.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int,
                                ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_uint]
user32.SetWindowPos.restype = ctypes.c_bool
user32.SetForegroundWindow.argtypes = [ctypes.c_void_p]
user32.SetForegroundWindow.restype = ctypes.c_bool
user32.BringWindowToTop.argtypes = [ctypes.c_void_p]
user32.BringWindowToTop.restype = ctypes.c_bool
user32.SetFocus.argtypes = [ctypes.c_void_p]
user32.SetFocus.restype = ctypes.c_void_p
user32.AttachThreadInput.argtypes = [DWORD, DWORD, ctypes.c_bool]
user32.AttachThreadInput.restype = ctypes.c_bool
user32.GetWindowThreadProcessId.argtypes = [ctypes.c_void_p, ctypes.POINTER(DWORD)]
user32.GetWindowThreadProcessId.restype = DWORD
kernel32.GetCurrentThreadId.restype = DWORD
user32.SetCursorPos.argtypes = [ctypes.c_int, ctypes.c_int]
user32.SetCursorPos.restype = ctypes.c_bool
user32.GetCursorPos.argtypes = [ctypes.POINTER(POINT)]
user32.GetCursorPos.restype = ctypes.c_bool
user32.WindowFromPoint.argtypes = [POINT]
user32.WindowFromPoint.restype = ctypes.c_void_p
user32.GetAncestor.argtypes = [ctypes.c_void_p, ctypes.c_uint]
user32.GetAncestor.restype = ctypes.c_void_p
user32.VkKeyScanW.argtypes = [ctypes.c_wchar]
user32.VkKeyScanW.restype = ctypes.c_short
user32.MapVirtualKeyW.argtypes = [ctypes.c_uint, ctypes.c_uint]
user32.MapVirtualKeyW.restype = ctypes.c_uint

# SendInput structures (global input — unbound mode).
ULONG_PTR = ctypes.c_size_t

class MOUSEINPUT(ctypes.Structure):
    _fields_ = [("dx", ctypes.c_long), ("dy", ctypes.c_long),
                ("mouseData", ctypes.c_ulong), ("dwFlags", ctypes.c_ulong),
                ("time", ctypes.c_ulong), ("dwExtraInfo", ULONG_PTR)]

class KEYBDINPUT(ctypes.Structure):
    _fields_ = [("wVk", ctypes.c_ushort), ("wScan", ctypes.c_ushort),
                ("dwFlags", ctypes.c_ulong), ("time", ctypes.c_ulong),
                ("dwExtraInfo", ULONG_PTR)]

class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [("uMsg", ctypes.c_ulong), ("wParamL", ctypes.c_ushort),
                ("wParamH", ctypes.c_ushort)]

class _INPUT_UNION(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]

class INPUT(ctypes.Structure):
    _fields_ = [("type", ctypes.c_ulong), ("u", _INPUT_UNION)]

user32.SendInput.argtypes = [ctypes.c_uint, ctypes.POINTER(INPUT), ctypes.c_int]
user32.SendInput.restype = ctypes.c_uint

VK_NAMES = {
    'ctrl': 0x11, 'control': 0x11, 'shift': 0x10, 'alt': 0x12, 'menu': 0x12,
    'enter': 0x0D, 'return': 0x0D, 'tab': 0x09, 'escape': 0x1B, 'esc': 0x1B,
    'backspace': 0x08, 'delete': 0x2E, 'del': 0x2E, 'insert': 0x2D,
    'ins': 0x2D, 'space': 0x20,
    'left': 0x25, 'up': 0x26, 'right': 0x27, 'down': 0x28,
    'home': 0x24, 'end': 0x23, 'pageup': 0x21, 'pagedown': 0x22,
    'f1': 0x70, 'f2': 0x71, 'f3': 0x72, 'f4': 0x73, 'f5': 0x74,
    'f6': 0x75, 'f7': 0x76, 'f8': 0x77, 'f9': 0x78, 'f10': 0x79,
    'f11': 0x7A, 'f12': 0x7B,
}
MODIFIER_VKS = {0x11, 0x10, 0x12}


def _char_vk(ch):
    """VK + required shift state for a single character (VkKeyScanW)."""
    r = user32.VkKeyScanW(ch)
    if r < 0:
        return None, 0
    return r & 0xFF, (0x10 if (r & 0x100) else 0)


def _key_event(vk, scan, flags):
    inp = INPUT()
    inp.type = 1
    inp.u.ki.wVk = vk
    inp.u.ki.wScan = scan
    inp.u.ki.dwFlags = flags
    inp.u.ki.time = 0
    inp.u.ki.dwExtraInfo = 0
    return inp


def _mouse_event(mouse_data, flags):
    inp = INPUT()
    inp.type = 0
    inp.u.mi.dx = 0
    inp.u.mi.dy = 0
    inp.u.mi.mouseData = mouse_data
    inp.u.mi.dwFlags = flags
    inp.u.mi.time = 0
    inp.u.mi.dwExtraInfo = 0
    return inp


def _send_inputs(inputs):
    n = len(inputs)
    if n == 0:
        return True
    arr = (INPUT * n)(*inputs)
    return int(user32.SendInput(n, arr, ctypes.sizeof(INPUT))) == n

# ---------------------------------------------------------------------------
# Screenshot
# ---------------------------------------------------------------------------
def screenshot_full(display_id=0):
    """Full-screen screenshot via mss, returns JPEG base64."""
    import mss
    from PIL import Image
    with mss.mss() as sct:
        monitor = sct.monitors[display_id + 1] if display_id < len(sct.monitors) - 1 else sct.monitors[1]
        shot = sct.grab(monitor)
        img = Image.frombytes('RGB', shot.size, shot.bgra, 'raw', 'BGRX')
        buf = io.BytesIO()
        img.save(buf, format='JPEG', quality=75)
        return {
            'base64': base64.b64encode(buf.getvalue()).decode(),
            'width': shot.width,
            'height': shot.height,
        }

def _cloaked(hwnd):
    """DWMWA_CLOAKED — 0 = not cloaked, 1 = cloaked by app, 2 = cloaked by shell.

    Read-only DWM attribute. -1 means the call failed (DWM not running or
    attribute unsupported on this platform).
    """
    try:
        v = ctypes.c_uint32(0)
        hr = ctypes.windll.dwmapi.DwmGetWindowAttribute(
            hwnd, 14, ctypes.byref(v), ctypes.sizeof(v)
        )  # DWMWA_CLOAKED = 14
        return int(v.value) if hr == 0 else -1
    except Exception:
        return -1

def _pid_for_hwnd(hwnd):
    pid = ctypes.c_uint32(0)
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return int(pid.value)

def _title_for_hwnd(hwnd):
    length = user32.GetWindowTextLengthW(hwnd)
    if length <= 0:
        return ''
    buf = ctypes.create_unicode_buffer(length + 1)
    user32.GetWindowTextW(hwnd, buf, length + 1)
    return buf.value

def _rect_dict(hwnd):
    rect = RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(rect))
    return {
        'x': int(rect.left), 'y': int(rect.top),
        'width': int(rect.right - rect.left),
        'height': int(rect.bottom - rect.top),
    }

def _window_diagnostics(hwnd):
    """Read-only window state snapshot for diagnostics.

    Intentionally does NOT call SetForegroundWindow, ShowWindow, or any
    state-mutating API. The whole point is to observe without altering.
    """
    return {
        'hwnd': str(hwnd),
        'pid': _pid_for_hwnd(hwnd),
        'title': _title_for_hwnd(hwnd),
        'is_window': bool(user32.IsWindow(hwnd)),
        'is_visible': bool(user32.IsWindowVisible(hwnd)),
        'is_iconic': bool(user32.IsIconic(hwnd)),
        'cloaked': _cloaked(hwnd),
        'rect': _rect_dict(hwnd),
    }

def get_window_state(hwnd_str):
    """Read-only window state — for bind-time diagnostics dump."""
    return _window_diagnostics(int(hwnd_str))

_BITMAPINFOHEADER_FIELDS = [
    ('biSize', ctypes.c_uint32), ('biWidth', ctypes.c_int32),
    ('biHeight', ctypes.c_int32), ('biPlanes', ctypes.c_uint16),
    ('biBitCount', ctypes.c_uint16), ('biCompression', ctypes.c_uint32),
    ('biSizeImage', ctypes.c_uint32), ('biXPelsPerMeter', ctypes.c_int32),
    ('biYPelsPerMeter', ctypes.c_int32), ('biClrUsed', ctypes.c_uint32),
    ('biClrImportant', ctypes.c_uint32),
]


class _BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = _BITMAPINFOHEADER_FIELDS


def _capture_window_image(hwnd):
    """PrintWindow(hwnd) as a PIL image. Returns (img, pw_result, pw_err)."""
    from PIL import Image
    rect = RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(rect))
    w = rect.right - rect.left
    h = rect.bottom - rect.top
    if w <= 0 or h <= 0:
        return None, False, 0

    # Ask the window to repaint synchronously before capturing. A window
    # that was just restored has no paint scheduled yet, and PrintWindow
    # reads the last painted GDI surface — which can be a stale initial
    # frame. RDW_UPDATENOW forces the WndProc to paint now; combined with
    # PW_RENDERFULLCONTENT (flag 2 below) even DWM-composited content comes
    # through current.
    try:
        RDW_INVALIDATE = 0x0001
        RDW_ALLCHILDREN = 0x0080
        RDW_UPDATENOW = 0x0100
        user32.RedrawWindow(hwnd, None, None,
                            RDW_INVALIDATE | RDW_ALLCHILDREN | RDW_UPDATENOW)
        time.sleep(0.02)
    except Exception:
        pass

    hdc_window = user32.GetDC(hwnd)
    hdc_mem = gdi32.CreateCompatibleDC(hdc_window)
    hbm = gdi32.CreateCompatibleBitmap(hdc_window, w, h)
    gdi32.SelectObject(hdc_mem, hbm)

    pw_result = ctypes.windll.user32.PrintWindow(hwnd, hdc_mem, 2)
    # GetLastError right after — the only place to read it before another
    # Win32 call clobbers the thread-local slot.
    pw_err = ctypes.get_last_error() if not pw_result else 0

    if not pw_result:
        # Fallback to BitBlt
        gdi32.BitBlt(hdc_mem, 0, 0, w, h, hdc_window, 0, 0, 0x00CC0020)  # SRCCOPY

    bmi = _BITMAPINFOHEADER()
    bmi.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
    bmi.biWidth = w
    bmi.biHeight = -h  # top-down
    bmi.biPlanes = 1
    bmi.biBitCount = 32
    bmi.biCompression = 0  # BI_RGB

    pixel_buf = ctypes.create_string_buffer(w * h * 4)
    gdi32.GetDIBits(hdc_mem, hbm, 0, h, pixel_buf, ctypes.byref(bmi), 0)

    gdi32.DeleteObject(hbm)
    gdi32.DeleteDC(hdc_mem)
    user32.ReleaseDC(hwnd, hdc_window)

    img = Image.frombuffer('RGBA', (w, h), pixel_buf, 'raw', 'BGRA', 0, 1)
    return img.convert('RGB'), bool(pw_result), int(pw_err)


def _overlay_related_windows(base, hwnd, rect):
    """Paste visible related popup windows (modal dialogs, menus, tooltips)
    onto the bound window's capture.

    Those windows are separate HWNDs, so PrintWindow of the bound window does
    not show them — the model saw a clean document while UIA listed a modal
    dialog that was physically covering it. Drawing them at their offset makes
    the pixels match the accessibility tree and the screen. Returns the titles
    that were drawn."""
    drawn = []
    try:
        popups = _related_popup_windows(hwnd)
    except Exception:
        return drawn
    bw = rect.right - rect.left
    bh = rect.bottom - rect.top
    # EnumWindows lists top-level windows top-first; paste bottom-first so the
    # front-most popup ends up on top.
    for r_hwnd in reversed(popups):
        try:
            rr = RECT()
            if not user32.GetWindowRect(r_hwnd, ctypes.byref(rr)):
                continue
            px = rr.left - rect.left
            py = rr.top - rect.top
            pw = rr.right - rr.left
            ph = rr.bottom - rr.top
            if pw <= 0 or ph <= 0:
                continue
            # Clip to the bound window: the model's coordinates stop at it.
            x0 = max(0, px)
            y0 = max(0, py)
            x1 = min(bw, px + pw)
            y1 = min(bh, py + ph)
            if x1 <= x0 or y1 <= y0:
                continue
            img, _ok, _err = _capture_window_image(r_hwnd)
            if img is None:
                continue
            crop = img.crop((x0 - px, y0 - py, x1 - px, y1 - py))
            base.paste(crop, (x0, y0))
            drawn.append(_title_for_hwnd(r_hwnd))
        except Exception:
            continue
    return drawn


def screenshot_window(hwnd_str):
    """Window screenshot via PrintWindow, with related popup/dialog windows
    composited on top. Captures PrintWindow return value and GetLastError()
    into a _diagnostics field. The TS bridge strips that field before the
    result is exposed to the model — operators see it via console.error logs."""
    hwnd = int(hwnd_str)
    if not user32.IsWindow(hwnd):
        return None

    # Handle minimized windows
    was_minimized = user32.IsIconic(hwnd)
    if was_minimized:
        user32.ShowWindow(hwnd, 4)  # SW_SHOWNOACTIVATE
        time.sleep(0.1)

    rect = RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(rect))
    w = rect.right - rect.left
    h = rect.bottom - rect.top
    if w <= 0 or h <= 0:
        if was_minimized:
            user32.ShowWindow(hwnd, SW_SHOWMINNOACTIVE)
        return None

    img, pw_result, pw_err = _capture_window_image(hwnd)
    if was_minimized:
        user32.ShowWindow(hwnd, SW_SHOWMINNOACTIVE)
    if img is None:
        return None

    overlays = _overlay_related_windows(img, hwnd, rect)

    out = io.BytesIO()
    img.save(out, format='JPEG', quality=75)

    return {
        'base64': base64.b64encode(out.getvalue()).decode(),
        'width': w,
        'height': h,
        '_diagnostics': {
            'hwnd': str(hwnd),
            'pid': _pid_for_hwnd(hwnd),
            'title': _title_for_hwnd(hwnd),
            'print_window_result': bool(pw_result),
            'print_window_error': int(pw_err),
            'was_minimized_restored': was_minimized,
            'cloaked': _cloaked(hwnd),
            'overlay_windows': overlays,
            'rect': {
                'x': int(rect.left), 'y': int(rect.top),
                'width': int(rect.right - rect.left),
                'height': int(rect.bottom - rect.top),
            },
        },
    }

# ---------------------------------------------------------------------------
# Window management
# ---------------------------------------------------------------------------
def list_windows():
    """Enumerate all visible windows with title."""
    windows = []
    def cb(hwnd, _):
        if user32.IsWindowVisible(hwnd):
            length = user32.GetWindowTextLengthW(hwnd)
            if length > 0:
                buf = ctypes.create_unicode_buffer(length + 1)
                user32.GetWindowTextW(hwnd, buf, length + 1)
                pid = ctypes.c_uint32()
                user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                windows.append({'hwnd': str(hwnd), 'pid': pid.value, 'title': buf.value})
        return True
    user32.EnumWindows(WNDENUMPROC(cb), 0)
    return windows

def get_window_rect(hwnd_str):
    hwnd = int(hwnd_str)
    rect = RECT()
    if user32.GetWindowRect(hwnd, ctypes.byref(rect)):
        return {'x': rect.left, 'y': rect.top,
                'width': rect.right - rect.left, 'height': rect.bottom - rect.top}
    return None

def get_client_offset(hwnd_str):
    """Get non-client area offset (title bar height, border width)."""
    hwnd = int(hwnd_str)
    wr = RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(wr))
    pt = POINT(0, 0)
    user32.ClientToScreen(hwnd, ctypes.byref(pt))
    return {'dx': pt.x - wr.left, 'dy': pt.y - wr.top}

def move_resize_window(hwnd_str, x, y, width=None, height=None):
    """SetWindowPos in physical pixels (the bridge is per-monitor-v2 DPI
    aware, unlike the PowerShell window-management path it replaces)."""
    hwnd = int(hwnd_str)
    if width is not None and height is not None:
        return bool(user32.SetWindowPos(hwnd, 0, int(x), int(y),
                                        int(width), int(height),
                                        SWP_NOZORDER | SWP_NOACTIVATE))
    return bool(user32.SetWindowPos(hwnd, 0, int(x), int(y), 0, 0,
                                    SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE))


def _activate_window(hwnd):
    """Bring hwnd to the foreground reliably (AttachThreadInput + retries).

    Bare SetForegroundWindow is refused for background processes; attaching
    the current, target and foreground thread input queues plus retries with
    Alt/Escape taps is the pattern working references use. Returns True only
    when the OS reports the target as the real foreground window.
    """
    if not user32.IsWindow(hwnd):
        return False
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, SW_RESTORE)
        time.sleep(0.05)
    if int(user32.GetForegroundWindow() or 0) == hwnd:
        return True
    cur_tid = int(kernel32.GetCurrentThreadId())
    fg = int(user32.GetForegroundWindow() or 0)
    fg_pid = DWORD(0)
    fg_tid = int(user32.GetWindowThreadProcessId(fg, ctypes.byref(fg_pid))) if fg else 0
    tgt_pid = DWORD(0)
    tgt_tid = int(user32.GetWindowThreadProcessId(hwnd, ctypes.byref(tgt_pid)))
    attached = []
    for tid in (tgt_tid, fg_tid):
        if tid and tid != cur_tid and tid not in attached:
            try:
                if user32.AttachThreadInput(cur_tid, tid, True):
                    attached.append(tid)
            except Exception:
                pass
    try:
        for attempt in range(20):
            if int(user32.GetForegroundWindow() or 0) == hwnd:
                return True
            try:
                user32.BringWindowToTop(hwnd)
                user32.SetForegroundWindow(hwnd)
                user32.SetFocus(hwnd)
            except Exception:
                pass
            time.sleep(0.05)
            if int(user32.GetForegroundWindow() or 0) == hwnd:
                return True
            try:
                if attempt % 2 == 0:
                    user32.keybd_event(0x12, 0, 0, 0)
                    user32.keybd_event(0x12, 0, 0x0002, 0)
                else:
                    user32.keybd_event(0x1B, 0, 0, 0)
                    user32.keybd_event(0x1B, 0, 0x0002, 0)
            except Exception:
                pass
            try:
                user32.SetForegroundWindow(hwnd)
                user32.SetFocus(hwnd)
            except Exception:
                pass
            time.sleep(0.05)
        return int(user32.GetForegroundWindow() or 0) == hwnd
    finally:
        for tid in reversed(attached):
            try:
                user32.AttachThreadInput(cur_tid, tid, False)
            except Exception:
                pass


def manage_window(hwnd_str, action):
    hwnd = int(hwnd_str)
    if action == 'minimize':
        return user32.ShowWindow(hwnd, SW_SHOWMINNOACTIVE)
    elif action == 'maximize':
        return user32.ShowWindow(hwnd, SW_MAXIMIZE)
    elif action == 'restore':
        return user32.ShowWindow(hwnd, SW_RESTORE)
    elif action == 'close':
        send_message(hwnd, WM_CLOSE, 0, 0)
        return True
    elif action == 'focus':
        # Bring the window to the front. The success result reflects the real
        # foreground window.
        return _activate_window(hwnd)
    return False

# ---------------------------------------------------------------------------
# Input — all via SendMessageW (window-targeted, no global)
# ---------------------------------------------------------------------------
def make_lparam(x, y):
    return (y << 16) | (x & 0xFFFF)

_CLICK_MSGS = {
    'left': (WM_LBUTTONDOWN, WM_LBUTTONUP, WM_LBUTTONDBLCLK, MK_LBUTTON),
    'right': (WM_RBUTTONDOWN, WM_RBUTTONUP, WM_RBUTTONDBLCLK, MK_RBUTTON),
    'middle': (WM_MBUTTONDOWN, WM_MBUTTONUP, WM_MBUTTONDBLCLK, MK_MBUTTON),
}

def _mk_flags(modifiers):
    """wParam key-state flags (MK_CONTROL/MK_SHIFT) for button messages."""
    flags = 0
    for m in (modifiers or []):
        ml = str(m).lower()
        if ml in ('ctrl', 'control'):
            flags |= MK_CONTROL
        elif ml == 'shift':
            flags |= MK_SHIFT
    return flags

def send_click(hwnd_str, x, y, button='left', modifiers=None):
    hwnd = int(hwnd_str)
    if not user32.IsWindow(hwnd):
        return False
    lp = make_lparam(x, y)
    down, up, _dbl, mk = _CLICK_MSGS.get(button, _CLICK_MSGS['left'])
    wp = _mk_flags(modifiers) | mk
    if not send_message(hwnd, down, wp, lp):
        return False
    send_message(hwnd, up, wp, lp)
    return True

def send_multi_click(hwnd_str, x, y, button='left', count=1, modifiers=None):
    """Multi-click at client coords. count>1 sends real WM_*BUTTONDBLCLK.

    N consecutive WM_LBUTTONDOWN/UP pairs do NOT register as a double-click:
    the target decides via GetDoubleClickTime, and synthesised pairs carry
    identical message timestamps. WM_*DBLCLK is what the WndProc actually
    switches on (word-select / line-select in editors), so double and
    triple clicks must be sent explicitly. Everything is window-targeted,
    so the window does not need to be foreground.
    """
    if count <= 1:
        return send_click(hwnd_str, x, y, button, modifiers)
    hwnd = int(hwnd_str)
    if not user32.IsWindow(hwnd):
        return False
    lp = make_lparam(x, y)
    down, up, dbl, mk = _CLICK_MSGS.get(button, _CLICK_MSGS['left'])
    wp = _mk_flags(modifiers) | mk
    for i in range(int(count)):
        if i == 0:
            send_message(hwnd, down, wp, lp)
        else:
            send_message(hwnd, dbl, wp, lp)
        send_message(hwnd, up, wp, lp)
        time.sleep(0.03)
    return True

def send_key_chord(hwnd_str, keys):
    """FRATURE-GAPS G2 fix — deliver a key combo with real keyboard state.

    PostMessageW(WM_KEYDOWN) queues messages but never updates the global
    key state that TranslateAccelerator consults via GetKeyState, so
    modifier chords (ctrl+t, ctrl+shift+tab, ...) are silently treated as
    the plain key. This path briefly brings the bound window to the
    foreground, injects the full chord via keybd_event (which updates that
    state), then restores the user's previous foreground window.
    """
    VK = {
        'ctrl': 0x11, 'control': 0x11, 'shift': 0x10, 'alt': 0x12, 'menu': 0x12,
        'enter': 0x0D, 'return': 0x0D, 'tab': 0x09, 'escape': 0x1B, 'esc': 0x1B,
        'backspace': 0x08, 'delete': 0x2E, 'del': 0x2E, 'insert': 0x2D,
        'ins': 0x2D, 'space': 0x20,
        'left': 0x25, 'up': 0x26, 'right': 0x27, 'down': 0x28,
        'home': 0x24, 'end': 0x23, 'pageup': 0x21, 'pagedown': 0x22,
        'f1': 0x70, 'f2': 0x71, 'f3': 0x72, 'f4': 0x73, 'f5': 0x74,
        'f6': 0x75, 'f7': 0x76, 'f8': 0x77, 'f9': 0x78, 'f10': 0x79,
        'f11': 0x7A, 'f12': 0x7B,
    }
    MODIFIERS = {'ctrl', 'control', 'shift', 'alt', 'menu'}
    # Navigation keys emit the wrong character without Shift held.
    SHIFTED_NAV = {'left', 'up', 'right', 'down', 'home', 'end',
                   'pageup', 'pagedown', 'insert', 'ins', 'delete', 'del'}
    mods = []
    main_vk = None
    for k in keys:
        kl = str(k).lower()
        if kl in MODIFIERS:
            vk = VK[kl]
            if vk not in mods:
                mods.append(vk)
        elif kl in VK:
            main_vk = VK[kl]
            if kl in SHIFTED_NAV and 0x10 not in mods:
                mods.insert(0, 0x10)
        elif len(kl) == 1:
            main_vk = ord(kl.upper())
    if main_vk is None:
        return False
    hwnd = int(hwnd_str)
    # Refuse BEFORE touching global input: with a stale/invalid hwnd the
    # keybd_event chord below would land in whatever window the USER has
    # foreground. Window-targeted SendMessage paths degrade harmlessly on a
    # dead hwnd; global injection does not.
    if not user32.IsWindow(hwnd):
        return False
    prev_fg = user32.GetForegroundWindow()
    try:
        # If activation fails, return False instead of injecting global keys
        # into whatever window is actually foreground (the caller falls back
        # to window-targeted PostMessage input).
        if not _activate_window(hwnd):
            return False
        KEYEVENTF_KEYUP = 0x0002
        for m in mods:
            user32.keybd_event(m, 0, 0, 0)
        user32.keybd_event(main_vk, 0, 0, 0)
        user32.keybd_event(main_vk, 0, KEYEVENTF_KEYUP, 0)
        for m in reversed(mods):
            user32.keybd_event(m, 0, KEYEVENTF_KEYUP, 0)
        time.sleep(0.05)
        # Give the user's foreground back — the chord must not steal it.
        try:
            if prev_fg and prev_fg != hwnd and user32.IsWindow(prev_fg):
                user32.SetForegroundWindow(prev_fg)
        except Exception:
            pass
        return True
    except Exception:
        return False

def send_text(hwnd_str, text):
    """Send text via WM_CHAR (Unicode). Handles surrogate pairs.

    RichEditD2DPT ignores WM_CHAR '\r'/'\n'; insert a real VK_RETURN
    keydown/keyup for each line break so multi-line text keeps its breaks.
    """
    hwnd = int(hwnd_str)
    text = text.replace('\r\n', '\n').replace('\r', '\n')
    for ch in text:
        if ch == '\n':
            # RichEditD2DPT ignores WM_CHAR '\r'; a real VK_RETURN
            # keydown/keyup inserts the line break.
            if not send_message(hwnd, WM_KEYDOWN, 0x0D, 0):
                return False
            send_message(hwnd, WM_KEYUP, 0x0D, 0)
            continue
        cp = ord(ch)
        if cp <= 0xFFFF:
            if not send_message(hwnd, WM_CHAR, cp, 0):
                return False
        else:
            # Surrogate pair
            hi = ((cp - 0x10000) >> 10) + 0xD800
            lo = ((cp - 0x10000) & 0x3FF) + 0xDC00
            if not send_message(hwnd, WM_CHAR, hi, 0):
                return False
            send_message(hwnd, WM_CHAR, lo, 0)
    return True

def send_key(hwnd_str, vk, action='down'):
    hwnd = int(hwnd_str)
    msg = WM_KEYDOWN if action == 'down' else WM_KEYUP
    send_message(hwnd, msg, vk, 0)
    return True

def send_keys_combo(hwnd_str, keys):
    """Send a key combination like ['ctrl', 's']."""
    VK = {
        'ctrl': 0x11, 'control': 0x11, 'shift': 0x10, 'alt': 0x12,
        'enter': 0x0D, 'return': 0x0D, 'tab': 0x09, 'escape': 0x1B,
        'backspace': 0x08, 'delete': 0x2E, 'space': 0x20,
        'left': 0x25, 'up': 0x26, 'right': 0x27, 'down': 0x28,
        'home': 0x24, 'end': 0x23, 'pageup': 0x21, 'pagedown': 0x22,
        'f1': 0x70, 'f2': 0x71, 'f3': 0x72, 'f4': 0x73, 'f5': 0x74,
        'f6': 0x75, 'f7': 0x76, 'f8': 0x77, 'f9': 0x78, 'f10': 0x79,
        'f11': 0x7A, 'f12': 0x7B,
    }
    MODIFIERS = {'ctrl', 'control', 'shift', 'alt'}
    hwnd = int(hwnd_str)
    mods = []
    main_key = None
    for k in keys:
        kl = k.lower()
        if kl in MODIFIERS:
            mods.append(VK.get(kl, 0))
        elif kl in VK:
            main_key = VK[kl]
        elif len(kl) == 1:
            main_key = ord(kl.upper())
    if main_key is None:
        return False
    for m in mods:
        send_message(hwnd, WM_KEYDOWN, m, 0)
    if not send_message(hwnd, WM_KEYDOWN, main_key, 0):
        return False
    send_message(hwnd, WM_KEYUP, main_key, 0)
    for m in reversed(mods):
        send_message(hwnd, WM_KEYUP, m, 0)
    return True

def send_mouse_down(hwnd_str, x, y):
    hwnd = int(hwnd_str)
    return send_message(hwnd, WM_LBUTTONDOWN, MK_LBUTTON, make_lparam(x, y))

def send_mouse_up(hwnd_str, x, y):
    hwnd = int(hwnd_str)
    send_message(hwnd, WM_LBUTTONUP, 0, make_lparam(x, y))
    return True

def send_mouse_move(hwnd_str, x, y):
    hwnd = int(hwnd_str)
    send_message(hwnd, WM_MOUSEMOVE, 0, make_lparam(x, y))
    return True


# Apps whose rendering surface ignores synthetic posted WM_*BUTTON*/WM_MOUSEMOVE
# messages (Paint's WinUI canvas, XAML hosts, some DirectInput consumers) need
# GENUINE mouse input. Same safety contract as send_key_chord: briefly activate
# the bound window, inject real SendInput events at physical screen coords,
# then restore the user's foreground. Returns False when activation is refused
# so the caller falls back to the harmless window-message path (never injects
# into whatever the USER has foreground).
def _genuine_mouse(screen_x, screen_y, events):
    """events: list of (mouse_data, flags) pairs sent in ONE SendInput batch."""
    info = window_at_point(screen_x, screen_y)
    if not info:
        return False
    # window_at_point returns {'hwnd': '<decimal string>', 'child': ...};
    # _activate_window needs the int hwnd.
    try:
        hwnd = int(info['hwnd'])
    except (KeyError, TypeError, ValueError):
        return False
    prev_fg = user32.GetForegroundWindow()
    try:
        if not _activate_window(hwnd):
            return False
        # Recompute after activation in case the point landed elsewhere.
        info2 = window_at_point(screen_x, screen_y)
        if not info2:
            return False
        try:
            hwnd2 = int(info2['hwnd'])
        except (KeyError, TypeError, ValueError):
            return False
        inputs = [_mouse_event(data, flags) for data, flags in events]
        # Warp AFTER activation: SetCursorPos before the activation check would
        # move the cursor even when we refuse to inject.
        if not user32.SetCursorPos(int(screen_x), int(screen_y)):
            return False
        time.sleep(0.02)
        ok = _send_inputs(inputs)
        time.sleep(0.05)
        try:
            if prev_fg and prev_fg != hwnd2 and user32.IsWindow(prev_fg):
                user32.SetForegroundWindow(prev_fg)
        except Exception as exc:
            sys.stderr.write(f'[bridge] _genuine_mouse foreground restore failed: {exc}\n')
        return ok
    except Exception as exc:
        sys.stderr.write(f'[bridge] _genuine_mouse failed: {exc}\n')
        return False


def send_click_genuine(x, y, button='left', count=1):
    """Genuine click at physical screen coords for bound windows whose
    surface ignores posted mouse messages. Screen coords, not client."""
    down_map = {'left': 0x0002, 'right': 0x0008, 'middle': 0x0020}
    up_map = {'left': 0x0004, 'right': 0x0010, 'middle': 0x0040}
    b = str(button).lower()
    down_flag = down_map.get(b, down_map['left'])
    up_flag = up_map.get(b, up_map['left'])

    # One down/up pair per click, sent as separate batches: real double-clicks
    # are two presses inside the system double-click time, not one instantaneous
    # down+up+down+up batch which apps may not register as two clicks.
    x, y = int(x), int(y)
    ok = True
    for i in range(int(count)):
        pair = [(0, down_flag), (0, up_flag)]
        if not _genuine_mouse(x, y, pair):
            ok = False
            break
        if i < int(count) - 1:
            time.sleep(0.05)
    return ok


def send_mouse_gesture(screen_x, screen_y, points, button='left'):
    """Genuine press → move along points → release as ONE SendInput batch.

    points is a list of [x, y] physical screen coords; the first point is the
    press location. Moves use MOUSEEVENTF_ABSOLUTE|MOVE events, NOT
    SetCursorPos: SetCursorPos warps the cursor without generating the raw
    pointer input that modern canvases (Paint's WinUI surface, XAML hosts)
    consume for strokes, so warps land but never draw.
    """
    down_map = {'left': 0x0002, 'right': 0x0008, 'middle': 0x0020}
    up_map = {'left': 0x0004, 'right': 0x0010, 'middle': 0x0040}
    b = str(button).lower()
    down_flag = down_map.get(b, down_map['left'])
    up_flag = up_map.get(b, up_map['left'])

    if not points:
        return False

    def abs_event(ax, ay, extra_flags=0):
        # Normalize to 0-65535 across the virtual screen.
        vx = user32.GetSystemMetrics(76)  # SM_XVIRTUALSCREEN
        vy = user32.GetSystemMetrics(77)  # SM_YVIRTUALSCREEN
        vw = user32.GetSystemMetrics(78)  # SM_CXVIRTUALSCREEN
        vh = user32.GetSystemMetrics(79)  # SM_CYVIRTUALSCREEN
        if vw <= 0 or vh <= 0:
            return None
        nx = int((ax - vx) * 65535 // (vw - 1))
        ny = int((ay - vy) * 65535 // (vh - 1))
        return _abs_mouse_event(nx, ny, extra_flags)

    try:
        info = window_at_point(screen_x, screen_y)
        if not info:
            return False
        try:
            hwnd = int(info['hwnd'])
        except (KeyError, TypeError, ValueError):
            return False
        prev_fg = user32.GetForegroundWindow()
        if not _activate_window(hwnd):
            return False

        seq = []
        # Press at the first point.
        ev = abs_event(int(points[0][0]), int(points[0][1]))
        if ev is None:
            return False
        seq.append(ev)
        seq.append(_mouse_event(0, down_flag))
        # Interpolated absolute moves: ~8 px steps, some apps drop coarse jumps.
        prev_x, prev_y = int(points[0][0]), int(points[0][1])
        for px, py in points[1:]:
            tx, ty = int(px), int(py)
            steps = max(1, max(abs(tx - prev_x), abs(ty - prev_y)) // 8)
            for i in range(1, steps + 1):
                ix = prev_x + (tx - prev_x) * i // steps
                iy = prev_y + (ty - prev_y) * i // steps
                ev = abs_event(ix, iy)
                if ev is None:
                    raise RuntimeError('virtual screen query failed mid-drag')
                seq.append(ev)
            prev_x, prev_y = tx, ty
        seq.append(_mouse_event(0, up_flag))

        ok = _send_inputs(seq)
        time.sleep(0.05)
        try:
            if prev_fg and prev_fg != hwnd and user32.IsWindow(prev_fg):
                user32.SetForegroundWindow(prev_fg)
        except Exception as exc:
            sys.stderr.write(f'[bridge] send_mouse_gesture foreground restore failed: {exc}\n')
        if not ok:
            raise RuntimeError('SendInput batch rejected')
        return True
    except Exception as exc:
        # Never leave a button stuck down.
        sys.stderr.write(f'[bridge] send_mouse_gesture failed: {exc}\n')
        try:
            _send_inputs([_mouse_event(0, up_flag)])
        except Exception as exc2:
            sys.stderr.write(f'[bridge] stuck-button release failed: {exc2}\n')
        return False


def _abs_mouse_event(nx, ny, extra_flags=0):
    # Absolute coords are normalized 0-65535 across the virtual screen
    # (GetSystemMetrics 76-79 origin/size), the MOUSEEVENTF_ABSOLUTE convention.
    inp = _mouse_event(0, 0x8000 | 0x0001 | extra_flags)  # ABSOLUTE | MOVE
    inp.u.mi.dx = int(nx)
    inp.u.mi.dy = int(ny)
    return inp


def _key_lparam(vk, is_up):
    scan = user32.MapVirtualKeyW(int(vk), 0)
    lp = 1 | (scan << 16)
    if is_up:
        lp |= (1 << 30) | (1 << 31)
    return lp


def post_key_name(hwnd_str, name, action='down'):
    kl = str(name).lower()
    vk = VK_NAMES.get(kl)
    if vk is None and len(str(name)) == 1:
        vk, _sh = _char_vk(kl if kl.isalpha() else str(name))
    if not vk:
        return False
    return post_key(hwnd_str, vk, action)


def post_key(hwnd_str, vk, action='down'):
    """PostMessageW(WM_KEYDOWN/UP) with a correct scan-code lParam.

    Async delivery is required for Windows Terminal / ConPTY windows.
    """
    hwnd = int(hwnd_str)
    vk = int(vk)
    up = action == 'up'
    msg = WM_KEYUP if up else WM_KEYDOWN
    PostMessageW(hwnd, msg, vk, _key_lparam(vk, up))
    return True


def post_keys(hwnd_str, keys):
    """PostMessageW a key chord (modifiers down, main down/up, mods up)."""
    hwnd = int(hwnd_str)
    mods = []
    main_vk = None
    extra_shift = 0
    for k in keys:
        kl = str(k).lower()
        if kl in ('win', 'meta', 'command', 'cmd', 'super'):
            return False
        vk = VK_NAMES.get(kl)
        if vk is not None and vk in MODIFIER_VKS:
            if vk not in mods:
                mods.append(vk)
            continue
        if vk is not None:
            main_vk = vk
        elif len(kl) == 1:
            ch = kl if kl.isalpha() else k
            v2, sh = _char_vk(ch)
            if not v2:
                return False
            main_vk = v2
            extra_shift = sh
        else:
            return False
    if not main_vk:
        return False
    for m in mods:
        PostMessageW(hwnd, WM_KEYDOWN, m, _key_lparam(m, False))
    if extra_shift and 0x10 not in mods:
        PostMessageW(hwnd, WM_KEYDOWN, 0x10, _key_lparam(0x10, False))
    PostMessageW(hwnd, WM_KEYDOWN, main_vk, _key_lparam(main_vk, False))
    PostMessageW(hwnd, WM_KEYUP, main_vk, _key_lparam(main_vk, True))
    if extra_shift and 0x10 not in mods:
        PostMessageW(hwnd, WM_KEYUP, 0x10, _key_lparam(0x10, True))
    for m in reversed(mods):
        PostMessageW(hwnd, WM_KEYUP, m, _key_lparam(m, True))
    return True


def client_origin(hwnd_str):
    """Screen coordinates of a window's client-area origin (DPI-aware)."""
    hwnd = int(hwnd_str)
    pt = POINT(0, 0)
    user32.ClientToScreen(hwnd, ctypes.byref(pt))
    return {'x': pt.x, 'y': pt.y}


# ---------------------------------------------------------------------------
# Global input (unbound / foreground mode) — DPI-aware SendInput
# ---------------------------------------------------------------------------

def get_cursor_pos():
    pt = POINT()
    user32.GetCursorPos(ctypes.byref(pt))
    return {'x': pt.x, 'y': pt.y}


def global_move_mouse(x, y):
    return bool(user32.SetCursorPos(int(x), int(y)))


_BUTTON_FLAGS = {
    'left': (0x0002, 0x0004),
    'right': (0x0008, 0x0010),
    'middle': (0x0020, 0x0040),
}


def global_mouse_button(button='left', down=True):
    down_flag, up_flag = _BUTTON_FLAGS.get(str(button).lower(), _BUTTON_FLAGS['left'])
    return _send_inputs([_mouse_event(0, down_flag if down else up_flag)])


def bound_mouse_button(hwnd, button='left', down=True):
    """Press/release at the CURRENT pointer position, but only after the bound
    window is foregrounded. Same activation safety contract as the other
    genuine paths: never inject into whatever the USER has foreground."""
    try:
        h = int(hwnd)
    except (TypeError, ValueError):
        return False
    if not _activate_window(h):
        return False
    down_flag, up_flag = _BUTTON_FLAGS.get(str(button).lower(), _BUTTON_FLAGS['left'])
    return _send_inputs([_mouse_event(0, down_flag if down else up_flag)])


def global_click(x=None, y=None, button='left', modifiers=None):
    if x is not None and y is not None:
        if not user32.SetCursorPos(int(x), int(y)):
            return False
        time.sleep(0.02)
    mods = []
    for m in (modifiers or []):
        ml = str(m).lower()
        if ml in ('ctrl', 'control'):
            mods.append(0x11)
        elif ml == 'shift':
            mods.append(0x10)
        elif ml in ('alt', 'option'):
            mods.append(0x12)
    down_flag, up_flag = _BUTTON_FLAGS.get(str(button).lower(), _BUTTON_FLAGS['left'])
    KEYUP = 0x0002
    inputs = []
    for m in mods:
        inputs.append(_key_event(m, 0, 0))
    inputs.append(_mouse_event(0, down_flag))
    inputs.append(_mouse_event(0, up_flag))
    for m in reversed(mods):
        inputs.append(_key_event(m, 0, KEYUP))
    return _send_inputs(inputs)


def global_wheel(delta=0, horizontal=False):
    """Wheel scroll. delta in clicks; positive = down/left (executor contract)."""
    flag = 0x1000 if horizontal else 0x0800
    data = -int(delta) * 120
    return _send_inputs([_mouse_event(data & 0xFFFFFFFF, flag)])


def global_key(name, action='press'):
    kl = str(name).lower()
    KEYUP = 0x0002
    down = action != 'release'
    vk = VK_NAMES.get(kl)
    shift = 0
    if vk is None:
        if len(str(name)) != 1:
            return False
        vk, shift = _char_vk(kl if kl.isalpha() else str(name))
        if not vk:
            return False
    inputs = []
    if shift & 0x10:
        inputs.append(_key_event(0x10, 0, 0 if down else KEYUP))
    inputs.append(_key_event(vk, 0, 0 if down else KEYUP))
    return _send_inputs(inputs)


def global_keys(parts):
    mods = []
    main_vk = None
    extra_shift = 0
    for part in parts:
        kl = str(part).lower()
        if kl in ('win', 'meta', 'command', 'cmd', 'super'):
            return False
        vk = VK_NAMES.get(kl)
        if vk is not None and vk in MODIFIER_VKS:
            if vk not in mods:
                mods.append(vk)
            continue
        if vk is not None:
            main_vk = vk
        elif len(kl) == 1:
            ch = kl if kl.isalpha() else part
            v2, sh = _char_vk(ch)
            if not v2:
                return False
            main_vk = v2
            extra_shift = sh
        else:
            return False
    if not main_vk:
        return False
    KEYUP = 0x0002
    inputs = []
    for m in mods:
        inputs.append(_key_event(m, 0, 0))
    if extra_shift and 0x10 not in mods:
        inputs.append(_key_event(0x10, 0, 0))
    inputs.append(_key_event(main_vk, 0, 0))
    inputs.append(_key_event(main_vk, 0, KEYUP))
    if extra_shift and 0x10 not in mods:
        inputs.append(_key_event(0x10, 0, KEYUP))
    for m in reversed(mods):
        inputs.append(_key_event(m, 0, KEYUP))
    return _send_inputs(inputs)


def global_type_text(text):
    """Type arbitrary Unicode text with KEYEVENTF_UNICODE SendInput events."""
    KEYUP = 0x0002
    UNICODE = 0x0004
    inputs = []
    for ch in text:
        if ch == '\r':
            continue
        if ch == '\n':
            inputs.append(_key_event(0x0D, 0, 0))
            inputs.append(_key_event(0x0D, 0, KEYUP))
            continue
        if ch == '\t':
            inputs.append(_key_event(0x09, 0, 0))
            inputs.append(_key_event(0x09, 0, KEYUP))
            continue
        units = ch.encode('utf-16-le')
        for i in range(0, len(units), 2):
            code = units[i] | (units[i + 1] << 8)
            inputs.append(_key_event(0, code, UNICODE))
            inputs.append(_key_event(0, code, UNICODE | KEYUP))
    for i in range(0, len(inputs), 200):
        if not _send_inputs(inputs[i:i + 200]):
            return False
    return True


def get_frontmost():
    """Foreground window's process image and name (physical/DPI-aware)."""
    hwnd = int(user32.GetForegroundWindow() or 0)
    buf = ctypes.create_unicode_buffer(512)
    try:
        user32.GetWindowTextW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int]
        user32.GetWindowTextW(hwnd, buf, 512)
    except Exception:
        pass
    pid = DWORD(0)
    if hwnd:
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    exe = ''
    pname = ''
    try:
        kernel32.OpenProcess.argtypes = [DWORD, ctypes.c_bool, DWORD]
        kernel32.OpenProcess.restype = ctypes.c_void_p
        kernel32.QueryFullProcessImageNameW.argtypes = [ctypes.c_void_p, DWORD,
                                                       ctypes.c_void_p, ctypes.POINTER(DWORD)]
        kernel32.QueryFullProcessImageNameW.restype = ctypes.c_bool
        kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
        h = kernel32.OpenProcess(0x1000, False, pid.value)
        if h:
            try:
                pathbuf = ctypes.create_unicode_buffer(1024)
                size = DWORD(1024)
                if kernel32.QueryFullProcessImageNameW(
                        h, 0, ctypes.cast(pathbuf, ctypes.c_void_p), ctypes.byref(size)):
                    exe = pathbuf.value
                    pname = os.path.basename(exe)
            finally:
                kernel32.CloseHandle(h)
    except Exception:
        pass
    return {'hwnd': hwnd, 'exePath': exe, 'appName': pname, 'title': buf.value}


def _process_image(pid):
    try:
        kernel32.OpenProcess.argtypes = [DWORD, ctypes.c_bool, DWORD]
        kernel32.OpenProcess.restype = ctypes.c_void_p
        kernel32.QueryFullProcessImageNameW.argtypes = [ctypes.c_void_p, DWORD,
                                                       ctypes.c_void_p, ctypes.POINTER(DWORD)]
        kernel32.QueryFullProcessImageNameW.restype = ctypes.c_bool
        kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
        h = kernel32.OpenProcess(0x1000, False, pid)
        if not h:
            return ''
        try:
            pathbuf = ctypes.create_unicode_buffer(1024)
            size = DWORD(1024)
            if kernel32.QueryFullProcessImageNameW(
                    h, 0, ctypes.cast(pathbuf, ctypes.c_void_p), ctypes.byref(size)):
                return pathbuf.value
            return ''
        finally:
            kernel32.CloseHandle(h)
    except Exception:
        return ''


def _class_for_hwnd(hwnd):
    buf = ctypes.create_unicode_buffer(256)
    try:
        user32.GetClassNameW(hwnd, buf, 256)
    except Exception:
        return ''
    return buf.value


_INPUT_CHILD_CLASSES = [
    'Windows.UI.Input.InputSite.WindowClass',
    'RichEditD2DPT',
    'RichEdit20W',
    'Edit',
    'Scintilla',
    'Chrome_RenderWidgetHostHWND',
    'TextBox',
    'RichTextBox',
    'Windows.UI.Core.CoreWindow',
]


def window_at_point(x, y):
    """Top-level window under a SCREEN point.

    Used before a bound-window click: a modal dialog is a separate top-level
    window over the bound one, and a click sent to the (disabled) bound window
    silently does nothing. Reporting the covering window lets the caller tell
    the model to act on the dialog instead of guessing.
    """
    try:
        user32.WindowFromPoint.argtypes = [POINT]
        user32.WindowFromPoint.restype = ctypes.c_void_p
        user32.GetAncestor.argtypes = [ctypes.c_void_p, ctypes.c_uint]
        user32.GetAncestor.restype = ctypes.c_void_p
        child = user32.WindowFromPoint(POINT(int(x), int(y)))
        if not child:
            return None
        GA_ROOT = 2
        root = user32.GetAncestor(child, GA_ROOT) or child
        # The child is the window that actually receives the click. A dialog
        # drawn inside the bound window (WinUI content dialog) is a different
        # child HWND than the edit control, so sending the click to the edit
        # control would drop it on a disabled control.
        pt = POINT(0, 0)
        user32.ClientToScreen(child, ctypes.byref(pt))
        return {
            'hwnd': str(int(root)),
            'child': str(int(child)),
            'child_origin': {'x': pt.x, 'y': pt.y},
            'title': _title_for_hwnd(root),
            'pid': _pid_for_hwnd(root),
        }
    except Exception:
        return None


def element_at_point(x, y):
    """UIA element at a SCREEN point plus whether it can be invoked directly.

    Synthetic WM_*BUTTON* messages do not reach every control: a WinUI content
    dialog (the Notepad save prompt) draws inside the window but is driven by
    XAML, so a posted click lands on a disabled control and nothing happens.
    InvokePattern through UIA does work, so the click path uses this to invoke
    the element under the cursor when it supports a pattern, and falls back to
    a posted click when it does not.
    """
    try:
        from pywinauto import Desktop

        el = Desktop(backend='uia').from_point(int(x), int(y))
        if el is None:
            return None

        def patterns_of(elem):
            found = []
            for attr, label in (('iface_invoke', 'invoke'),
                                ('iface_selection_item', 'select'),
                                ('iface_toggle', 'toggle'),
                                ('iface_expand_collapse', 'expand')):
                try:
                    if getattr(elem, attr) is not None:
                        found.append(label)
                except Exception:
                    pass
            return found

        # The point usually lands on inner content (a Text inside the button),
        # so walk up until an element exposes an actionable pattern.
        supported = patterns_of(el)
        hops = 0
        while not supported and hops < 6:
            try:
                parent = el.parent()
            except Exception:
                parent = None
            if parent is None:
                break
            el = parent
            supported = patterns_of(el)
            hops += 1

        info = el.element_info
        try:
            rid = [int(v) for v in (info.runtime_id or [])]
        except Exception:
            rid = None
        return {
            'name': info.name or '',
            'role': info.control_type or '',
            'id': info.automation_id or '',
            'rid': rid,
            'patterns': supported,
            'hops': hops,
        }
    except Exception:
        return None


def resolve_input_child(hwnd_str):
    """Resolve the active input child HWND for a bound window.

    Tabbed WinUI apps (Windows 11 Notepad) keep one RichEdit child per tab;
    hidden tabs stay in EnumChildWindows. Prefer the visible child and the
    same class-priority order the PowerShell resolver uses.
    """
    hwnd = int(hwnd_str)
    found = []
    EnumProc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
    try:
        user32.EnumChildWindows.argtypes = [ctypes.c_void_p, EnumProc, ctypes.c_void_p]

        def cb(child, lp):
            found.append((str(int(child)), _class_for_hwnd(child),
                          bool(user32.IsWindowVisible(child))))
            return True

        user32.EnumChildWindows(hwnd, EnumProc(cb), 0)
    except Exception:
        return {'hwnd': str(hwnd)}
    for cls in _INPUT_CHILD_CLASSES:
        for ch, c, vis in found:
            if c == cls and vis:
                return {'hwnd': ch}
    for cls in _INPUT_CHILD_CLASSES:
        for ch, c, vis in found:
            if c == cls:
                return {'hwnd': ch}
    return {'hwnd': str(hwnd)}


def get_window_process(hwnd_str):
    """Resolve a window's real owning process.

    UWP/Store apps are hosted in an ApplicationFrameWindow owned by
    ApplicationFrameHost.exe; the real app process owns a child
    Windows.UI.Core.CoreWindow. Report that process so authorization matches
    the granted app image.
    """
    hwnd = int(hwnd_str)
    pid = _pid_for_hwnd(hwnd)
    exe = _process_image(pid)
    hosted = False
    if os.path.basename(exe).lower() == 'applicationframehost.exe':
        found = []
        EnumProc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
        try:
            user32.EnumChildWindows.argtypes = [ctypes.c_void_p, EnumProc, ctypes.c_void_p]

            def cb(child, lp):
                if _class_for_hwnd(child) == 'Windows.UI.Core.CoreWindow':
                    cpid = _pid_for_hwnd(child)
                    cexe = _process_image(cpid)
                    if cexe and os.path.basename(cexe).lower() != 'applicationframehost.exe':
                        found.append((cpid, cexe))
                        return False
                return True

            user32.EnumChildWindows(hwnd, EnumProc(cb), 0)
        except Exception:
            pass
        if found:
            pid, exe = found[0]
            hosted = True
    return {'pid': pid, 'exePath': exe, 'hosted': hosted}


def list_displays():
    """Physical monitor rects (bridge process is per-monitor-v2 DPI aware)."""
    displays = []
    MonitorEnumProc = ctypes.WINFUNCTYPE(
        ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p,
        ctypes.POINTER(RECT), ctypes.c_void_p)

    def cb(hmon, hdc, lprc, data):
        r = lprc.contents
        displays.append({'x': r.left, 'y': r.top,
                         'width': r.right - r.left, 'height': r.bottom - r.top})
        return True

    try:
        user32.EnumDisplayMonitors(0, 0, MonitorEnumProc(cb), 0)
    except Exception:
        pass
    if displays:
        # Primary monitor first (origin at desktop 0,0 on Windows).
        displays.sort(key=lambda d: (d['x'] != 0 or d['y'] != 0))
        return displays
    return [{'x': 0, 'y': 0,
             'width': user32.GetSystemMetrics(0),
             'height': user32.GetSystemMetrics(1)}]

# ---------------------------------------------------------------------------
# Accessibility snapshot (UI Automation via pywinauto)
# ---------------------------------------------------------------------------

def snapshot_flat_fallback(win):
    """Flat accessibility snapshot built from a one-shot descendants() query.

    Chromium apps (Chrome, Electron VS Code) don't answer TreeScope_Children
    walks even after their accessibility tree is fully materialized, while a
    single TreeScope_Descendants find_all returns every element. Used only
    when the normal recursive walk comes back empty. Hierarchy is lost, but
    role/name/id/rect/pattern fields survive — everything click_element /
    type_into_element need for name-based targeting.
    """
    # Token budget: this text is embedded in every screenshot response.
    # Role filtering uses the shared module-level INTERACTIVE_ROLES /
    # CONTENT_ROLES sets. Raised from 120 after the flat path became the
    # ONLY tree for Chromium/Electron windows: 120 dropped the lower half of
    # any real page. The budget is still bounded (it is per-screenshot text).
    MAX_NODES = 300

    try:
        descendants = win.descendants()
    except Exception:
        return None

    def build_node(d):
        try:
            ct = d.element_info.control_type or ''
            name = d.element_info.name or ''
            # Keep interactive controls AND content/structure nodes that
            # carry a name (labels, text, cells, headers). The flat path
            # previously dropped every non-interactive node, so on the
            # Chromium/Electron windows that depend on it the model lost
            # all readable text — only clickable chrome survived.
            if ct not in INTERACTIVE_ROLES and not (ct in CONTENT_ROLES and name):
                return None
            rect = d.rectangle()
            w = rect.right - rect.left
            h = rect.bottom - rect.top
            if w <= 0 or h <= 0:
                return None
            # Phase 2.2: carry the RuntimeId so *_id bridge methods can
            # re-resolve THIS element later without relying on automation_id
            # strings (often empty or duplicated). `k` is assigned by the
            # caller in final node order. A missing RuntimeId is NOT fatal:
            # the node is still usable by name/rect targeting, so it is kept
            # with `rid` simply absent (dropping it lost real elements).
            try:
                rid = [int(x) for x in (d.element_info.runtime_id or [])]
            except Exception:
                rid = None
            node = {
                'role': ct, 'name': name,
                'id': d.element_info.automation_id or '',
                'x': rect.left, 'y': rect.top, 'w': w, 'h': h,
                'on': d.is_enabled(),
            }
            if rid:
                node['rid'] = rid
            value = None
            try:
                value = d.get_value()
            except Exception:
                pass
            if value:
                node['v'] = str(value)[:100]
            # Visibility + state are marked, never filtered (same contract
            # as the recursive walk). The flat path previously carried no
            # offscreen flag at all, so scrolled-off content looked live.
            if _is_offscreen(d):
                node['off'] = True
            if ct in INTERACTIVE_ROLES:
                if _is_focused(d):
                    node['focus'] = True
                exp = _expand_state(d)
                if exp is not None:
                    node['exp'] = exp
            # G-UIA-2 fields on the controls that carry them
            if ct in ('Document', 'Edit', 'Text'):
                try:
                    iface_text = d.iface_text
                except Exception:
                    iface_text = None
                if iface_text is not None:
                    try:
                        t = iface_text.DocumentRange.GetText(500)
                        if t:
                            node['text'] = t
                    except Exception:
                        pass
            if ct in ('Tab', 'List'):
                try:
                    iface_selection = d.iface_selection
                    cur = iface_selection.GetCurrentSelection()
                    if cur and cur.Length > 0:
                        sel_names = []
                        for i in range(min(cur.Length, 10)):
                            try:
                                sel_names.append(cur.GetElement(i).CurrentName)
                            except Exception:
                                pass
                        if sel_names:
                            node['selected'] = sel_names
                except Exception:
                    pass
            return node
        except Exception:
            return None

    interactive_nodes = []
    structural_nodes = []
    for d in descendants:
        node = build_node(d)
        if node is None:
            continue
        if node['role'] in INTERACTIVE_ROLES:
            interactive_nodes.append(node)
        else:
            structural_nodes.append(node)

    nodes = (interactive_nodes + structural_nodes)[:MAX_NODES]
    # Phase 2.2: per-snapshot node ids (1-based, unique within THIS snapshot).
    for i, node in enumerate(nodes, 1):
        node['k'] = i
    return nodes if nodes else None

def _nudge_suspended_uwp(hwnd, win):
    """Wake a suspended UWP/packaged app whose UIA tree has collapsed.

    Packaged apps are suspended when they lose focus; Windows then empties
    their UIA tree (descendants() -> 0). A brief SetForegroundWindow nudge
    resumes the process and the tree repopulates. Guarded so it can never
    steal focus from the user: only fires for windows that are visible and
    on a monitor — never for a hidden or minimized window.
    """
    try:
        wr = get_window_rect(str(hwnd))
        if not wr:
            return False
        x, y, w, h = wr['x'], wr['y'], wr['width'], wr['height']
        # Off-monitor or zero-size: leave it.
        if x <= -30000 or y <= -30000 or w <= 0 or h <= 0:
            return False
        if user32.IsIconic(hwnd):
            return False
        try:
            descendants = win.descendants()
        except Exception:
            return False
        # A suspended packaged app can expose a handful of chrome elements
        # while its real content tree is still collapsed, so "thin" (not just
        # empty) counts as suspended. Real windows have dozens of elements.
        if len(descendants) >= 5:
            return False  # tree already alive
        # Resume can take longer than a single 0.6 s wait; SetForegroundWindow
        # also fails silently when the caller lacks foreground rights. The
        # classic unlock is a bare ALT tap (keybd_event) which makes the OS
        # treat this thread as recent input; user focus is restored after.
        prev_fg = user32.GetForegroundWindow()
        try:
            user32.keybd_event(0x12, 0, 0, 0)       # ALT down
            user32.keybd_event(0x12, 0, 0x0002, 0)  # ALT up
        except Exception:
            pass
        woke = False
        for _attempt in range(3):
            user32.SetForegroundWindow(hwnd)
            time.sleep(0.6)
            try:
                if len(win.descendants()) >= 5:
                    woke = True
                    break
            except Exception:
                pass
        # Give the user's foreground back — the nudge must not steal it.
        try:
            if prev_fg and user32.IsWindow(prev_fg):
                user32.SetForegroundWindow(prev_fg)
        except Exception:
            pass
        return woke
    except Exception:
        return False

def resolve_top_window(hwnd):
    """Resolve a top-level hwnd to a pywinauto UIA wrapper.

    Normal path: match against Desktop(backend='uia').windows(). Fallback:
    some hosts (e.g. UWP apps inside ApplicationFrameHost) never appear in
    the desktop's top-level enumeration, so the handle match fails; wrap the
    hwnd directly via UIAWrapper — the element still exists and answers
    descendants()/children() normally.
    """
    try:
        from pywinauto import Desktop
        from pywinauto.controls.uiawrapper import UIAWrapper

        app = Desktop(backend='uia')
        for w in app.windows():
            if w.handle == hwnd:
                return w
    except Exception:
        pass
    try:
        from pywinauto.controls.uiawrapper import UIAWrapper
        from pywinauto.uia_element_info import UIAElementInfo
        return UIAWrapper(UIAElementInfo(hwnd))
    except Exception:
        return None

_RELATED_WINDOW_CAP = 5
_GW_OWNER = 4


def _related_popup_windows(hwnd):
    """Top-level windows related to `hwnd`: popups/menus/dialogs it owns, plus
    other visible top-level windows of the same process (secondary windows).

    These are SEPARATE HWNDs — they never appear under the bound window's
    children()/descendants(), so context menus, dropdowns, tooltips and modal
    dialogs were previously invisible to the accessibility tree entirely.
    Read-only enumeration; bounded by _RELATED_WINDOW_CAP at the call site.
    """
    result = []
    try:
        bound_pid = _pid_for_hwnd(hwnd)
        get_window = user32.GetWindow
        get_window.argtypes = [ctypes.c_void_p, ctypes.c_uint]
        get_window.restype = ctypes.c_void_p

        def cb(h, _):
            try:
                if not h or int(h) == int(hwnd):
                    return True
                if not user32.IsWindowVisible(h):
                    return True
                owner = get_window(h, _GW_OWNER)
                same_proc = (_pid_for_hwnd(h) == bound_pid)
                if int(owner or 0) == int(hwnd) or (not owner and same_proc):
                    r = RECT()
                    user32.GetWindowRect(h, ctypes.byref(r))
                    if r.right - r.left > 0 and r.bottom - r.top > 0:
                        result.append(int(h))
            except Exception:
                pass
            return True

        user32.EnumWindows(WNDENUMPROC(cb), 0)
    except Exception:
        pass
    return result


def accessibility_snapshot(hwnd_str, max_depth=10):
    """Snapshot the bound window's UIA tree as a pruned node list.

    Returns None when the tree cannot be walked at all (reason goes to
    stderr, where the TS client keeps a diagnostics tail). Per-node COM
    failures during the walk are skipped and tallied — never silent.
    A hard element budget caps the output; when it is hit, a marker node is
    appended that tells the model how to recover (scroll / get_current_state).
    """
    try:
        from pywinauto import Desktop
        from pywinauto.controls.uiawrapper import UIAWrapper

        hwnd = int(hwnd_str)
        win = resolve_top_window(hwnd)
        if win is None:
            return None
        # Suspended UWP apps expose an empty tree until resumed.
        _nudge_suspended_uwp(hwnd, win)

        # Walker-break cooldown: this hwnd's provider recently failed child
        # navigation (marker set below) — use the flat path until the
        # cooldown expires, then retry the recursive walk. A PERMANENT lock
        # was wrong: Chromium/Electron materialize their accessibility tree
        # asynchronously after the first UIA client connects, so a window
        # that answered nothing on snapshot #1 usually answers fully on
        # snapshot #2. A one-way switch froze those apps into a flat,
        # hierarchy-less tree for the whole bridge-process lifetime.
        if _FLAT_WALK_ONLY.get(hwnd, 0) > time.monotonic():
            flat = snapshot_flat_fallback(win)
            return flat if flat else None

        # Hard node budget (Windows-MCP-style TreeElementBudget): this text is
        # embedded in every screenshot response, so an unbounded walk on a
        # dense UI can flood it. When the budget is hit the walk stops early
        # and a truncation marker node is appended below.
        element_budget = [500]
        budget_hit = [False]
        walk_errors = []
        # Phase 2.2: per-snapshot node id counter — unique within THIS
        # snapshot; ids are never meaningful across snapshots.
        node_counter = [0]

        def walk(element, depth):
            if depth >= max_depth:
                return []
            nodes = []
            try:
                children = element.children()
            except Exception as e:
                walk_errors.append(f'{type(e).__name__} at depth {depth}')
                return []
            for child in children:
                try:
                    ct = child.element_info.control_type or ''
                    name = child.element_info.name or ''
                    auto_id = child.element_info.automation_id or ''
                    rect = child.rectangle()
                    w = rect.right - rect.left
                    h = rect.bottom - rect.top
                    # Skip zero-size elements (minimized, hidden, never-rendered).
                    # Filter only on size here; per-node visibility is read via
                    # IsOffscreen below and MARKED (never filtered) so the
                    # agent can scroll to content that exists out of view.
                    if w <= 0 or h <= 0:
                        continue
                    if element_budget[0] <= 0:
                        budget_hit[0] = True
                        return nodes
                    element_budget[0] -= 1
                    enabled = child.is_enabled()
                    off = _is_offscreen(child)
                    value = None
                    try:
                        value = child.get_value()
                    except Exception:
                        pass
                    sub = walk(child, depth + 1)
                    # Keep interactive controls, anything with children (it
                    # structures the tree), and named content/structure nodes
                    # (text labels, cells, headers, images) so the tree is a
                    # real accessibility tree rather than only clickables.
                    if ct in INTERACTIVE_ROLES or sub or (ct in CONTENT_ROLES and name):
                        # Phase 2.2: k identifies the node within THIS snapshot
                        # (per-snapshot identity — elements die between calls,
                        # so ids are never reused across snapshots); rid is the
                        # UIA RuntimeId, consumed by the *_id action methods.
                        node_counter[0] += 1
                        try:
                            rid = [int(x) for x in (child.element_info.runtime_id or [])]
                        except Exception:
                            rid = None
                        node = {
                            'k': node_counter[0],
                            'role': ct, 'name': name, 'id': auto_id,
                            'x': rect.left, 'y': rect.top, 'w': w, 'h': h,
                            'on': enabled,
                        }
                        if rid:
                            node['rid'] = rid
                        if off and ct not in ('Edit', 'Document'):
                            # Carve-outs: a focused Edit with a scrolled caret
                            # reports IsOffscreen while being the primary
                            # target; Document content is virtualized text.
                            node['off'] = True
                        if value:
                            node['v'] = str(value)[:100]
                        # Focus + expand/collapse state are read only for
                        # interactive roles (one COM property read each) so
                        # the walk stays cheap on dense pages.
                        if ct in INTERACTIVE_ROLES:
                            if _is_focused(child):
                                node['focus'] = True
                            exp_state = _expand_state(child)
                            if exp_state is not None:
                                node['exp'] = exp_state
                        # G-UIA-2: pull UIA pattern data so the agent can read
                        # document state without a screenshot. TextPattern for
                        # Document/Edit, SelectionPattern for Tab/List controls.
                        try:
                            iface_text = child.iface_text
                        except Exception:
                            iface_text = None
                        if iface_text is not None:
                            try:
                                t = iface_text.DocumentRange.GetText(500)
                                if t:
                                    node['text'] = t
                            except Exception:
                                pass
                            try:
                                sel = iface_text.GetSelection()
                                if sel and sel.Length > 0:
                                    parts = []
                                    for i in range(min(sel.Length, 5)):
                                        try:
                                            parts.append(sel.GetElement(i).GetText(200))
                                        except Exception:
                                            pass
                                    # Caret-only selections report Length > 0 but no
                                    # text; sel='' is pure noise for the model.
                                    joined = ''.join(parts)
                                    if joined:
                                        node['selText'] = joined
                            except Exception:
                                pass
                        try:
                            iface_selection = child.iface_selection
                        except Exception:
                            iface_selection = None
                        if iface_selection is not None and ct in ('Tab', 'List', 'ListView', 'Tree'):
                            try:
                                cur = iface_selection.GetCurrentSelection()
                                if cur and cur.Length > 0:
                                    sel_names = []
                                    for i in range(min(cur.Length, 10)):
                                        try:
                                            sel_names.append(cur.GetElement(i).CurrentName)
                                        except Exception:
                                            pass
                                    if sel_names:
                                        node['selected'] = sel_names
                            except Exception:
                                pass
                        if sub:
                            node['c'] = sub
                        nodes.append(node)
                except Exception as e:
                    walk_errors.append(f'{type(e).__name__} on {ct or "?"} at depth {depth}')
                    continue
            return nodes

        def count_tree(nodes):
            return sum(1 + count_tree(n.get('c', [])) for n in nodes)

        tree = walk(win, 0)
        if walk_errors:
            sys.stderr.write(
                f'[bridge] accessibility_snapshot: {len(walk_errors)} nodes skipped: '
                + '; '.join(walk_errors[:5])
                + (' …' if len(walk_errors) > 5 else '') + '\n')
        if budget_hit[0]:
            tree.append({
                'k': -1,  # sentinel: the truncation note is not a real element
                'role': 'Note',
                'name': 'Accessibility tree truncated: element budget (500) reached. '
                        'Content below the cut is missing. Use get_current_state for a '
                        'derived summary, or scroll to bring more content onscreen, '
                        'then re-capture.',
                'id': '', 'x': 0, 'y': 0, 'w': 0, 'h': 0, 'on': True,
            })
        # Decide the BOUND window's representation first, then append related
        # top-level windows — otherwise popups would inflate count_tree and
        # wrongly suppress the flat fallback for a genuinely thin bound tree.
        if count_tree(tree) >= 10:
            # Recursive walk is healthy again — clear any stale cooldown so
            # a transient thin walk does not keep this hwnd on the flat path.
            _FLAT_WALK_ONLY.pop(hwnd, None)
            result = tree
        else:
            # Thin-or-empty children() walk: Chromium apps (Chrome, Electron VS
            # Code) expose their window chrome but not the content tree to
            # TreeScope_Children navigation, while a one-shot descendants()
            # query returns everything. Use the flat rebuild when it finds more.
            flat = snapshot_flat_fallback(win)
            if flat and count_tree(flat) > count_tree(tree):
                # Phase 2.5: a window with real content (>= 5 elements via
                # descendants()) whose child walk came back thin is a broken
                # provider — put this hwnd on a flat-walk COOLDOWN (per-hwnd,
                # expires, retried) rather than a permanent lock, because
                # Chromium/Electron materialize their tree asynchronously.
                try:
                    if len(win.descendants()) >= 5:
                        _FLAT_WALK_ONLY[hwnd] = (time.monotonic()
                                                 + _FLAT_WALK_RETRY_SECONDS)
                except Exception:
                    pass
                result = flat
            else:
                result = tree

        # Related top-level windows (context menus, dropdowns, tooltips, modal
        # dialogs, secondary windows) live in separate HWNDs and are invisible
        # to the bound window's child walk. Append their trees so the model can
        # see what is open over/alongside the bound window. Best-effort and
        # bounded by the same element budget as the primary walk.
        if result is not None and not budget_hit[0]:
            appended = 0
            for r_hwnd in _related_popup_windows(hwnd):
                if appended >= _RELATED_WINDOW_CAP or element_budget[0] <= 0:
                    break
                try:
                    rwin = resolve_top_window(r_hwnd)
                    if rwin is None:
                        continue
                    rtree = walk(rwin, 0)
                    if not rtree:
                        continue
                    rr = get_window_rect(str(r_hwnd)) or {}
                    root = {
                        'role': 'Window',
                        'name': _title_for_hwnd(r_hwnd),
                        'id': '',
                        'x': rr.get('x', 0), 'y': rr.get('y', 0),
                        'w': rr.get('width', 0), 'h': rr.get('height', 0),
                        'on': True,
                        # Separate HWND: its pixels are not in the bound
                        # window's screenshot, so its nodes carry no usable
                        # click coordinates. TS renders it without bounds.
                        'popup': True,
                    }
                    root['c'] = rtree
                    result.append(root)
                    appended += 1
                except Exception as e:
                    walk_errors.append(f'{type(e).__name__} on related window')

        return result if result else None
    except Exception as e:
        # Diagnosed, not swallowed: the TS client keeps a stderr tail and
        # operators read it when every snapshot comes back empty.
        sys.stderr.write(
            f'[bridge] accessibility_snapshot failed: {type(e).__name__}: {e}\n')
        return None

# ---------------------------------------------------------------------------
# Find edit child (for text input targeting)
# ---------------------------------------------------------------------------
def find_edit_child(hwnd_str):
    """Find the best edit control child using UI Automation."""
    try:
        from pywinauto import Desktop
        hwnd = int(hwnd_str)
        app = Desktop(backend='uia')
        for w in app.windows():
            if w.handle == hwnd:
                # Find first Edit or Document control
                for child in w.descendants():
                    try:
                        ct = child.element_info.control_type
                        if ct in ('Edit', 'Document'):
                            return str(child.handle) if child.handle else None
                    except Exception:
                        continue
                break
    except Exception:
        pass
    return None

# ---------------------------------------------------------------------------
# Element-targeted UIA actions (InvokePattern / ValuePattern)
# ---------------------------------------------------------------------------
def _uia_find_element(win, automation_id):
    """Find a descendant of `win` by exact automation_id (the same semantics
    as the old PowerShell AutomationIdProperty PropertyCondition lookup)."""
    for d in win.descendants():
        try:
            if (d.element_info.automation_id or '') == automation_id:
                return d
        except Exception:
            continue
    return None


# ---------------------------------------------------------------------------
# Element identity: RuntimeId re-resolution (Phase 2.2, Touchpoint tier-4 port)
# ---------------------------------------------------------------------------
# The snapshot in this process is one-shot and stateless: it cannot hand a
# live element pointer to the next call. Instead every snapshot node carries
# its UIA RuntimeId, and the *_id action methods below RE-RESOLVE that id by
# re-walking the bound window with a bounded DFS. Touchpoint's 4-tier chain
# (cache map + liveness probe + ElementFromHandle + bounded DFS) collapses
# into this single walk when there is no cross-call cache to consult.
_RID_DFS_NODE_CAP = 10000  # same bound as Touchpoint's re-resolution walk

# Phase 2.5: walker-break lock (Windows-MCP uia/controls.py port). Some
# providers (Chromium/Electron) answer a one-shot descendants() query but
# return nothing for TreeScope_Children navigation. Once a window proves
# broken that way, the bound hwnd is recorded here and every later snapshot
# of it skips the doomed recursive walk — a one-way, per-hwnd switch.
# hwnd -> monotonic deadline. A window that answers descendants() but not
# children() navigation is walked flat until the deadline, after which the
# recursive walk is retried (providers usually recover once their tree has
# been materialized by the first UIA connection).
_FLAT_WALK_ONLY = {}
_FLAT_WALK_RETRY_SECONDS = 5.0


def _element_runtime_id(elem):
    """Normalized RuntimeId ([int, ...]) or None when unreadable."""
    try:
        return [int(x) for x in (elem.element_info.runtime_id or [])]
    except Exception:
        return None


def _find_by_runtime_id(win, target_rid):
    """Bounded DFS from `win` matching the element whose RuntimeId equals
    `target_rid`. Walk order mirrors the snapshot walk so the id sequence is
    deterministic. Cyclic-provider guard (Phase 2.3): a child whose RuntimeId
    equals any ANCESTOR's is skipped — Edge <select> providers report
    themselves as their own parent and would recurse forever.
    """
    if not target_rid:
        return None
    target = [int(x) for x in target_rid]
    visited = 0

    def dfs(elem, ancestor_ids):
        nonlocal visited
        visited += 1
        if visited > _RID_DFS_NODE_CAP:
            raise StopIteration  # budget exceeded — abort the whole walk
        rid = _element_runtime_id(elem)
        if rid is not None and rid == target:
            return elem
        if rid is not None and rid in ancestor_ids:
            return None  # cyclic provider: never descend into yourself
        try:
            children = elem.children()
        except Exception:
            return None
        child_ancestors = ancestor_ids + ([rid] if rid else [])
        for c in children:
            found = dfs(c, child_ancestors)
            if found is not None:
                return found
        return None

    try:
        return dfs(win, [])
    except StopIteration:
        return None
    except Exception:
        return None


def _resolve_by_rid(hwnd_str, rid):
    """Resolve the bound window + the element identified by RuntimeId.
    Returns (win, elem) or (None, reason-string)."""
    try:
        hwnd = int(hwnd_str)
    except Exception:
        return None, 'invalid hwnd'
    win = resolve_top_window(hwnd)
    if win is None:
        return None, 'window not found'
    _nudge_suspended_uwp(hwnd, win)
    el = _find_by_runtime_id(win, rid)
    if el is None:
        # Elements shown by the snapshot from related popup windows (modal
        # dialogs, menus) live in separate HWNDs — invisible to the bound
        # window's child walk. Search those too, otherwise the model is shown
        # ids that no action can resolve.
        for r_hwnd in _related_popup_windows(hwnd):
            rwin = resolve_top_window(r_hwnd)
            if rwin is None:
                continue
            el = _find_by_runtime_id(rwin, rid)
            if el is not None:
                return el, None
    if el is None:
        return None, ('element with RuntimeId %s not found — the UI changed since '
                      'the last snapshot; re-capture accessibility_snapshot' % (rid,))
    return el, None


def _uia_invoke_rid(hwnd_str, rid):
    """InvokePattern.Invoke on the element with the given RuntimeId."""
    el, err = _resolve_by_rid(hwnd_str, rid)
    if el is None:
        sys.stderr.write(f'[bridge] uia_invoke_id failed: {err}\n')
        return False
    try:
        el.iface_invoke.Invoke()
        return True
    except Exception as e:
        sys.stderr.write(f'[bridge] uia_invoke_id: InvokePattern unavailable: {e}\n')
        return False


def _uia_set_value_rid(hwnd_str, rid, value):
    """ValuePattern.SetValue on the element with the given RuntimeId."""
    el, err = _resolve_by_rid(hwnd_str, rid)
    if el is None:
        sys.stderr.write(f'[bridge] uia_set_value_id failed: {err}\n')
        return False
    try:
        el.iface_value.SetValue(str(value))
        return True
    except Exception as e:
        sys.stderr.write(f'[bridge] uia_set_value_id: ValuePattern unavailable: {e}\n')
        return False


# ---------------------------------------------------------------------------
# Pattern interactions (Phase 3.1 — Touchpoint _PATTERN_MAP, the 5 we take)
# ---------------------------------------------------------------------------

def _pattern_act(hwnd_str, rid, act):
    """Run one pattern action on the element with the given RuntimeId.

    act is (attr-name, method-name, args) resolved on a pywinauto wrapper;
    a missing or failing pattern returns False with the reason on stderr
    (diagnosed, not swallowed).
    """
    el, err = _resolve_by_rid(hwnd_str, rid)
    if el is None:
        sys.stderr.write(f'[bridge] pattern action failed: {err}\n')
        return False
    attr, meth, args = act
    try:
        iface = getattr(el, attr)
        getattr(iface, meth)(*args)
        return True
    except AttributeError:
        sys.stderr.write(f'[bridge] pattern action: element has no {attr}\n')
        return False
    except Exception as e:
        sys.stderr.write(f'[bridge] pattern action {attr}.{meth} failed: {e}\n')
        return False


def _pattern_expand(hwnd_str, rid, expand):
    return _pattern_act(hwnd_str, rid, ('iface_expand_collapse',
                                        'Expand' if expand else 'Collapse', ()))


def _pattern_toggle(hwnd_str, rid):
    return _pattern_act(hwnd_str, rid, ('iface_toggle', 'Toggle', ()))


def _pattern_select(hwnd_str, rid):
    return _pattern_act(hwnd_str, rid, ('iface_selection_item', 'Select', ()))


def _pattern_scroll_into_view(hwnd_str, rid):
    return _pattern_act(hwnd_str, rid, ('iface_scroll_item', 'ScrollIntoView', ()))


def _pattern_set_range(hwnd_str, rid, value):
    return _pattern_act(hwnd_str, rid, ('iface_range_value', 'SetValue',
                                        (float(value),)))


def _uia_find_element_anywhere(hwnd, win, automation_id):
    """Find a descendant by automation_id in the bound window, then in the
    related popup windows the accessibility snapshot also exposes."""
    el = _uia_find_element(win, automation_id)
    if el is not None:
        return el
    for r_hwnd in _related_popup_windows(hwnd):
        rwin = resolve_top_window(r_hwnd)
        if rwin is None:
            continue
        el = _uia_find_element(rwin, automation_id)
        if el is not None:
            return el
    return None


def uia_invoke(hwnd_str, automation_id):
    """InvokePattern.Invoke on the descendant with the given automation_id.

    Replaces uiAutomation.ts's title-matched PowerShell clickElement: same
    long-lived process as every other UIA call, hwnd-addressed, no PS cold
    start and no fragile title lookup. Returns False when the window or the
    element cannot be resolved or carries no InvokePattern.
    """
    try:
        hwnd = int(hwnd_str)
        win = resolve_top_window(hwnd)
        if win is None:
            return False
        _nudge_suspended_uwp(hwnd, win)
        el = _uia_find_element_anywhere(hwnd, win, automation_id)
        if el is None:
            return False
        el.iface_invoke.Invoke()
        return True
    except Exception:
        return False


def click_element_center(hwnd_str, x, y):
    """Left-click at PHYSICAL screen coords inside the bound window.

    Used by clickElement's rect-center fallback: the accessibility snapshot
    exposes physical BoundingRect coordinates, and with per-monitor-v2 DPI
    active the WM_LBUTTONDOWN lParam must be client-relative PHYSICAL pixels.
    The legacy TS-side conversion (screen minus NC offset) is only correct at
    100% scaling; GetWindowRect/ClientToScreen pair stays physical under
    per-monitor-v2, so dividing the screen-space delta by the window's DPI
    scale would be wrong — instead the NC offset itself is measured here via
    the same physical APIs, keeping the whole chain physical.
    """
    hwnd = int(hwnd_str)
    if not user32.IsWindow(hwnd):
        return False
    wr = RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(wr))
    pt = POINT(0, 0)
    user32.ClientToScreen(hwnd, ctypes.byref(pt))
    dx = pt.x - wr.left
    dy = pt.y - wr.top
    lp = make_lparam(int(x) - dx, int(y) - dy)
    if not send_message(hwnd, WM_LBUTTONDOWN, MK_LBUTTON, lp):
        return False
    send_message(hwnd, WM_LBUTTONUP, MK_LBUTTON, lp)
    return True


def uia_set_value(hwnd_str, automation_id, value):
    """ValuePattern.SetValue on the descendant with the given automation_id.

    Same rationale as uia_invoke: replaces uiAutomation.ts's title-matched
    PowerShell setValue. Returns False when no element matches or the match
    exposes no ValuePattern (read-only controls raise a COM error -> False).
    """
    try:
        hwnd = int(hwnd_str)
        win = resolve_top_window(hwnd)
        if win is None:
            return False
        _nudge_suspended_uwp(hwnd, win)
        el = _uia_find_element_anywhere(hwnd, win, automation_id)
        if el is None:
            return False
        el.iface_value.SetValue(str(value))
        return True
    except Exception:
        return False


# ---------------------------------------------------------------------------
# Clipboard paste (for large text)
# ---------------------------------------------------------------------------
def paste_text(hwnd_str, text):
    """Set clipboard + send Ctrl+V via SendMessage."""
    import ctypes
    # Set clipboard
    CF_UNICODETEXT = 13
    user32.OpenClipboard(0)
    user32.EmptyClipboard()
    data = text.encode('utf-16-le') + b'\x00\x00'
    h = kernel32.GlobalAlloc(0x0002, len(data))  # GMEM_MOVEABLE
    ptr = kernel32.GlobalLock(h)
    ctypes.memmove(ptr, data, len(data))
    kernel32.GlobalUnlock(h)
    user32.SetClipboardData(CF_UNICODETEXT, h)
    user32.CloseClipboard()
    # Send Ctrl+V
    send_keys_combo(hwnd_str, ['ctrl', 'v'])
    return True

# ---------------------------------------------------------------------------
# Clipboard read/write
# ---------------------------------------------------------------------------
CF_UNICODETEXT = 13
GMEM_MOVEABLE = 0x0002

def _open_clipboard(retries=10):
    """OpenClipboard fails while another process holds it; retry briefly.

    Returns True on success. Every caller must CloseClipboard in a finally.
    """
    import time
    for _ in range(retries):
        if user32.OpenClipboard(0):
            return True
        time.sleep(0.01)
    return False

def clipboard_read():
    """Current CF_UNICODETEXT, or '' when the clipboard is empty/not text."""
    if not _open_clipboard():
        raise RuntimeError('OpenClipboard failed; another process holds it')
    try:
        handle = user32.GetClipboardData(CF_UNICODETEXT)
        if not handle:
            return ''
        ptr = kernel32.GlobalLock(handle)
        if not ptr:
            return ''
        try:
            return ctypes.wstring_at(ptr)
        finally:
            kernel32.GlobalUnlock(handle)
    finally:
        user32.CloseClipboard()

def clipboard_write(text):
    """Replace the clipboard with `text` as CF_UNICODETEXT."""
    if not _open_clipboard():
        raise RuntimeError('OpenClipboard failed; another process holds it')
    try:
        user32.EmptyClipboard()
        data = text.encode('utf-16-le') + b'\x00\x00'
        handle = kernel32.GlobalAlloc(GMEM_MOVEABLE, len(data))
        if not handle:
            raise RuntimeError('GlobalAlloc failed')
        ptr = kernel32.GlobalLock(handle)
        if not ptr:
            kernel32.GlobalFree(handle)
            raise RuntimeError('GlobalLock failed')
        try:
            ctypes.memmove(ptr, data, len(data))
        finally:
            kernel32.GlobalUnlock(handle)
        if not user32.SetClipboardData(CF_UNICODETEXT, handle):
            # SetClipboardData takes ownership on success only.
            kernel32.GlobalFree(handle)
            raise RuntimeError('SetClipboardData failed')
    finally:
        user32.CloseClipboard()
    return True

# ---------------------------------------------------------------------------
# Mouse wheel scroll (WM_MOUSEWHEEL / WM_MOUSEHWHEEL)
# ---------------------------------------------------------------------------
WM_MOUSEWHEEL = 0x020A
WM_MOUSEHWHEEL = 0x020E

# ClientToScreen for screen coords in lParam
user32.ClientToScreen.argtypes = [ctypes.c_void_p, ctypes.POINTER(POINT)]
user32.ClientToScreen.restype = ctypes.c_bool

def send_mouse_wheel(hwnd_str, x=None, y=None, delta=0, horizontal=False):
    """Send mouse wheel scroll at client coordinates (x, y).
    delta: positive = up/right, negative = down/left. In "clicks" (1 click = 120 units).
    x/y default to the centre of the client area, so a caller that only has a
    window handle (the bound-scroll path) needs no rect round-trip.
    """
    hwnd = int(hwnd_str)
    msg = WM_MOUSEHWHEEL if horizontal else WM_MOUSEWHEEL
    wheel_delta = int(delta) * 120
    if x is None or y is None:
        cr = RECT()
        if not user32.GetClientRect(hwnd, ctypes.byref(cr)):
            return False
        x = (cr.right - cr.left) // 2
        y = (cr.bottom - cr.top) // 2
    # Convert client coords to screen coords for lParam
    pt = POINT(int(x), int(y))
    user32.ClientToScreen(hwnd, ctypes.byref(pt))
    # wParam: high word = delta (signed short), low word = modifier keys (0)
    wparam = ctypes.c_void_p(wheel_delta << 16)
    # lParam: screen coords
    lparam = ctypes.c_void_p((pt.y << 16) | (pt.x & 0xFFFF))
    send_message(hwnd, msg, wparam, lparam)
    return True

# ---------------------------------------------------------------------------
# Compact current-state snapshot (G-UIA-3)
# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# Generic structured UI state extraction.
#
# Everything below derives from UIA ControlTypes, patterns and properties
# only — there are deliberately NO application-name checks. The same code
# path serves Win32, WinUI/XAML, UWP, Electron, Chromium, terminal and
# document apps alike. Result fields are omitted when the UIA tree does
# not provide them; values are never fabricated.
# ---------------------------------------------------------------------------

# Dirty-marker suffixes some editors concatenate onto tab/window titles.
_TITLE_DIRTY_SUFFIXES = ('. Modified.', '. Unmodified.')

# UIA property IDs (pywinauto 0.6.9 does not expose them as constants)
_UIA_IS_SELECTED = 30022   # SelectionItemPattern.IsSelected
_UIA_EXPAND_STATE = 30051  # ExpandCollapsePattern.ExpandCollapseState

# Roles surfaced in the flat `actionable` target list.
_ACTIONABLE_ROLES = {'Button', 'TabItem', 'MenuItem', 'ListItem', 'CheckBox',
                     'RadioButton', 'Hyperlink', 'ComboBox', 'Edit', 'SplitButton',
                     'DataGrid', 'Calendar'}

# Single source of truth for "interactive" control types. Both the recursive
# walk (accessibility_snapshot) and the flat fallback (snapshot_flat_fallback)
# previously carried their own disagreeing literals; they must agree because
# a control clickable through one path but invisible to the other silently
# breaks click_element targeting.
INTERACTIVE_ROLES = {'Button', 'Edit', 'ComboBox', 'CheckBox', 'RadioButton',
                     'MenuItem', 'Menu', 'MenuBar', 'Hyperlink', 'Slider',
                     'Tab', 'TabItem', 'List', 'ListItem', 'Document',
                     'TreeItem', 'DataItem', 'ToolBar', 'SplitButton',
                     # Legacy/structural interactive types the pre-bridge
                     # PowerShell walker also surfaced. Without them a
                     # ScrollBar-heavy legacy app or a bare Tree/Spinner
                     # reported nothing until an interactive descendant
                     # existed beneath it.
                     'DataGrid', 'ScrollBar', 'Tree', 'Spinner',
                     'ToggleButton',
                     # Date pickers are clickable interactive surfaces.
                     'Calendar'}

# Non-interactive roles that still carry meaning the model needs to SEE:
# static labels, document text, table cells/headers/rows, images, tooltips
# and status/progress surfaces. These were previously dropped entirely, so
# the tree read as a grid of buttons with no surrounding text or structure.
# A content node is only kept when it has a name (or children) — a nameless
# Pane/Group would just be noise — which is enforced by the walk.
CONTENT_ROLES = {'Text', 'Image', 'Group', 'Pane', 'Header', 'HeaderItem',
                 'Cell', 'Row', 'Table', 'TitleBar', 'ToolTip', 'StatusBar',
                 'ProgressBar', 'Separator', 'Custom', 'Window', 'Unknown'}

_UIA_IS_OFFSCREEN = 30007  # IsOffscreen (UIA property id, not in pywinauto 0.6.9)

# RuntimeId property (UIA_RuntimeIdPropertyId) — element identity, Phase 2.2.
# Read raw like IsOffscreen because pywinauto 0.6.9 does not expose it either.
_UIA_RUNTIME_ID = 30000

# Per-monitor-v2 DPI awareness for the bridge process (Phase 2.4). The value
# is DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2; declared as a raw context
# handle because user32.SetProcessDpiAwarenessContext has no ctypes wart.
_DPI_CONTEXT_PER_MONITOR_AWARE_V2 = -4
user32.GetDpiForWindow = getattr(user32, 'GetDpiForWindow', None)
if user32.GetDpiForWindow is not None:
    user32.GetDpiForWindow.restype = ctypes.c_uint
    user32.GetDpiForWindow.argtypes = [ctypes.c_void_p]


def _window_scale(hwnd):
    """Physical→logical scale for the given window's monitor (96 dpi = 1.0).

    GetDpiForWindow needs Windows 10 1607+; on older systems GetDpiForSystem
    is tried, then a neutral 1.0. Only used by the rect-center click fallback
    below — elsewhere coordinates are already physical and consistent.
    """
    try:
        dpi = (user32.GetDpiForWindow(hwnd) if user32.GetDpiForWindow
               else user32.GetDpiForSystem())
        if dpi and dpi > 0:
            return dpi / 96.0
    except Exception:
        pass
    return 1.0


def _is_offscreen(elem):
    """IsOffscreen via the raw UIA property, guarded per element.

    Marked, never filtered: for a screenshot-driven agent "this tab exists
    but is scrolled out of view" is the actionable fact. A failed read must
    not kill the node (the zero-size filter remains the hard gate), so this
    catches broadly by design.
    """
    try:
        return bool(elem.element_info._element.GetCurrentPropertyValue(_UIA_IS_OFFSCREEN))
    except Exception:
        return False


def _repair_strings(obj):
    """Replace lone UTF-16 surrogates and private-use characters with U+FFFD.

    json.dumps escapes a lone surrogate into the response line and a
    downstream JSON parser then rejects the WHOLE response — one emoji in a
    window title would kill every bridge call. Repairing at the response
    boundary is cheaper than losing the call. PUA codepoints render as
    nothing useful to the model and are repaired alongside.
    """
    if isinstance(obj, str):
        out = []
        for ch in obj:
            cp = ord(ch)
            if 0xD800 <= cp <= 0xDFFF or 0xE000 <= cp <= 0xF8FF:
                out.append('\ufffd')
            else:
                out.append(ch)
        return ''.join(out)
    if isinstance(obj, dict):
        return {k: _repair_strings(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_repair_strings(v) for v in obj]
    return obj


def _strip_dirty_suffix(name):
    for suffix in _TITLE_DIRTY_SUFFIXES:
        if name.endswith(suffix):
            return name[:-len(suffix)]
    return name


def _is_selected(elem):
    """SelectionItemPattern.IsSelected via the raw UIA property."""
    try:
        return bool(elem.element_info._element.GetCurrentPropertyValue(_UIA_IS_SELECTED))
    except Exception:
        return False


def _expand_state(elem):
    """ExpandCollapsePattern.ExpandCollapseState (0=collapsed, 1=expanded)."""
    try:
        return int(elem.iface_expand_collapse.CurrentExpandCollapseState)
    except Exception:
        pass
    try:
        return int(elem.element_info._element.GetCurrentPropertyValue(_UIA_EXPAND_STATE))
    except Exception:
        return None


def _is_focused(elem):
    try:
        return bool(elem.has_keyboard_focus())
    except Exception:
        return False


def _rect_ok(elem):
    """True when the element reports a non-degenerate bounding rect."""
    try:
        r = elem.rectangle()
        return r.width() > 0 and r.height() > 0
    except Exception:
        return False


def extract_tabs(scan):
    """Tab strip state from TabItems (SelectionItemPattern), with a
    SelectionPattern container fallback for hosts that don't enumerate
    individual TabItems or don't set IsSelected on them."""
    items = [{'title': _strip_dirty_suffix(t['name']), 'selected': t['selected']}
             for t in scan['tab_items'][:30]]
    selected_names = [t['name'] for t in scan['tab_items'][:30] if t['selected']]
    if not selected_names:
        # Chromium/Electron set IsSelected=False on every TabItem but expose
        # the active tab through the Tab container's SelectionPattern.
        root = scan['tabs_root']
        if root is not None:
            try:
                sel = root.iface_selection.GetCurrentSelection()
                if sel and sel.Length:
                    for i in range(min(sel.Length, 10)):
                        try:
                            nm = sel.GetElement(i).CurrentName or ''
                            if nm:
                                selected_names.append(nm)
                        except Exception:
                            pass
            except Exception:
                pass
    if items and selected_names:
        # Pass 1 — exact normalized match only. UIA commonly reports several
        # TabItems as IsSelected=True (multi-select quirk on tab controls),
        # so the per-tab flag alone over-marks. Substring matching makes
        # this worse: short titles ("system_prompt = (") are contained in
        # many other titles. Exact matches are trustworthy as-is.
        exact = False
        for it in items:
            it['selected'] = _names_match(it['title'], selected_names,
                                          exact_only=True)
            if it['selected']:
                exact = True
        # Pass 2 — only when nothing matched exactly: allow containment,
        # but elect a single winner (the longest overlap with a selected
        # name) instead of marking every overlapping item.
        if not exact:
            import re as _re2
            norm = lambda s: _re2.sub(r'\s+', ' ', (s or '')).strip().lower()
            best_item = None
            best_overlap = 0
            for it in items:
                t = norm(it['title'])
                if not t:
                    continue
                for cn_raw in selected_names:
                    cn = norm(_strip_dirty_suffix(cn_raw))
                    if not cn:
                        continue
                    if t == cn or t in cn or cn in t:
                        overlap = min(len(t), len(cn))
                        if overlap > best_overlap:
                            best_overlap = overlap
                            best_item = it
            if best_item is not None:
                for it in items:
                    it['selected'] = it is best_item
    if items:
        selected_index = next((i for i, t in enumerate(items) if t['selected']), None)
        return {'tabCount': len(items), 'selectedTabIndex': selected_index, 'tabs': items}
    root = scan['tabs_root']
    if root is not None:
        try:
            sel = root.iface_selection.GetCurrentSelection()
            if sel and sel.Length:
                # GetCurrentSelection returns only the selected elements, so
                # every name here is genuinely selected.
                names = []
                for i in range(min(sel.Length, 30)):
                    try:
                        names.append(_strip_dirty_suffix(sel.GetElement(i).CurrentName or ''))
                    except Exception:
                        pass
                if names:
                    return {'tabCount': len(names), 'selectedTabIndex': 0,
                            'tabs': [{'title': n, 'selected': True} for n in names]}
        except Exception:
            pass
    return None


def _names_match(title, candidates, exact_only=False):
    """True when `title` equals (or, unless `exact_only`, overlaps) one of
    `candidates' after whitespace normalization.

    With exact_only=False this predicate is per-item and may match several
    candidates: UIA truncates long tab titles, so containment is the only
    way to bridge a truncated TabItem name to its full container-selection
    name. Callers that need a single selected tab must run an exact pass
    first and fall back to containment with their own winner election.
    """
    import re as _re
    norm = lambda s: _re.sub(r'\s+', ' ', (s or '').strip()).lower()
    t = norm(title)
    if not t:
        return False
    for c in candidates:
        cn = norm(_strip_dirty_suffix(c))
        if not cn:
            continue
        if t == cn:
            return True
        if not exact_only and (t in cn or cn in t):
            return True
    return False


def extract_inputs(scan):
    """Edit/ComboBox fields with current value, focus and enabled state."""
    out = []
    for entry in scan['inputs'][:12]:
        d = entry['el']
        value = None
        try:
            value = d.get_value()
        except Exception:
            pass
        try:
            enabled = d.is_enabled()
        except Exception:
            enabled = True
        out.append({
            'name': entry['name'],
            'id': entry['id'],
            'value': (str(value)[:200] if value else ''),
            'focused': _is_focused(d),
            'enabled': enabled,
        })
    return out or None


def extract_selection(scan):
    """Currently selected list/tree items (SelectionItemPattern.IsSelected)."""
    out = []
    for d in scan['list_items'] + scan['tree_items']:
        if len(out) >= 20:
            break
        if d['selected'] and d['name']:
            out.append({'name': d['name'], 'role': d['role']})
    return out or None


def extract_treeview(scan):
    """Tree items with expand/collapse state (ExpandCollapsePattern)."""
    out = []
    for d in scan['tree_items'][:30]:
        entry = {'name': d['name']}
        if d['expand'] is not None:
            entry['expanded'] = (d['expand'] == 1)
        out.append(entry)
    return out or None


def extract_menus(scan):
    """Menu bars, menus, menu items and toolbars visible in the window."""
    out = [{'name': d['name'], 'role': d['role'], 'id': d['id']}
           for d in scan['menus'][:20] if d['name'] or d['id']]
    return out or None


def extract_buttons(scan):
    """Named buttons with enabled state (InvokePattern carriers)."""
    out = [{'name': d['name'], 'id': d['id'], 'enabled': d['enabled']}
           for d in scan['buttons'][:30]]
    return out or None


def extract_document(scan):
    """Document text state: content, selection, caret, character count."""
    doc = scan['document']
    if doc is None:
        return None
    out = {}
    try:
        tp = doc.iface_text
        if tp is not None:
            txt = tp.DocumentRange.GetText(2000) or ''
            if txt:
                out['text'] = txt
            sel = tp.GetSelection()
            if sel and sel.Length:
                try:
                    sel_text = sel.GetElement(0).GetText(500)
                    if sel_text:
                        out['selection'] = sel_text
                except Exception:
                    pass
    except Exception:
        pass
    if scan['caretLine'] is not None:
        out['caretLine'] = scan['caretLine']
    if scan['caretColumn'] is not None:
        out['caretColumn'] = scan['caretColumn']
    if scan['characterCount'] is not None:
        out['characterCount'] = scan['characterCount']
    return out or None


def extract_status_bar(scan):
    return list(scan['status_blocks']) if scan['status_blocks'] else None


def _parse_status_fields(scan):
    """Derive caret position, character count, encoding, line endings and
    file type from status-bar text fields. Purely string-shape driven."""
    import re as _re

    for s in scan['status_blocks']:
        sl = s.lower().replace('\n', ' ')
        if 'line' in sl and 'col' in sl and scan['caretLine'] is None:
            try:
                parts = s.replace('\n', ' ').split(',')
                scan['caretLine'] = int(parts[0].strip().split()[-1])
                if len(parts) > 1:
                    scan['caretColumn'] = int(parts[1].strip().split()[-1])
            except Exception:
                pass
        sst = s.strip()
        if not sst or '\n' in s:
            continue
        low = sst.lower()
        m = _re.match(r'^(\d+)\s+characters?$', sst, _re.IGNORECASE)
        if m and scan['characterCount'] is None:
            scan['characterCount'] = int(m.group(1))
            continue
        if low.startswith('utf-') or low in ('ansi', 'unicode'):
            if 'encoding' not in scan:
                scan['encoding'] = sst
            continue
        if low in ('windows (crlf)', 'unix (lf)', 'mac (cr)'):
            if 'lineEndings' not in scan:
                scan['lineEndings'] = sst
            continue
        if 'plain text' in low or 'rich text' in low or low.endswith(' text'):
            if 'fileType' not in scan:
                scan['fileType'] = sst
            continue


def _scan_elements(win):
    """ONE descendants() pass classifying every element the extractors need."""
    scan = {
        'document': None, 'tabs_root': None, 'tab_items': [], 'inputs': [],
        'list_items': [], 'tree_items': [], 'menus': [], 'buttons': [],
        'status_blocks': [], 'actionable': [],
        'caretLine': None, 'caretColumn': None, 'characterCount': None,
    }
    _bound_pid = int(win.process_id())

    def _belongs(elem):
        try:
            pid = elem.element_info.process_id
            return pid is None or int(pid) == _bound_pid
        except Exception:
            return True

    for d in win.descendants():
        if not _belongs(d):
            continue
        try:
            ct = d.element_info.control_type
        except Exception:
            continue
        try:
            name = d.element_info.name or ''
            auto_id = d.element_info.automation_id or ''
        except Exception:
            name, auto_id = '', ''

        # Flat actionable target list (bounded): any interactive role with a
        # name or automationId and a non-degenerate rect.
        if ct in _ACTIONABLE_ROLES and (name or auto_id) and len(scan['actionable']) < 60:
            try:
                r = d.rectangle()
                if r.width() > 0 and r.height() > 0:
                    scan['actionable'].append({
                        'name': name, 'role': ct, 'id': auto_id,
                        'rect': {'x': r.left, 'y': r.top,
                                 'w': r.width(), 'h': r.height()},
                        'center': [r.left + r.width() // 2, r.top + r.height() // 2],
                    })
            except Exception:
                pass

        try:
            if ct == 'Document':
                if scan['document'] is None and _rect_ok(d):
                    scan['document'] = d
            elif ct == 'Tab':
                if scan['tabs_root'] is None:
                    scan['tabs_root'] = d
            elif ct == 'TabItem':
                scan['tab_items'].append({'name': name, 'selected': _is_selected(d)})
            elif ct in ('Edit', 'ComboBox'):
                if len(scan['inputs']) < 12 and _rect_ok(d):
                    scan['inputs'].append({'el': d, 'name': name, 'id': auto_id})
            elif ct == 'ListItem':
                scan['list_items'].append({'name': name, 'role': ct,
                                           'selected': _is_selected(d)})
            elif ct == 'TreeItem':
                scan['tree_items'].append({'name': name, 'role': ct,
                                           'selected': _is_selected(d),
                                           'expand': _expand_state(d)})
            elif ct in ('MenuItem', 'Menu', 'MenuBar', 'ToolBar'):
                scan['menus'].append({'name': name, 'role': ct, 'id': auto_id})
            elif ct == 'Button' and name and _rect_ok(d):
                try:
                    enabled = d.is_enabled()
                except Exception:
                    enabled = True
                scan['buttons'].append({'name': name, 'id': auto_id, 'enabled': enabled})
        except Exception:
            continue

        if auto_id == 'ContentTextBlock' and name:
            scan['status_blocks'].append(name)
        elif ct == 'StatusBar':
            try:
                for c in d.children():
                    cn = (c.element_info.name or '').strip()
                    if cn:
                        scan['status_blocks'].append(cn)
            except Exception:
                pass
    return scan


def get_current_state(hwnd_str):
    """Return the bound window's generic structured UI state.

    Built entirely from UIA ControlTypes and patterns — no application-name
    checks anywhere. Field groups (tabs, inputs, selectedItems, treeItems,
    menus, buttons, document, statusBar) are omitted when the UIA tree does
    not expose them.
    """
    out = {'hwnd': int(hwnd_str)}
    try:
        from pywinauto import Desktop
        hwnd = int(hwnd_str)
        win = resolve_top_window(hwnd)
        if win is None:
            out['error'] = 'window not found'
            return out
        _nudge_suspended_uwp(hwnd, win)

        out['title'] = win.element_info.name or ''
        out['class'] = win.class_name() or ''
        try:
            r = win.rectangle()
            if r.width() > 0 and r.height() > 0:
                out['rect'] = {'left': r.left, 'top': r.top,
                               'width': r.width(), 'height': r.height()}
        except Exception:
            pass
        if 'rect' not in out:
            # A minimized window reports a zero-size UIA rect; Win32
            # GetWindowRect still knows the real geometry.
            wr = get_window_rect(hwnd_str)
            if wr:
                out['rect'] = {'left': wr['x'], 'top': wr['y'],
                               'width': wr['width'], 'height': wr['height']}

        scan = _scan_elements(win)
        _parse_status_fields(scan)

        # Element rects/centers are physical screen coords; click coordinates
        # are relative to the bound window's top-left. Rebase so everything
        # the model reads is in the same space it must click in.
        wx = out.get('rect', {}).get('left', 0)
        wy = out.get('rect', {}).get('top', 0)
        for item in scan['actionable']:
            r = item.get('rect')
            if r:
                r['x'] -= wx
                r['y'] -= wy
            c = item.get('center')
            if c:
                item['center'] = [c[0] - wx, c[1] - wy]
        if scan['actionable']:
            out['coordinateSpace'] = ('window-relative: 0,0 is this window\'s '
                                      'top-left, same as click coordinates')

        for key, val in (
            ('tabs', extract_tabs(scan)),
            ('inputs', extract_inputs(scan)),
            ('selectedItems', extract_selection(scan)),
            ('treeItems', extract_treeview(scan)),
            ('menus', extract_menus(scan)),
            ('buttons', extract_buttons(scan)),
            ('document', extract_document(scan)),
            ('statusBar', extract_status_bar(scan)),
        ):
            if val:
                out[key] = val

        for key in ('encoding', 'lineEndings', 'fileType'):
            if key in scan:
                out[key] = scan[key]

        # Dirty-marker: a leading '*' in the title is the conventional
        # unsaved-changes signal (UIA has no cross-app modified property).
        out['modified'] = (out.get('title') or '').lstrip().startswith('*')

        if scan['actionable']:
            out['actionable'] = scan['actionable']

        try:
            out['minimized'] = bool(user32.IsIconic(hwnd))
        except Exception:
            pass

        # Logical focus (G-UIA-4): derived from selection state, never from
        # UIA.GetFocusedElement (which reports the user's foreground app and
        # is wrong for a bound background window).
        focus = {}
        tabs = out.get('tabs')
        if tabs and tabs.get('selectedTabIndex') is not None:
            sel_items = tabs.get('tabs') or []
            idx = tabs['selectedTabIndex']
            if 0 <= idx < len(sel_items):
                focus['tab'] = sel_items[idx]['title']
        doc = out.get('document') or {}
        if doc.get('selection'):
            focus['selection'] = doc['selection']
        if doc.get('caretLine') is not None:
            focus['position'] = {'line': doc['caretLine'],
                                 'column': doc.get('caretColumn')}
        if focus:
            out['logicalFocus'] = focus
    except Exception as e:
        out['error'] = str(e)
    return out


METHODS = {
    'screenshot': lambda p: screenshot_full(p.get('display_id', 0)),
    'screenshot_window': lambda p: screenshot_window(p['hwnd']),
    'list_windows': lambda p: list_windows(),
    'get_window_rect': lambda p: get_window_rect(p['hwnd']),
    'window_at_point': lambda p: window_at_point(p['x'], p['y']),
    'element_at_point': lambda p: element_at_point(p['x'], p['y']),
    'get_window_state': lambda p: get_window_state(p['hwnd']),
    'get_client_offset': lambda p: get_client_offset(p['hwnd']),
    'manage_window': lambda p: manage_window(p['hwnd'], p['action']),
    'move_resize': lambda p: move_resize_window(p['hwnd'], p['x'], p['y'], p.get('width'), p.get('height')),
    'send_click': lambda p: send_click(p['hwnd'], p['x'], p['y'], p.get('button', 'left'), p.get('modifiers')),
    'send_multi_click': lambda p: send_multi_click(p['hwnd'], p['x'], p['y'], p.get('button', 'left'), int(p.get('count', 1)), p.get('modifiers')),
    'send_text': lambda p: send_text(p['hwnd'], p['text']),
    'send_key': lambda p: send_key(p['hwnd'], p['vk'], p.get('action', 'down')),
    'send_keys': lambda p: send_keys_combo(p['hwnd'], p['keys']),
    'post_key': lambda p: post_key(p['hwnd'], p['vk'], p.get('action', 'down')),
    'post_key_name': lambda p: post_key_name(p['hwnd'], p['name'], p.get('action', 'down')),
    'post_keys': lambda p: post_keys(p['hwnd'], p['keys']),
    'client_origin': lambda p: client_origin(p['hwnd']),
    'get_cursor_pos': lambda p: get_cursor_pos(),
    'global_move_mouse': lambda p: global_move_mouse(p['x'], p['y']),
    'global_mouse_button': lambda p: global_mouse_button(p.get('button', 'left'), bool(p.get('down', True))),
    'bound_mouse_button': lambda p: bound_mouse_button(p['hwnd'], p.get('button', 'left'), bool(p.get('down', True))),
    'global_click': lambda p: global_click(p.get('x'), p.get('y'), p.get('button', 'left'), p.get('modifiers')),
    'global_wheel': lambda p: global_wheel(p.get('delta', 0), bool(p.get('horizontal', False))),
    'global_key': lambda p: global_key(p['name'], p.get('action', 'press')),
    'global_keys': lambda p: global_keys(p['keys']),
    'global_type_text': lambda p: global_type_text(p['text']),
    'list_displays': lambda p: list_displays(),
    'get_frontmost': lambda p: get_frontmost(),
    'get_window_process': lambda p: get_window_process(p['hwnd']),
    'resolve_input_child': lambda p: resolve_input_child(p['hwnd']),
    'send_key_chord': lambda p: send_key_chord(p['hwnd'], p['keys']),
    'send_mouse_down': lambda p: send_mouse_down(p['hwnd'], p['x'], p['y']),
    'send_mouse_up': lambda p: send_mouse_up(p['hwnd'], p['x'], p['y']),
    'send_mouse_move': lambda p: send_mouse_move(p['hwnd'], p['x'], p['y']),
    'send_click_genuine': lambda p: send_click_genuine(p['x'], p['y'], p.get('button', 'left'), p.get('count', 1)),
    'send_mouse_gesture': lambda p: send_mouse_gesture(p['x'], p['y'], p.get('points', []), p.get('button', 'left')),
    'paste_text': lambda p: paste_text(p['hwnd'], p['text']),
    'clipboard_read': lambda p: clipboard_read(),
    'clipboard_write': lambda p: clipboard_write(p['text']),
    'send_mouse_wheel': lambda p: send_mouse_wheel(p['hwnd'], p.get('x'), p.get('y'), p.get('delta', 0), p.get('horizontal', False)),
    'find_edit_child': lambda p: find_edit_child(p['hwnd']),
    'uia_invoke': lambda p: uia_invoke(p['hwnd'], p['automation_id']),
    'uia_set_value': lambda p: uia_set_value(p['hwnd'], p['automation_id'], p.get('value', '')),
    # RuntimeId-targeted actions (Phase 2.2/3.1). rid = list of ints from a
    # snapshot node's `rid` field.
    'uia_invoke_id': lambda p: _uia_invoke_rid(p['hwnd'], p.get('rid')),
    'uia_set_value_id': lambda p: _uia_set_value_rid(p['hwnd'], p.get('rid'), p.get('value', '')),
    'expand_id': lambda p: _pattern_expand(p['hwnd'], p.get('rid'), bool(p.get('expand', True))),
    'toggle_id': lambda p: _pattern_toggle(p['hwnd'], p.get('rid')),
    'select_id': lambda p: _pattern_select(p['hwnd'], p.get('rid')),
    'scroll_into_view_id': lambda p: _pattern_scroll_into_view(p['hwnd'], p.get('rid')),
    'set_range_id': lambda p: _pattern_set_range(p['hwnd'], p.get('rid'), p.get('value', 0)),
    'click_element_center': lambda p: click_element_center(p['hwnd'], p['x'], p['y']),
    'accessibility_snapshot': lambda p: accessibility_snapshot(p['hwnd'], p.get('max_depth', 10)),
    'get_current_state': lambda p: get_current_state(p['hwnd']),
    'ping': lambda p: {'ok': True, 'pid': os.getpid()},
}

def _init_com():
    """Initialize the COM apartment for this thread (STA) before any UIA work.

    Without an explicit init, comtypes initializes lazily and a nested STA/MTA
    mismatch surfaces later as RPC_E_CHANGED_MODE — which every bare except
    on the walk path then swallowed as "no data". RPC_E_CHANGED_MODE here is
    benign (already initialized in another model) and is deliberately not an
    error. Runs once, at process start, before the dispatch loop.
    """
    # Phase 2.4: per-monitor-v2 DPI awareness BEFORE any UIA/window call.
    # Without it GetWindowRect/ClientToScreen are virtualized on scaled
    # monitors and every physical coordinate read is a lie. E_NOTIMPL /
    # already-set contexts are benign.
    try:
        hr = user32.SetProcessDpiAwarenessContext(
            ctypes.c_void_p(_DPI_CONTEXT_PER_MONITOR_AWARE_V2))
        if not hr:
            # Fallback for pre-1607 Windows: per-monitor v1, then system-aware.
            try:
                ctypes.windll.shcore.SetProcessDpiAwareness(2)
            except Exception:
                try:
                    user32.SetProcessDPIAware()
                except Exception:
                    pass
    except Exception:
        pass
    try:
        import pythoncom
        pythoncom.CoInitializeEx(pythoncom.COINIT_APARTMENTTHREADED)
    except ImportError:
        # pythoncom ships with pywin32; comtypes brings its own CoInitialize.
        try:
            import comtypes
            comtypes.CoInitializeEx(comtypes.COINIT_APARTMENTTHREADED)
        except Exception:
            pass
    except Exception:
        # RPC_E_CHANGED_MODE = already initialized with the other model — fine.
        pass


def main():
    """Main loop: read JSON lines from stdin, dispatch, write JSON lines to stdout."""
    _init_com()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            req_id = req.get('id', 0)
            method = req.get('method', '')
            params = req.get('params', {})

            if method not in METHODS:
                resp = {'id': req_id, 'error': f'unknown method: {method}'}
            else:
                try:
                    result = METHODS[method](params)
                    # Surrogate/PUA repair at the response boundary: a lone
                    # surrogate in any result string would otherwise produce
                    # a response line the TS JSON parser rejects wholesale.
                    resp = {'id': req_id, 'result': _repair_strings(result)}
                except Exception as e:
                    resp = {'id': req_id, 'error': str(e)}

            sys.stdout.write(json.dumps(resp, ensure_ascii=False) + '\n')
            sys.stdout.flush()
        except json.JSONDecodeError as e:
            sys.stdout.write(json.dumps({'id': 0, 'error': f'invalid JSON: {e}'}) + '\n')
            sys.stdout.flush()

if __name__ == '__main__':
    main()
