"""Keep a verified local handle after its donor exits. No GUI, model, network, RDP or game."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import ctypes
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import rdp_control
import rdp_process_handles as transfer
from root_upgrade import OwnedProcess


@unittest.skipUnless(os.name == 'nt', 'Windows process-handle transfer')
class HandleTests(unittest.TestCase):
    """Exercise Windows handles on bounded Python processes in the test session."""

    def test_survives_donor_exit_and_rejects_a_swapped_pid(self):
        """The caller holds the exact process object independently of the donor."""
        source = """
import json, os, sys
from root_upgrade import OwnedProcess
workers = [OwnedProcess(int(p)) for p in sys.argv[1:]]
print(json.dumps(dict(donor=os.getpid(), handles={str(w.identity['processId']): w.handle for w in workers})), flush=True)
sys.stdin.readline()
for w in workers: w.close()
"""
        def start(stack, *args):
            process = stack.enter_context(subprocess.Popen(
                [sys.executable, '-B', '-u', '-c', *args], cwd=Path(__file__).parent,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW))
            stack.callback(lambda: process.poll() is None and process.kill())
            return process

        with ThreadPoolExecutor(1) as readers, ExitStack() as cleanup:
            caller = os.getpid()
            own = OwnedProcess(caller)
            cleanup.callback(own.close)
            expected = ctypes.c_ulong()
            self.assertTrue(ctypes.windll.kernel32.ProcessIdToSessionId(caller, ctypes.byref(expected)))
            session = own.identity['windowsSessionId']
            self.assertEqual(expected.value, session)
            sleeper = start(cleanup, 'import sys; sys.stdin.readline()')
            donor = start(cleanup, source, str(caller), str(sleeper.pid))
            offer = json.loads(readers.submit(donor.stdout.readline).result(timeout=10))
            with self.assertRaisesRegex(ValueError, 'expected process'):
                moved = dict(offer, handles=dict(zip(offer['handles'], reversed(offer['handles'].values()))))
                transfer._copy(moved, caller, sleeper.pid, session, cleanup)

            identity, pair = transfer._copy(offer, caller, sleeper.pid, session, cleanup)
            self.assertEqual(caller, pair[0].identity['processId'])
            self.assertEqual(donor.pid, identity['processId'])
            self.assertEqual(own.identity, pair[0].identity)
            donor.communicate(b'\n', timeout=5)
            pair[0].require_alive()
            pair[1].require_alive()
            sleeper.communicate(b'\n', timeout=5)
            pair[1].wait_exit(1)

    def test_offer_without_confirmed_command_lifetime_does_not_transfer_ownership(self):
        """Every donor must be the actual Python command launched by the runner."""
        root = {'childSessionId': 7}
        offer = {'donor': 123}
        identity = dict(processId=123, windowsSessionId=7, startedFileTime=456)

        def run(_root, _argv, directory, *_):
            directory = Path(directory)
            transfer.child_runner.atomic_json(directory / 'offer.json', offer)
            return dict(success=True, commandProcessId=identity['processId'], stdout=json.dumps(offer),
                        commandIdentity=dict(identity, startedFileTime=99))

        def copy(_offer, _child, _game, _session, stack):
            stack.callback(closed.append, 1)
            stack.callback(closed.append, 2)
            return identity, [1, 2]

        closed = []
        with tempfile.TemporaryDirectory() as tmp, patch.object(rdp_control, 'run_command', run), \
                patch.object(transfer, '_copy', copy):
            with self.assertRaisesRegex(ValueError, 'completed RDP command'):
                transfer.acquire(rdp_control, root, 5, 6, Path(tmp), lambda: 10)
        self.assertEqual([2, 1], closed)


if __name__ == '__main__':
    unittest.main()
