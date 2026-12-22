"""Check that the operator can distinguish an active GPU or supervisor from actual gameplay."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from pathlib import Path
import unittest
from unittest.mock import patch

status = __import__('patrol-status')


class PatrolStatusTests(unittest.TestCase):
    """Use the shape of the published status, including missing readings at batch boundaries."""

    def setUp(self):
        self.now = datetime(2026, 12, 22, tzinfo=timezone.utc)
        live = dict(session='child', leg=3, checkpoints=1, gameCaptureUnixMs=int(self.now.timestamp()*1000)-3000,
                    gameFrameId=30, gpu=dict(lastFrameId=180), position=dict(map='Teyvat', x=-916, y=2235))
        self.a = dict(status='running', processId=42, startedUtc='run', verifiedLaps=4, archerDefeats=1, live=live)
        self.b = deepcopy(self.a)
        self.b.update(updatedUtc=self.now.isoformat(), desktop=dict(
            checkedUtc=self.now.isoformat(), consoleLocked=True, rdpMinimized=True))
        self.live = self.b['live']

    def read(self):
        return list(status.report(self.a, self.b, self.now))

    def test_gpu_can_see_new_images_while_the_game_is_stationary(self):
        self.live['gpu'].update(lastFrameId=293, recentCaptureToPublicationMs=dict(p50=34))
        self.assertEqual(self.read(), ['No new image since the first reading.',
            'Verified laps 4. Archer defeats 1.', 'GPU reading new images. Median 34 ms from capture to suggestion.',
            'Console locked and BetterGI RDP minimized at the last check.'])
        self.live['gameFrameId'] += 2
        self.live['position']['x'] += 0.5
        self.assertEqual(self.read()[0], 'New game images. Movement unconfirmed.')
        self.live['position']['x'] += 8
        self.assertEqual(self.read()[0], 'Moving in game.')
        self.live['checkpoints'] += 1
        self.assertEqual(self.read()[0], 'Route checkpoint reached.')

    def test_new_supervisor_report_with_old_game_and_privacy_readings(self):
        old = self.now - timedelta(hours=1)
        self.live.update(gameCaptureUnixMs=int(old.timestamp()*1000), gameFrameId=90)
        self.b['desktop']['checkedUtc'] = old.isoformat()
        first, *_, last = self.read()
        self.assertEqual(first, 'Supervisor responding. No recent game image.')
        self.assertEqual(last, 'Console lock and RDP window state are unconfirmed.')
        self.b['updatedUtc'] = old.isoformat()
        self.assertIn('No recent patrol report', self.read()[0])
        self.assertEqual(len(self.read()), 2)

    def test_report_handoff_without_comparing_frame_numbers_from_different_jobs(self):
        self.live.update(session='next', gameFrameId=91, gpu=dict(lastFrameId=300))
        self.assertIn('Waiting', self.read()[0])
        self.assertIn('No new GPU reading confirmed.', self.read())
        self.b['verifiedLaps'] += 1
        self.assertEqual(self.read()[0], 'Lap completed.')
        self.b['startedUtc'] = 'another run'
        self.assertEqual(self.read()[0], 'Patrol changed while reading. Check again.')

    def test_reason_a_previous_run_stopped(self):
        self.b.update(status='stopped', error='Guild / F / NPC image expired before interaction')
        self.assertEqual(self.read()[0], 'Stopped. ' + self.b['error'])
        self.assertEqual(len(self.read()), 2)

    def test_follow_only_the_current_childs_lease_to_its_patrol(self):
        run = Path('run')
        job = run / 'batch-000002' / 'route.rdp'
        pilot = Path('app/User/JsScript/ActOnePilot')
        owner = {role: dict(processId=i+2, windowsSessionId=i, instanceNonce='current', appDirectory='app')
                 for i, role in enumerate(('root', 'child'))}
        lease = dict(launchId='one', output=str(job))
        manifest = dict(lease, owner=deepcopy(owner), stopFiles=[str(run / 'STOP')])
        files = {pilot / '.rdp-route-launcher.lock': lease, job / 'launch.json': manifest,
                 run / 'status.json': dict(runDirectory=str(job))}
        with (patch.object(status.launcher, 'helpers'),
              patch.object(status.launcher, 'select_owner', return_value=owner),
              patch.object(status.launcher, 'read', side_effect=files.__getitem__)):
            self.assertEqual(status.find_run(3), run)
            manifest['owner']['child']['instanceNonce'] = 'old'
            with self.assertRaisesRegex(RuntimeError, 'Owner changed'):
                status.find_run(3)
            manifest.update(owner=owner, stopFiles=[])
            with self.assertRaisesRegex(RuntimeError, 'current patrol'):
                status.find_run(3)
