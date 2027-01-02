"""Retire the empty folders left when BetterGI expires the last frame of a session."""
import os
import re
import stat
import time


def _retire(folder, started):
    """Ask Windows to remove this particular directory if it is still empty."""
    import _winapi
    import ctypes

    class FileBasicInfo(ctypes.Structure):
        _fields_ = [('created', ctypes.c_longlong), ('other_times', ctypes.c_longlong * 3),
                    ('attributes', ctypes.c_uint32)]

    api = ctypes.WinDLL('kernel32', use_last_error=True)
    # Read attributes and request deletion. Do not follow a junction at the leaf.
    handle = _winapi.CreateFile(str(folder), 0x80 | 0x10000, 1, 0, _winapi.OPEN_EXISTING,
                                0x02000000 | 0x00200000, 0)
    try:
        h = ctypes.c_void_p(handle)
        info = FileBasicInfo()
        if not api.GetFileInformationByHandleEx(h, 0, ctypes.byref(info), ctypes.sizeof(info)):
            raise ctypes.WinError(ctypes.get_last_error())
        if (not info.attributes & stat.FILE_ATTRIBUTE_DIRECTORY or
                info.attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT):
            return False

        # main.js timestamps the session name just before creating the directory.
        birth = info.created // 10000 - 11644473600000
        if not started <= birth < started + 1000:
            return False

        # A directory may look empty in Explorer but have data in a named stream.
        # Proceed only on ERROR_HANDLE_EOF (no streams).
        streams = (ctypes.c_longlong * 64)()
        if api.GetFileInformationByHandleEx(h, 7, streams, ctypes.sizeof(streams)) or ctypes.get_last_error() != 38:
            return False

        # Also refuse paths redirected through a junction higher in the tree.
        expected = '\\\\?\\' + str(folder)
        path = ctypes.create_unicode_buffer(len(expected) + 1)
        if api.GetFinalPathNameByHandleW(h, path, len(path), 0) != len(expected) or path.value != expected:
            return False

        # FileDispositionInfo makes the emptiness test and removal one operation.
        remove = ctypes.c_ubyte(1)
        if api.SetFileInformationByHandle(h, 4, ctypes.byref(remove), 1):
            return True
        error = ctypes.get_last_error()
        if error == 145:  # ERROR_DIR_NOT_EMPTY
            return False
        raise ctypes.WinError(error)
    finally:
        _winapi.CloseHandle(handle)


def prune(pilot, last_session):
    """Called with the launcher lease held and the RDP child idle."""
    if os.name != 'nt' or not pilot.is_absolute() or pilot.parts[-3:] != ('User', 'JsScript', 'ActOnePilot'):
        return None
    root = pilot / 'observations'
    began = time.monotonic()
    removed = 0
    note = ''
    try:
        if not root.is_dir() or root.resolve() != root:
            return None
        with os.scandir(root) as entries:
            for entry in entries:
                # Leave any backlog for the next departure.
                if time.monotonic() - began > 0.75:
                    break
                if entry.name == last_session or not re.fullmatch('[a-z0-9]{8,9}-[a-z0-9]{1,16}', entry.name):
                    continue
                try:
                    started = int(entry.name.split('-')[0], 36)
                    if _retire(root / entry.name, started):
                        removed += 1
                except OSError as error:
                    note = note or str(error)
    except (OSError, RuntimeError) as error:
        note = str(error)

    report = dict(emptySessionsRemoved=removed, elapsedMs=round(1000 * (time.monotonic() - began)))
    if note:
        report['skipped'] = note
    return report
