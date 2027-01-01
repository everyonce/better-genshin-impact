"""Keep the host's read-only process checks intact across Windows sessions.

BetterGI's ordinary RDP runner opens the game and child in their own session.
The caller copies just those query/synchronize handles into its own process.
The donor cannot write to the caller. No broker or listener is left running.
"""
import argparse
from concurrent.futures import Future
from contextlib import ExitStack, closing
import ctypes
from ctypes import wintypes
import json
import math
import os
from pathlib import Path
import sys
import threading
import time

import child_runner
from root_upgrade import OwnedProcess


def _positive(value, limit=0xFFFFFFFF):
    """Reject bools, truncation and Windows pseudo-handles."""
    if type(value) is not int or not 0 < value < limit:
        raise ValueError('Invalid process or handle number.')
    return value


def _offer(directory, session, child, game, seconds):
    """Hold both handles until the caller acknowledges the copy, or this job expires."""
    child_runner.require_ordinary_rdp(child_runner.windows_identity(), session)
    if child == game or not 1 <= seconds <= 60:
        raise ValueError('Expected distinct processes and a 1–60 second offer.')
    with ExitStack() as stack:
        handles = {}
        for pid, images in ((child, ('bettergi',)), (game, ('genshinimpact', 'yuanshen'))):
            process = stack.enter_context(closing(OwnedProcess(_positive(pid))))
            if (process.identity['windowsSessionId'] != session or
                    Path(process.identity['executable']).stem.lower() not in images):
                raise ValueError('Expected the BetterGI worker and game in this RDP session.')
            handles[str(pid)] = process.handle
        offer = dict(donor=os.getpid(), handles=handles)
        child_runner.atomic_json(directory / 'offer.json', offer)
        deadline = time.monotonic() + seconds
        while not (directory / 'release').exists():
            if time.monotonic() >= deadline:
                raise TimeoutError('The console did not acknowledge the process handles.')
            time.sleep(0.05)
        return offer


def _copy(offer, child, game, session, cleanup):
    """Copy with explicit minimal rights; validate PID and lifetime on the resulting local handles."""
    api = ctypes.WinDLL('kernel32', use_last_error=True)
    api.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    api.OpenProcess.restype = wintypes.HANDLE
    api.GetCurrentProcess.restype = wintypes.HANDLE
    api.DuplicateHandle.argtypes = (wintypes.HANDLE, wintypes.HANDLE, wintypes.HANDLE,
                                   ctypes.POINTER(wintypes.HANDLE), wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    donor_pid = _positive(offer['donor'])
    if set(offer['handles']) != {str(child), str(game)}:
        raise ValueError('The offer does not identify the worker and game.')

    source = api.OpenProcess(OwnedProcess.ACCESS | 0x0040, False, donor_pid)  # PROCESS_DUP_HANDLE
    if not source:
        raise ctypes.WinError(ctypes.get_last_error())
    with closing(OwnedProcess(donor_pid, handle=source)) as donor:
        if donor.identity['windowsSessionId'] != session or Path(donor.identity['executable']) != Path(sys.executable):
            raise ValueError('The donor is not the expected RDP interpreter.')
        copied = []
        for pid in (child, game):
            handle = _positive(offer['handles'][str(pid)], 1 << (ctypes.sizeof(wintypes.HANDLE) * 8 - 1))
            target = wintypes.HANDLE()
            if not api.DuplicateHandle(source, handle, api.GetCurrentProcess(), ctypes.byref(target),
                                       OwnedProcess.ACCESS, False, 0):
                raise ctypes.WinError(ctypes.get_last_error())
            process = OwnedProcess(pid, handle=target.value)
            cleanup.callback(process.close)
            if process.identity['windowsSessionId'] != session:
                raise ValueError('Copied process belongs to another Windows session.')
            copied.append(process)
        return donor.identity, copied


def acquire(control, root, child, game, output, remaining):
    """Return owned processes after matching the donor against BetterGI's actual command receipt."""
    session = root['childSessionId']
    seconds = min(60, math.floor(remaining() / 2))
    if seconds < 1:
        raise TimeoutError('Insufficient time for a verified handle transfer.')
    directory = output / 'session-handles'
    directory.mkdir()
    offer_path = directory / 'offer.json'
    command = [sys.executable, '-B', '-X', 'utf8', str(Path(__file__).resolve()),
               str(directory), str(session), str(child), str(game), str(seconds)]
    job = Future()

    def run():
        """Leave the job's independent deadline intact if the caller times out or exits."""
        try:
            job.set_result(control.run_command(root, command, str(directory), sys.executable,
                                               seconds + 2, str(directory / 'jobs'), 4096))
        except Exception as error:
            job.set_exception(error)

    threading.Thread(target=run, name='BetterGI RDP process check', daemon=True).start()
    with ExitStack() as cleanup:
        try:
            while not offer_path.exists():
                if job.done():
                    result = job.result()
                    if offer_path.exists():
                        break
                    raise ValueError(f"No process handles offered. See {result['resultFile']}")
                time.sleep(min(0.05, remaining()))
            control._no_links(offer_path)
            with offer_path.open('rb') as stream:
                data = stream.read(4097)
            if len(data) > 4096:
                raise ValueError('Oversized process handle offer.')
            offer = json.loads(data)
            donor, processes = _copy(offer, child, game, session, cleanup)
        finally:
            (directory / 'release').touch(exist_ok=False)

        # The untrusted offer conveys no authority without the matching in-session runner receipt.
        receipt = job.result(timeout=remaining())
        if (receipt.get('success') is not True or receipt['commandProcessId'] != donor['processId']
                or json.loads(receipt['stdout']) != offer
                or any(receipt['commandIdentity'].get(k) != donor[k] for k in ('windowsSessionId', 'startedFileTime'))):
            raise ValueError('The completed RDP command does not own these process handles.')
        child_runner.require_ordinary_rdp(receipt, session)
        result = processes, receipt['resultFile']
        cleanup.pop_all()
        return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=child_runner.local_absolute)
    for field in ('session', 'child', 'game', 'seconds'):
        parser.add_argument(field, type=int)
    print(json.dumps(_offer(**vars(parser.parse_args()))))
