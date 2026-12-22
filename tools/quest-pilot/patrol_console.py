"""Check the physical console independently of the minimized RDP child."""
import ctypes as c
from ctypes import wintypes as w
from functools import lru_cache
import os
import time


class _WtsInfo(c.Structure):
    """Prefix of the 64-bit WTSINFOEXW structure, aligned to its LARGE_INTEGER fields."""

    _fields_ = [('level', w.DWORD), ('padding', w.DWORD), ('session', w.DWORD),
                ('state', w.INT), ('flags', w.LONG)]


@lru_cache(maxsize=1)
def _api():
    """Bind exact types so a returned buffer pointer is never truncated."""
    kernel = c.WinDLL('kernel32', use_last_error=True)
    wts = c.WinDLL('wtsapi32', use_last_error=True)
    user = c.WinDLL('user32', use_last_error=True)
    for function, result, args in [
            (kernel.WTSGetActiveConsoleSessionId, w.DWORD, []),
            (kernel.ProcessIdToSessionId, w.BOOL, [w.DWORD, c.POINTER(w.DWORD)]),
            (wts.WTSQuerySessionInformationW, w.BOOL,
             [w.HANDLE, w.DWORD, w.INT, c.POINTER(w.LPVOID), c.POINTER(w.DWORD)]),
            (wts.WTSFreeMemory, None, [w.LPVOID]), (user.LockWorkStation, w.BOOL, [])]:
        function.restype, function.argtypes = result, args
    return kernel, wts, user


def locked(session):
    """Only the documented locked flag from the active physical session counts."""
    kernel, wts, _ = _api()
    if kernel.WTSGetActiveConsoleSessionId() != session:
        raise RuntimeError('The original desktop is no longer the console session.')
    buffer, size = w.LPVOID(), w.DWORD()
    if not wts.WTSQuerySessionInformationW(None, session, 25, c.byref(buffer), c.byref(size)):
        raise c.WinError(c.get_last_error())
    try:
        if not buffer or size.value < c.sizeof(_WtsInfo):
            raise RuntimeError('Console state unavailable.')
        info = c.cast(buffer, c.POINTER(_WtsInfo)).contents
        if info.level != 1 or info.session != session or info.flags not in (0, 1):
            raise RuntimeError('Console state unknown.')
        return info.flags == 0
    finally:
        wts.WTSFreeMemory(buffer)


def verify(session, *, keep_locked=False):
    """Never send a lock request to RDP. Locking the console requires explicit opt-in."""
    kernel, _, user = _api()
    here = w.DWORD()
    if not kernel.ProcessIdToSessionId(os.getpid(), c.byref(here)) or here.value != session:
        raise RuntimeError('Start the patrol on the same desktop as the BetterGI host.')
    if locked(session):
        return
    if keep_locked and user.LockWorkStation():
        end = time.monotonic() + 5
        while time.monotonic() < end:
            if locked(session):
                return
            time.sleep(.1)
    raise RuntimeError('Pause the patrol because the main desktop is unlocked.')
