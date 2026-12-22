"""Exercise report retirement using real files, including interrupted archives."""
import errno
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from patrol_report_archive import archive, retire

launcher = __import__('run-rdp-route')


class ReportTests(unittest.TestCase):
    """A batch directory and native script directory on the same volume as in RDP."""

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        app = self.root/'app'
        self.pilot = app/'User/JsScript/ActOnePilot'
        self.output = self.root/'patrol.rdp'
        self.s = 'mxytest-trip'
        self.current = dict(processId=7,windowsSessionId=2,instanceNonce='child',appDirectory=str(app),
                            scriptSession=self.s,serviceOwnsPilot=False,taskRunning=False)
        self.owner = dict(root=dict(processId=6,windowsSessionId=1,instanceNonce='host'), child=self.current)
        self.game = dict(processId=10,windowsSessionId=2,startedFileTime=7283,hwnd=187,executable='game')
        self.leg = self.output/'leg-001/progress.json'
        self.worker = dict(session=self.s, game=self.game, ownerAfter=self.current, cleanupErrors=[], legs=[{}],
                           completedLaps=[dict(session=self.s)], pilotRetired=True, leaseRemoved=True)
        self.launch = dict(output=str(self.output), launchId='patrol', owner=self.owner, patrolLaps=1)
        self.save(self.output/'launch.json', self.launch)
        self.reports = self.pilot/'reports'
        self.report = self.reports/(self.s+'.json')
        self.log = self.reports/(self.s+'.jsonl')

    def save(self, path, data):
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_bytes(json.dumps(data).encode())

    def finish(self, status):
        for name in ('worker-result','launcher-result'):
            self.save(self.output/(name+'.json'), dict(self.worker,status=status))

    def test_completed_patrol_archive_and_resume(self):
        self.finish('arrived')
        row = dict(session=self.s,status='completed')
        self.save(self.report,[row])
        self.save(self.log,row)
        for name in ('controller-status','receipt','request','observation'):
            self.save(self.pilot/(name+'.json'),dict(session=self.s))

        # Each live reference prevents archival until the next session replaces it.
        for name in ('controller-status','receipt','request','observation'):
            self.assertRaises(ValueError,archive,self.pilot,self.output)
            self.save(self.pilot/(name+'.json'),dict(session='next-session'))
        packed = self.output/'native-reports'
        size = archive(self.pilot,self.output,dry=True)
        self.assertFalse(packed.exists())
        self.assertGreater(size,0)
        # On another drive an interruption can leave the verified copy
        # and the original side by side. The next call should finish.
        other_drive = OSError(errno.EXDEV, 'Another volume')
        readonly = PermissionError('Interrupted before releasing the original.')
        with patch.object(Path,'rename',side_effect=other_drive), patch.object(Path,'unlink',side_effect=readonly):
            self.assertRaises(PermissionError, archive, self.pilot, self.output)
        self.assertEqual((packed/self.report.name).read_bytes(), self.report.read_bytes())
        with patch.object(Path,'rename',side_effect=other_drive):
            self.assertEqual(archive(self.pilot,self.output),size)

        # Model losing power after the first of the two renames.
        moved = packed/self.log.name
        original = moved.read_bytes()
        moved.rename(self.log)
        self.log.write_bytes(original+b'changed')
        self.assertRaises(ValueError,archive,self.pilot,self.output)
        self.assertFalse(moved.exists())
        self.log.write_bytes(original)
        self.assertEqual(archive(self.pilot,self.output),len(original))
        self.assertEqual(archive(self.pilot,self.output),0)

    def recorded(self, session, status, terminal):
        """Publish one more stationary batch and replace the four active slots."""
        self.current.update(scriptSession=session)
        self.worker.update(session=session, completedLaps=[dict(session=session)] if status=='arrived' else [])
        self.output = self.root/session/'route.rdp'
        self.finish(status)
        self.save(self.output/'launch.json',dict(self.launch,output=str(self.output)))
        for name in ('controller-status', 'request', 'receipt', 'observation'):
            self.save(self.pilot/(name+'.json'),dict(session=session))
        row = dict(session=session,status=terminal)
        self.save(self.reports/(session+'.json'),[row])
        path = self.reports/(session+'.jsonl')
        self.save(path,row)
        return path

    def test_final_batches_survive_supervisor_restart(self):
        # A foreground interruption. This snapshot still has a "started" request.
        pending = self.recorded('unsettled', 'failed', 'started')
        self.assertEqual(retire(self.pilot,self.output),(0, []))

        # New supervisor. It encounters that session and leaves both originals.
        stopped = self.recorded('obstacle', 'failed', 'failed')
        archive1 = self.output/'native-reports'/stopped.name
        original = stopped.read_bytes()
        size, warnings = retire(self.pilot,self.output)
        self.assertEqual(size,0)
        self.assertIsNotNone(warnings[0])
        self.assertTrue(stopped.exists())

        # Neither job completed a lap. Archive the settled pair and keep going.
        good = self.recorded('finished', 'arrived', 'completed')
        size, warnings = retire(self.pilot,self.output)
        self.assertGreater(size,0)
        self.assertEqual(len(warnings),1)
        self.assertIn('unsettled',warnings[0])
        self.assertTrue(good.exists() and pending.exists())
        self.assertEqual(archive1.read_bytes(),original)
        self.assertFalse(stopped.exists())
        self.recorded('detour', 'failed', 'stopped')
        self.assertGreater(retire(self.pilot,self.output)[0],0)
        self.assertFalse(good.exists())

    def crashed_walk(self):
        """Model the native writer hitting its byte limit while publishing an arrival."""
        self.error = 'Cannot write reports/'+self.s+'.json'
        self.current.update(scriptState='faulted', scriptError=self.error)
        self.worker.update(leaseRemoved=False, completedLaps=[])
        self.finish('failed')
        request_id = 'mission-'+'1'*32
        self.uid = '123456789'
        target = dict(map='Teyvat',x=-999.8,y=2198.8)
        join = dict(session=self.s,id=request_id,mission='navigation')
        self.req = dict(join,expectedFrameId=643,objective='Explore for Adventure Rank',
                        groundHandoff='world',waypoints=[target],expectedUid=self.uid)
        self.request = self.pilot/'request.json'
        self.save(self.request,self.req)
        self.save(self.leg,dict(pending=self.req,session=self.s))
        self.lease = self.pilot/'.rdp-route-launcher.lock'
        self.save(self.lease, dict(launchId='patrol',output=str(self.output)))
        self.save(self.pilot/'.route-controller.lock',
                  dict(self.current,session=self.s,controllerId='2'*32))
        self.save(self.pilot/'controller-status.json',
                  dict(session=self.s,state='faulted',frameId=658,activeRequestId=None))
        self.started = dict(join,status='started',frameId=643,timestamp=10)
        self.receipt = self.pilot/'receipts'/self.s/(request_id+'.json')
        self.save(self.receipt,self.started)
        self.save(self.pilot/'receipt.json',self.started)
        result = dict(status='arrived',nextWaypointIndex=1,
                      worldArrival=dict(session=self.s,waypoint=target,arrivalFrameId=656,confirmedFrameId=657))
        details = dict(result=result,inputEvents=[dict(type='key',key='VK_W')])
        self.completed = dict(join,status='completed',details=details,timestamp=14000,frameId=658)
        self.failed = dict(self.completed,status='failed',details=dict(details,reason=self.error))
        self.save(self.report,[self.started])
        self.log.write_text('\n'.join(map(json.dumps,[self.started,self.completed,self.failed])),encoding='utf8')
        self.folder = self.output/'interrupted-arrival'

        def digest(path):
            return hashlib.sha256(path.read_bytes()).hexdigest().upper()

        index = []
        for i in (656,657,658):
            stamp = dict(session=self.s, frameId=i, capturedAt=10*i)
            scan = dict(stamp,version=1,kind='normal-ground-enemy-observation-v1',state='clear',
                        candidateCount=0,acceptedCount=0)
            hud = dict(world=True, groundControls=True, enemyBars=[], health=dict(current=3959,max=4015),
                       enemyBarObservation=scan, captureStamp=dict(stamp,source='game-capture-start'))
            frame = dict(session=self.s, frameId=i, timestamp=10*i+6, map=dict(target,x=-998.73,cameraAngle=29),
                         hud=hud, ocr=[dict(text=self.uid,x=1700,y=1050)])
            path = self.pilot/'observations'/self.s/f'frame-{i:04}.json'
            self.save(path,frame)
            png = path.with_suffix('.png')
            content = f'pixels in frame {i}'.encode()
            png.write_bytes(content)
            index.append('\t'.join((png.relative_to(self.pilot).as_posix(), str(len(content)),
                                    '100', digest(png), '1', digest(path))))
        self.save(self.pilot/'observation.json',frame)
        (self.pilot/'capture-retention.tsv').write_text('\n'.join(index),encoding='utf8')

    def settle(self):
        return launcher.settle_retired_route(self.pilot,self.owner,self.game,self.current,self.root/'next.rdp')

    def test_final_walk_is_preserved_and_leaves_the_slot_free(self):
        self.crashed_walk()
        request,receipt = self.request.read_bytes(),self.receipt.read_bytes()
        self.assertEqual(self.settle()['terminalStatus'],'failed')
        self.assertFalse(self.lease.exists() or self.request.exists())
        self.assertEqual(receipt,self.receipt.read_bytes())
        self.assertEqual(request,(self.folder/'request.json').read_bytes())
        self.assertEqual(self.log.read_bytes(),(self.folder/self.log.name).read_bytes())

        # Retry an interruption just before the last lease was retired.
        (self.output/'retired-launcher.lease').rename(self.lease)
        self.assertEqual(self.settle()['frameId'],658)
        with self.request.open('x') as slot:
            json.dump(dict(session='next-session',mission='observe'),slot)
        self.assertIsNone(self.settle())

    def test_missing_or_inconsistent_evidence_retains_the_original_command(self):
        self.crashed_walk()
        frames = self.pilot/'observations'/self.s
        duplicate = self.log.read_bytes()+b'\n'+json.dumps(self.completed).encode()
        for path, invalid in [
                (frames/'frame-0657.png',b'other image'), (self.log,duplicate),
                (self.report,b'[]'), (self.pilot/'observation.json',b'{}'),
                (self.receipt,json.dumps(dict(self.started,id='other')).encode())]:
            with self.subTest(path=path):
                good = path.read_bytes()
                path.write_bytes(invalid)
                self.assertRaises((RuntimeError,ValueError),self.settle)
                self.assertTrue(self.request.exists() and self.lease.exists())
                path.write_bytes(good)
        self.assertEqual(self.settle()['frameId'],658)
